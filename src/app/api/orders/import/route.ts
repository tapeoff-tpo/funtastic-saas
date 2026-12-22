import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { parseOrderExcel, type ParsedOrderRow } from '@/lib/orders/excel-import'
import { db } from '@/lib/db'
import { excelImportTemplates, orders, orderItems } from '@/lib/db/schema'
import { eq, and } from 'drizzle-orm'
import { generateInternalNo } from '@/lib/orders/internal-no'
import { DEFAULT_ORDER_IMPORT_TEMPLATES, findDefaultOrderImportTemplate } from '@/lib/orders/default-import-templates'
import type { OrderImportMapping } from '@/lib/orders/excel-import-fields'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { parseImportedOrderedAt } from '@/lib/orders/import-date'
import { normalizeImportedOrderItem } from '@/lib/orders/import-normalize'
import { splitPhonePair } from '@/lib/orders/phone-normalize'
import { normalizeShippingAddress } from '@/lib/orders/shipping-address'
import { buildOrderImportPreview, type GroupedImportOrder } from '@/lib/orders/import-preview'

/**
 * POST /api/orders/import
 *
 * Upload an Excel file to import orders.
 * FormData:
 *   - file (.xlsx)
 *   - marketplaceId (string, or 'auto' / omitted for Sabangnet order-confirmation multi-marketplace exports)
 *   - marketplaceName (optional string)
 *   - templateId (optional string)
 *   - dryRun (optional 'true' for read-only validation & mapping preview)
 *
 * Rows with the same (marketplaceId, orderNumber) are split into separate internal orders per item.
 * Skips duplicate orders (same marketplaceId + marketplaceOrderId) without modifying existing rows.
 */

function importedLineAmount(item: { totalAmount: number; quantity: number }): number {
  return item.totalAmount || 0
}

function itemSplitRawData(rawData: Record<string, unknown>, meta: Record<string, unknown>): Record<string, unknown> {
  return {
    ...rawData,
    itemSplit: meta,
  }
}

function isSabangnetImportSource(...values: Array<string | null | undefined>): boolean {
  return values.some((value) => {
    const normalized = value?.trim().toLowerCase()
    return !!normalized && (normalized.includes('sabangnet') || normalized.includes('사방넷'))
  })
}

