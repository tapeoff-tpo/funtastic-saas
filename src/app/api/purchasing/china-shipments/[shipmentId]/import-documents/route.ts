import { getImportDocumentDraft, saveImportDocumentDraft } from '@/lib/purchasing/china-import-draft-store'
import type { ImportDocumentEditCells } from '@/lib/purchasing/china-import-editing'
import { renderChinaImportPreview } from '@/lib/purchasing/china-import-preview'
import { createHash } from 'node:crypto'
import { NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { calculateShipmentCost } from '@/lib/purchasing/shipment-cost'
import { confirmShipmentCost, listShipmentCostHistory } from '@/lib/purchasing/shipment-cost-store'
import { z } from 'zod'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canEditMenu, canUseMenu } from '@/lib/auth/menu-permissions'
import { exportChinaImportDocument, prepareImportDocument } from '@/lib/purchasing/china-import-document'
import { getAllPurchasingItems, getPurchasingItemTradeDataBySku, getPurchasingItemLocationsBySku, getPurchasingItemWorksCostsBySku } from '@/lib/purchasing/items'
import { readPurchasePriceComparison, resolveShipmentPurchasePrice } from '@/lib/purchasing/purchase-price-comparison'
import { getChinaOutboundPurchasePriceAllocations, getChinaOutboundShipmentDetail } from '@/lib/purchasing/saas-china-outbound'
import { getImportDocumentProductImages } from '@/lib/purchasing/import-document-product-images'

import { exportKoreaShippingDocument } from '@/lib/purchasing/korea-shipping-document'

export const runtime = 'nodejs'
const text = z.string().trim().min(1).max(500)
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
})
const schema = z.object({
  template: z.enum(['ssj', 'tapeoff']).default('ssj'),
  merges: z.array(z.object({ source: z.string().trim().min(1).max(200), target: z.string().trim().min(1).max(200) })).max(500).optional(),
  snapshot: z.string().length(64),
  invoiceNo: text, invoiceDate: date, sailingDate: date,
  exporter: text, importer: text, importerAddress: text,
  loadingPort: text, destinationPort: text, paymentTerms: text,
  palletTareKg: z.number().finite().min(0).max(10000),
  palletExtraCbm: z.number().finite().min(0).max(1000),
  items: z.record(z.string().uuid(), z.object({ englishName: text, hsCode: z.string().trim().max(100).optional(), unitPriceCny: z.number().finite().min(0).max(100000000) })),
  boxes: z.record(z.string().uuid(), z.object({ grossWeightKg: z.number().finite().positive().max(1000000), cbm: z.number().finite().positive().max(10000).nullable() })),
})
const previewSchema = schema.extend({
  exporter: z.string().max(500), importer: z.string().max(500), importerAddress: z.string().max(500),
  invoiceNo: z.string().max(500), loadingPort: z.string().max(500), destinationPort: z.string().max(500), paymentTerms: z.string().max(500),
  items: z.record(z.string().uuid(), z.object({ englishName: z.string().max(500), hsCode: z.string().trim().max(100).optional(), unitPriceCny: z.number().finite().min(0).max(100000000).nullable() })),
  boxes: z.record(z.string().uuid(), z.object({ grossWeightKg: z.number().finite().positive().max(1000000).nullable(), cbm: z.number().finite().positive().max(10000).nullable() })),
})
const costSchema = z.object({
  expectedConfirmedAt: z.string().trim().min(1).max(64).optional(),
  snapshot: z.string().length(64),
  bl: text,
  date,
  inputs: z.object({
    charges: z.number().int().nonnegative(), vat: z.number().int().nonnegative(),
    exchangeRate: z.number().finite().positive(),
    billedCbm: z.number().finite().positive().nullable().optional(),
    prices: z.record(z.string().uuid(), z.number().nonnegative()),
  }),
})
type Context = { params: Promise<{ shipmentId: string }> }