export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()

  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const workspaceUserId = await getWorkspaceUserId(user.id)

  const formData = await request.formData()
  const file = formData.get('file') as File | null
  const requestedMarketplaceId = String(formData.get('marketplaceId') ?? '').trim()
  const marketplaceName = String(formData.get('marketplaceName') ?? '').trim()
  const templateId = formData.get('templateId') as string | null
  const dryRun = String(formData.get('dryRun') ?? '').trim().toLowerCase() === 'true'

  if (!file) {
    return NextResponse.json({ error: '파일을 선택해주세요' }, { status: 400 })
  }

  // Validate file extension
  if (!file.name.toLowerCase().endsWith('.xlsx')) {
    return NextResponse.json({ error: 'Excel 파일(.xlsx)만 업로드할 수 있습니다' }, { status: 400 })
  }

  try {
    const arrayBuffer = await file.arrayBuffer()
    const buffer = Buffer.from(arrayBuffer)

    const fallbackMarketplaceId = requestedMarketplaceId === 'auto' ? '' : requestedMarketplaceId

    let templateMappings: OrderImportMapping[] | undefined
    if (templateId?.startsWith('default:')) {
      const template = DEFAULT_ORDER_IMPORT_TEMPLATES.find((candidate) => candidate.id === templateId)
      if (!template) {
        return NextResponse.json({ error: '선택한 기본 엑셀 양식을 찾을 수 없습니다' }, { status: 400 })
      }
      templateMappings = template.mappings
    } else if (templateId) {
      const [template] = await db
        .select({ mappings: excelImportTemplates.mappings })
        .from(excelImportTemplates)
        .where(and(eq(excelImportTemplates.id, templateId), eq(excelImportTemplates.userId, workspaceUserId)))
        .limit(1)

      if (!template) {
        return NextResponse.json({ error: '선택한 엑셀 양식을 찾을 수 없습니다' }, { status: 400 })
      }
      templateMappings = template.mappings
    } else if (fallbackMarketplaceId) {
      templateMappings = findDefaultOrderImportTemplate(fallbackMarketplaceId, marketplaceName)?.mappings
    }

    // Parse Excel
    const parseResult = await parseOrderExcel(buffer, templateMappings)
    const isOrderConfirmationFormat = parseResult.detectedFormat === 'sabangnet-order-confirmation'

    if (!isOrderConfirmationFormat && !fallbackMarketplaceId) {
      return NextResponse.json({ error: '마켓플레이스를 입력해주세요' }, { status: 400 })
    }

    if (parseResult.rows.length === 0 && parseResult.errors.length > 0) {
      return NextResponse.json({
        dryRun,
        detectedFormat: parseResult.detectedFormat ?? null,
        inserted: 0,
        insertedItems: 0,
        skipped: 0,
        skippedItems: 0,
        errors: parseResult.errors,
      })
    }

    if (parseResult.rows.length === 0) {
      return NextResponse.json({
        dryRun,
        detectedFormat: parseResult.detectedFormat ?? null,
        inserted: 0,
        insertedItems: 0,
        skipped: 0,
        skippedItems: 0,
        errors: [{ row: 0, message: '데이터가 없습니다' }],
      })
    }

    // Group rows by (marketplaceId, orderNumber) so multi-marketplace files never collide.
    const orderMap = new Map<string, GroupedImportOrder>()
    for (const row of parseResult.rows) {
      const resolvedMarketplaceId = isOrderConfirmationFormat
        ? (row.marketplaceId?.trim() || '')
        : fallbackMarketplaceId
      if (!resolvedMarketplaceId) {
        parseResult.errors.push({
          row: 0,
          message: `주문 ${row.orderNumber}: 마켓플레이스를 확인할 수 없습니다`,
        })
        continue
      }
      const normalizedItem = normalizeImportedOrderItem(row, resolvedMarketplaceId)
      const groupKey = `${resolvedMarketplaceId}\0${row.orderNumber}`
      const existingGroup = orderMap.get(groupKey)
      if (existingGroup) {
        existingGroup.items.push(normalizedItem)
      } else {
        orderMap.set(groupKey, {
          marketplaceId: resolvedMarketplaceId,
          marketplaceName: row.marketplaceName?.trim() || marketplaceName || resolvedMarketplaceId,
          orderNumber: row.orderNumber,
          items: [normalizedItem],
        })
      }
    }

    const groupedOrders = [...orderMap.values()]

    if (dryRun) {
      const preview = await buildOrderImportPreview(workspaceUserId, groupedOrders)
      return NextResponse.json({
        dryRun: true,
        detectedFormat: parseResult.detectedFormat ?? null,
        inserted: 0,
        insertedItems: 0,
        skipped: preview.skippedOrders,
        ...preview,
        errors: parseResult.errors,
      })
    }

    let inserted = 0
    let insertedItems = 0
    let skipped = 0
    let skippedItems = 0
    const insertedOrderIds: string[] = []
    const importErrors: Array<{ row: number; message: string }> = []

    const buildBaseRawData = (
      group: GroupedImportOrder,
      item: ParsedOrderRow,
    ): Record<string, unknown> => {
      if (isOrderConfirmationFormat) {
        return {
          source: 'sabangnet-order-confirmation',
          collectionSource: 'order-excel',
          addressIncluded: false,
          importTemplateId: templateId ?? null,
          sourceFileName: file.name,
          mallName: item.marketplaceName ?? group.marketplaceName,
          mallAccount: item.marketplaceAccount ?? null,
          sabangnetOrderNumber: item.sabangnetOrderNumber ?? null,
          sabangnetProductCode: item.sabangnetProductCode ?? null,
          sabangnetProductName: item.sabangnetProductName ?? null,
        }
      }

      const isSabangnetImport = isSabangnetImportSource(
        group.marketplaceId,
        group.marketplaceName,
        file.name,
        templateId,
      )
      return {
        ...(isSabangnetImport ? { source: 'sabangnet-import-xlsx' } : {}),
        collectionSource: isSabangnetImport ? 'sabangnet-excel' : 'order-excel',
        importTemplateId: templateId ?? null,
        sourceFileName: file.name,
        mallName: group.marketplaceName,
      }
    }

    // Use transaction for the entire batch
    await db.transaction(async (tx) => {
      for (const group of groupedOrders) {
        const { marketplaceId: rowMarketplaceId, orderNumber, items: normalizedItems } = group
        const collectedAt = new Date()
        const first = normalizedItems[0]

        // Check if order already exists (matches orders_marketplace_unique index scope)
        const existing = await tx
          .select({ id: orders.id })
          .from(orders)
          .where(
            and(
              eq(orders.marketplaceId, rowMarketplaceId),
              eq(orders.marketplaceOrderId, orderNumber),
            ),
          )
          .limit(1)

        if (existing.length > 0) {
          skipped++
          skippedItems += normalizedItems.length
          continue
        }

        const orderedAt = parseImportedOrderedAt(first.orderedAt)
        const buyerPhones = splitPhonePair(first.buyerPhone)
        const recipientPhones = splitPhonePair(first.recipientPhone)
        const splitBase = {
          splitAt: new Date().toISOString(),
          totalParts: normalizedItems.length,
        }
        const shippingAddress = normalizeShippingAddress({
          zipCode: first.zipCode ?? '',
          address1: first.recipientAddress,
        })

        try {
          // Insert order
          const [newOrder] = await tx
            .insert(orders)
            .values({
              internalNo: generateInternalNo(),
              userId: workspaceUserId,
              connectionId: null,
              marketplaceId: rowMarketplaceId,
              marketplaceOrderId: orderNumber,
              status: 'new',
              buyerName: first.buyerName,
              buyerPhone: buyerPhones.phone1,
              buyerPhone2: buyerPhones.phone2,
              recipientName: first.recipientName,
              recipientPhone: recipientPhones.phone1,
              recipientPhone2: recipientPhones.phone2,
              shippingAddress,
              orderedAt,
              totalAmount: String(importedLineAmount(first)),
              shippingFee: first.shippingFee == null ? null : String(first.shippingFee),
              deliveryMessage: first.deliveryMessage ?? null,
              rawData: itemSplitRawData(
                buildBaseRawData(group, first),
                { ...splitBase, partIndex: 1, original: true },
              ),
              collectedAt,
            })
            .returning({ id: orders.id })

          const orderItemValue = (orderId: string, item: ParsedOrderRow) => ({
            orderId,
            marketplaceItemId: item.marketplaceItemId ?? null,
            productName: item.productName,
            optionText: item.optionText ?? null,
            quantity: item.quantity,
            unitPrice: String(item.totalAmount / item.quantity),
            sku: item.sku ?? null,
          })

          await tx.insert(orderItems).values(orderItemValue(newOrder.id, first))
          insertedOrderIds.push(newOrder.id)

          for (let index = 1; index < normalizedItems.length; index += 1) {
            const item = normalizedItems[index]
            const [copy] = await tx
              .insert(orders)
              .values({
                internalNo: generateInternalNo(),
                userId: workspaceUserId,
                connectionId: null,
                marketplaceId: rowMarketplaceId,
                marketplaceOrderId: orderNumber,
                status: 'new',
                buyerName: first.buyerName,
                buyerPhone: buyerPhones.phone1,
                buyerPhone2: buyerPhones.phone2,
                recipientName: first.recipientName,
                recipientPhone: recipientPhones.phone1,
                recipientPhone2: recipientPhones.phone2,
                shippingAddress,
                orderedAt,
                totalAmount: String(importedLineAmount(item)),
                shippingFee: first.shippingFee == null ? null : String(first.shippingFee),
                deliveryMessage: first.deliveryMessage ?? null,
                rawData: itemSplitRawData(
                  buildBaseRawData(group, item),
                  { ...splitBase, partIndex: index + 1, originalOrderId: newOrder.id },
                ),
                collectedAt,
                isCopy: true,
              })
              .returning({ id: orders.id })

            await tx.insert(orderItems).values(orderItemValue(copy.id, item))
            insertedOrderIds.push(copy.id)
          }

          inserted++
          insertedItems += normalizedItems.length
        } catch (error) {
          importErrors.push({
            row: 0,
            message: `주문 ${orderNumber}: ${error instanceof Error ? error.message : '저장 실패'}`,
          })
        }
      }
    })

    revalidatePath('/orders')
    revalidateTag('orders', 'max')
    revalidatePath('/analytics')
    revalidateTag('analytics', { expire: 0 })

    return NextResponse.json({
      dryRun: false,
      detectedFormat: parseResult.detectedFormat ?? null,
      inserted,
      insertedItems,
      insertedOrderIds,
      skipped,
      skippedItems,
      errors: [...parseResult.errors, ...importErrors],
    })
  } catch (error) {
    console.error('[OrderImport] Error:', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '파일 처리 중 오류가 발생했습니다' },
      { status: 500 },
    )
  }
}