async function load(context: Context, costMode: boolean) {
  const user = await getCurrentUser()
  if (!user || user.mustChangePassword) return { response: NextResponse.json({ error: '인증이 필요합니다.' }, { status: 401 }) }
  const access = await getUserMenuAccess(user.id, user)
  const menus = costMode ? ['/purchasing/shipment-costs'] : ['/purchasing/china-shipments', '/purchasing/import-documents']
  if (!access || !menus.some((menu) => canUseMenu(access, menu))) {
    return { response: NextResponse.json({ error: '인보이스·패킹리스트를 사용할 권한이 없습니다.' }, { status: 403 }) }
  }
  const { shipmentId } = await context.params
  if (!z.string().uuid().safeParse(shipmentId).success) return { response: NextResponse.json({ error: '출고작업을 찾을 수 없습니다.' }, { status: 404 }) }
  const userId = await getWorkspaceUserId(user.id)
  const detail = await getChinaOutboundShipmentDetail({ userId, shipmentId })
  if (!detail) return { response: NextResponse.json({ error: '출고작업을 찾을 수 없습니다.' }, { status: 404 }) }
  const metadata = await getPurchasingItemTradeDataBySku(userId, detail.items.map((item) => item.sku))
  const document = prepareImportDocument(detail, metadata)
  const prepared = costMode ? {
    ...document,
    items: await loadShipmentPurchasePrices(document.items, detail.shipment.status === 'dispatched', { userId, shipmentId }),
  } : document
  const snapshot = createHash('sha256').update(JSON.stringify({ prepared, boxes: detail.boxes, pallets: detail.pallets, allocations: detail.boxItems })).digest('hex')
  return { detail, metadata, prepared, snapshot, access, userId, requestedByUserId: user.id }
}

async function loadShipmentPurchasePrices(
  items: ReturnType<typeof prepareImportDocument>['items'],
  dispatched: boolean,
  shipment: { userId: string; shipmentId: string },
) {
  const rows = await getChinaOutboundPurchasePriceAllocations(shipment)
  const lotsByItem = new Map<string, Array<{ quantity: number; price: number }>>()
  for (const row of rows) {
    const price = readPurchasePriceComparison(row.purchasePrice).actualUnitPriceCny
    const quantity = dispatched ? row.dispatchedQuantity : row.reservedQuantity - row.releasedQuantity
    if (price == null || quantity <= 0) continue
    const lots = lotsByItem.get(row.shipmentItemId) ?? []
    lots.push({ quantity, price })
    lotsByItem.set(row.shipmentItemId, lots)
  }
  return items.map((item) => ({
    ...item,
    ...resolveShipmentPurchasePrice(item.quantity, item.unitPriceCny, lotsByItem.get(item.id) ?? []),
  }))
}

export async function GET(_request: Request, context: Context) {
  try {
    const query = new URL(_request.url).searchParams
    const costMode = query.get('mode') === 'cost'
    const loaded = await load(context, costMode)
    if (loaded.response) return loaded.response
    if (!costMode && query.get('document') === 'korea') {
      const locations = await getPurchasingItemLocationsBySku(loaded.userId, loaded.detail.items.map((item) => item.sku))
      const detail = { ...loaded.detail, items: loaded.detail.items.map((item) => ({ ...item, location: locations.get(item.sku) || item.location || '' })) }
      const buffer = await exportKoreaShippingDocument(detail, query.get('group') === 'box' ? 'box' : 'pallet')
      if (query.get('format') === 'preview') return NextResponse.json({ html: await renderChinaImportPreview(buffer) }, { headers: { 'Cache-Control': 'private, no-store' } })
      return new NextResponse(new Uint8Array(buffer), { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(loaded.prepared.shipmentNo + '_한국출고서류.xlsx')}`, 'Cache-Control': 'private, no-store' } })
    }
    const { shipmentId } = await context.params
    const savedDocument = costMode ? null : await getImportDocumentDraft(loaded.userId, shipmentId)
    let costComparison
    if (costMode) {
      const skus = [...new Set(loaded.detail.items.map((item) => item.sku.trim()))]
      const [history, works] = await Promise.all([
        listShipmentCostHistory(loaded.userId, skus, shipmentId),
        getPurchasingItemWorksCostsBySku(loaded.userId, skus),
      ])
      costComparison = { history, works: Object.fromEntries(works) }
    }
    return NextResponse.json({ ...loaded.prepared, savedDocument, costComparison, snapshot: loaded.snapshot, costPacking: { shipment: loaded.detail.shipment, items: loaded.detail.items, boxes: loaded.detail.boxes, pallets: loaded.detail.pallets, boxItems: loaded.detail.boxItems } }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('China import document preparation:', error)
    return NextResponse.json({ error: error instanceof Error ? error.message : '인보이스·패킹리스트 정보를 불러오지 못했습니다.' }, { status: 400 })
  }
}

export async function POST(request: Request, context: Context) {
  try {
    const costMode = new URL(request.url).searchParams.get('mode') === 'cost'
    const loaded = await load(context, costMode)
    if (loaded.response) return loaded.response
    if (request.headers.get('content-type')?.startsWith('multipart/form-data')) {
      const form = await request.formData().catch(() => null)
      const file = form?.get('forwardingInvoice')
      if (!(file instanceof File) || file.size === 0 || file.size > 4 * 1024 * 1024) {
        return NextResponse.json({ error: '4MB 이하의 포워딩 청구서 PDF를 선택해주세요.' }, { status: 400 })
      }
      try {
        const { readNamhwaForwardingInvoice } = await import('@/lib/purchasing/namhwa-forwarding-invoice')
        const invoice = await readNamhwaForwardingInvoice(new Uint8Array(await file.arrayBuffer()))
        return NextResponse.json({ invoice }, { headers: { 'Cache-Control': 'private, no-store' } })
      } catch (error) {
        return NextResponse.json({ error: error instanceof Error ? error.message : '청구서를 읽지 못했습니다.' }, { status: 422 })
      }
    }
    const body = await request.json().catch(() => null)
    if (body?.intent === 'confirm-cost') {
      if (!costMode || !canEditMenu(loaded.access, '/purchasing/shipment-costs')) {
        return NextResponse.json({ error: '원가계산 수정 권한이 필요합니다.' }, { status: 403 })
      }
      const cost = costSchema.safeParse(body)
      if (!cost.success) return NextResponse.json({ error: 'B/L 번호, 원가 기준일 및 계산 입력값을 확인해주세요.' }, { status: 400 })
      if (cost.data.snapshot !== loaded.snapshot) return NextResponse.json({ error: '출고정보가 변경되었습니다. 새로고침 후 다시 계산해주세요.' }, { status: 409 })
      const result = calculateShipmentCost(loaded.detail, cost.data.inputs)
      const { shipmentId } = await context.params
      const saved = await confirmShipmentCost({ ...cost.data, userId: loaded.userId, shipmentId, actorId: loaded.requestedByUserId, result })
      if (!saved) return NextResponse.json({
        error: cost.data.expectedConfirmedAt
          ? '확정 원가가 다른 곳에서 변경되었습니다. 회차를 다시 열어 최신 원가를 확인해주세요.'
          : '이미 원가를 확정한 출고 회차입니다.',
      }, { status: 409 })
      revalidatePath('/costs')
      revalidatePath('/purchasing/shipment-costs')
      revalidatePath('/purchasing/shipment-cost-analysis')
      return NextResponse.json({ saved: true })
    }
    if (costMode) return NextResponse.json({ error: '원가 계산 요청을 확인해주세요.' }, { status: 400 })
    if (body?.intent === 'save-document') {
      if (!canEditMenu(loaded.access, '/purchasing/import-documents')) {
        return NextResponse.json({ error: '무역서류 수정 권한이 필요합니다.' }, { status: 403 })
      }
      const parsed = previewSchema.safeParse(body)
      const revision = z.number().int().nonnegative().safeParse(body.revision)
      if (!parsed.success || !revision.success) return NextResponse.json({ error: '저장할 문서 입력값을 확인해주세요.' }, { status: 400 })
      if (parsed.data.snapshot !== loaded.snapshot) return NextResponse.json({ error: '출고정보가 변경되었습니다. 새로고침 후 저장해주세요.' }, { status: 409 })
      const { snapshot, ...inputs } = parsed.data
      const { shipmentId } = await context.params
      const saved = await saveImportDocumentDraft({ userId: loaded.userId, shipmentId, actorId: loaded.requestedByUserId, snapshot, inputs, revision: revision.data })
      if (!saved) return NextResponse.json({ error: '다른 사용자가 문서를 수정했습니다. 새로고침 후 확인해주세요.' }, { status: 409 })
      return NextResponse.json(saved, { headers: { 'Cache-Control': 'private, no-store' } })
    }
    if (body?.intent === 'preview') {
      const parsed = previewSchema.safeParse(body)
      if (!parsed.success) return NextResponse.json({ error: '문서 미리보기 입력값을 확인해주세요.' }, { status: 400 })
      if (parsed.data.snapshot !== loaded.snapshot) return NextResponse.json({ error: '출고정보가 변경되었습니다. 새로고침해주세요.' }, { status: 409 })
      const options = { ...parsed.data,
        items: Object.fromEntries(loaded.prepared.items.map((item) => [item.id, { englishName: parsed.data.items[item.id]?.englishName ?? '', hsCode: parsed.data.items[item.id]?.hsCode, unitPriceCny: parsed.data.items[item.id]?.unitPriceCny ?? Number.NaN }])),
        boxes: Object.fromEntries(loaded.prepared.boxes.map((box) => [box.id, { grossWeightKg: parsed.data.boxes[box.id]?.grossWeightKg ?? Number.NaN, cbm: parsed.data.boxes[box.id]?.cbm ?? null }])),
      }
      const editCells: ImportDocumentEditCells = {}
      const buffer = await exportChinaImportDocument(loaded.detail, loaded.metadata, options, {}, true, editCells)
      return NextResponse.json({ html: await renderChinaImportPreview(buffer, editCells) }, { headers: { 'Cache-Control': 'private, no-store' } })
    }
    const parsed = previewSchema.safeParse(body)
    if (!parsed.success) return NextResponse.json({ error: '문서 입력값 형식을 확인해주세요.' }, { status: 400 })
    if (parsed.data.snapshot !== loaded.snapshot) return NextResponse.json({ error: '출고정보 또는 품목정보가 변경되었습니다. 인보이스·패킹리스트를 새로고침해주세요.' }, { status: 409 })
    const [productImages, allItems] = await Promise.all([
      getImportDocumentProductImages({
        userId: loaded.userId, requestedByUserId: loaded.requestedByUserId,
        items: loaded.prepared.items.filter((item) => !item.hsCode.trim())
          .map((item) => ({ sku: item.sku, productName: item.productName })),
      }),
      getAllPurchasingItems(loaded.userId),
    ])
    const existingHsItems = allItems.filter((item) => item.data['HS CODE']?.trim()).map((item) => ({
      sku: item.data['품목코드']!, productName: item.data['품목명']!,
      optionName: item.data['규격정보'], hsCode: item.data['HS CODE']!,
    }))
    const options = { ...parsed.data,
      items: Object.fromEntries(loaded.prepared.items.map((item) => [item.id, { englishName: parsed.data.items[item.id]?.englishName ?? '', hsCode: parsed.data.items[item.id]?.hsCode, unitPriceCny: parsed.data.items[item.id]?.unitPriceCny ?? Number.NaN }])),
      boxes: Object.fromEntries(loaded.prepared.boxes.map((box) => [box.id, { grossWeightKg: parsed.data.boxes[box.id]?.grossWeightKg ?? Number.NaN, cbm: parsed.data.boxes[box.id]?.cbm ?? null }])),
    }
    const buffer = await exportChinaImportDocument(loaded.detail, loaded.metadata, options, { productImages, existingHsItems }, true)
    const filename = `${loaded.prepared.shipmentNo.replace(/[\\/:*?"<>|]/g, '_')}_INV_PL_${parsed.data.template.toUpperCase()}.xlsx`
    return new NextResponse(new Uint8Array(buffer), { headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control': 'private, no-store',
    } })
  } catch (error) {
    console.error('China import document export:', error)
    return NextResponse.json({ error: error instanceof Error ? error.message : '인보이스·패킹리스트를 만들지 못했습니다.' }, { status: 400 })
  }
}
