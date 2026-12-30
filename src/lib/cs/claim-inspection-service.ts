import { and, asc, desc, eq, inArray, isNotNull, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { claims, inventory, inventoryHistory, orderMemos } from '@/lib/db/schema'
import {
  adjustStockInTransaction,
  expandOrderItemsForDeduction,
  type InventoryTransaction,
} from '@/lib/inventory/actions'
import { normalizeInventoryProductName } from '@/lib/inventory/product-name'
import {
  CLAIM_INSPECTION_FAULT_LABELS,
  CLAIM_INSPECTION_INVENTORY_ACTION_LABELS,
  CLAIM_INSPECTION_VERDICT_LABELS,
  extractClaimInspectionFromRawData,
  type ClaimInspectionInventoryAction,
  type ClaimInspectionInventoryReflectionItem,
  type ClaimInspectionInventoryReflectionSummary,
  type ClaimInspectionRecord,
  type ClaimInspectionReshipDeductionRecord,
  type ValidatedClaimInspectionInput,
} from './claim-inspection'

class ClaimInspectionTransactionError extends Error {
  status: 400 | 404 | 409
  constructor(status: 400 | 404 | 409, message: string) {
    super(message)
    this.status = status
  }
}

export interface ClaimInspectionContext {
  claimId: string
  orderId: string | null
  claimType: string
  claimStatus: string
  inspection: ClaimInspectionRecord | null
  returnableItems: Array<{ sku: string; quantity: number }>
  warehouseZones: string[]
}

export type SaveClaimInspectionResult =
  | {
      ok: true
      claimId: string
      claimStatus: string
      inspection: ClaimInspectionRecord
      inventoryReflectedNow: boolean
      inventoryAlreadyReflected: boolean
      reshipDeductedNow: boolean
      reshipAlreadyDeducted: boolean
      orderlessNotice: string | null
    }
  | {
      ok: false
      status: 400 | 404 | 409
      error: string
    }

async function resolveInventoryTargetOrderId(
  tx: InventoryTransaction,
  workspaceUserId: string,
  claim: {
    id: string
    orderId: string | null
    claimType: 'cancel' | 'return' | 'exchange'
    rawData: Record<string, unknown> | null
  },
): Promise<string | null> {
  if (!claim.orderId) return null

  const source =
    claim.rawData && typeof claim.rawData === 'object' && !Array.isArray(claim.rawData)
      ? (claim.rawData as { source?: unknown }).source
      : null
  if (source !== 'manual') return claim.orderId

  const pickupSource =
    claim.claimType === 'exchange' ? 'manual-exchange-pickup' : 'manual-return-pickup'
  const [pickupClaim] = await tx
    .select({ orderId: claims.orderId })
    .from(claims)
    .where(
      and(
        eq(claims.userId, workspaceUserId),
        eq(claims.claimType, claim.claimType),
        sql`${claims.rawData}->>'source' = ${pickupSource}`,
        sql`${claims.rawData}->>'originalClaimId' = ${claim.id}`,
      ),
    )
    .orderBy(desc(claims.requestedAt))
    .limit(1)

  return pickupClaim?.orderId ?? claim.orderId
}

export async function getClaimInspectionContext(
  workspaceUserId: string,
  claimId: string,
): Promise<ClaimInspectionContext | null> {
  const [claim] = await db
    .select({
      id: claims.id,
      orderId: claims.orderId,
      claimType: claims.claimType,
      claimStatus: claims.claimStatus,
      rawData: claims.rawData,
    })
    .from(claims)
    .where(and(eq(claims.id, claimId), eq(claims.userId, workspaceUserId)))
    .limit(1)

  if (!claim) return null

  const [returnableItems, warehouseRows] = await Promise.all([
    claim.orderId
      ? db.transaction(async (tx) => {
          const targetOrderId = await resolveInventoryTargetOrderId(tx, workspaceUserId, claim)
          if (!targetOrderId) return []
          return expandOrderItemsForDeduction(tx, workspaceUserId, targetOrderId)
        })
      : Promise.resolve([]),
    db
      .selectDistinct({ warehouseZone: inventory.warehouseZone })
      .from(inventory)
      .where(
        and(
          eq(inventory.userId, workspaceUserId),
          isNotNull(inventory.warehouseZone),
          sql`TRIM(${inventory.warehouseZone}) <> ''`,
        ),
      )
      .orderBy(inventory.warehouseZone),
  ])

  const rawZones = warehouseRows
    .map((row) => row.warehouseZone)
    .filter((zone): zone is string => Boolean(zone))
  const warehouseZones = rawZones.includes('1창고')
    ? ['1창고', ...rawZones.filter((zone) => zone !== '1창고')]
    : ['1창고', ...rawZones]

  return {
    claimId: claim.id,
    orderId: claim.orderId,
    claimType: claim.claimType,
    claimStatus: claim.claimStatus,
    inspection: extractClaimInspectionFromRawData(claim.rawData),
    returnableItems,
    warehouseZones,
  }
}

export async function saveClaimInspection(params: {
  workspaceUserId: string
  actorId: string
  claimId: string
  input: ValidatedClaimInspectionInput
}): Promise<SaveClaimInspectionResult> {
  const { workspaceUserId, actorId, claimId, input } = params

  try {
    return await db.transaction(async (tx) => {
    const [claim] = await tx
      .select({
        id: claims.id,
        orderId: claims.orderId,
        claimType: claims.claimType,
        claimStatus: claims.claimStatus,
        rawData: claims.rawData,
      })
      .from(claims)
      .where(and(eq(claims.id, claimId), eq(claims.userId, workspaceUserId)))
      .for('update')
      .limit(1)

    if (!claim) {
      return { ok: false, status: 404, error: '클레임을 찾을 수 없습니다.' }
    }

    const now = new Date()
    const nowIso = now.toISOString()
    const existingInspection = extractClaimInspectionFromRawData(claim.rawData)

    const inventoryAlreadyReflected = Boolean(existingInspection?.inventoryReflectedAt)
    let inventoryReflectedNow = false
    let effectiveInventoryAction: ClaimInspectionInventoryAction = input.inventoryAction
    let inventoryReflectedAt: string | null = existingInspection?.inventoryReflectedAt ?? null
    let inventoryReflectionSummary: ClaimInspectionInventoryReflectionSummary | null =
      existingInspection?.inventoryReflectionSummary ?? null
    let orderlessNotice: string | null = null

    if (inventoryAlreadyReflected) {
      // Idempotency guard: never reflect inventory a second time for the same claim.
      effectiveInventoryAction = existingInspection?.inventoryAction ?? 'no_inventory'
    } else if (!claim.orderId) {
      // Orderless claims always default to no_inventory while still allowing inspection completion.
      effectiveInventoryAction = 'no_inventory'
      inventoryReflectedAt = null
      inventoryReflectionSummary = null
      if (input.inventoryAction !== 'no_inventory') {
        orderlessNotice =
          '원주문 미연동 클레임은 재고 미반영으로 처리되었으며 검수 결과는 정상 저장되었습니다.'
      }
    } else if (
      input.inventoryAction === 'restock_usable'
      || input.inventoryAction === 'restock_defective'
    ) {
      const targetOrderId = await resolveInventoryTargetOrderId(tx, workspaceUserId, claim)
      if (!targetOrderId) {
        return { ok: false, status: 400, error: '연결된 주문을 확인할 수 없어 재고를 반영할 수 없습니다.' }
      }

      const maxItems = await expandOrderItemsForDeduction(tx, workspaceUserId, targetOrderId)
      if (maxItems.length === 0) {
        return {
          ok: false,
          status: 400,
          error: '매핑된 출고 상품(SKU)이 없어 재고를 반영할 수 없습니다. 재고 미반영으로 저장하거나 매핑을 확인해주세요.',
        }
      }

      const defaultWarehouseZone = input.warehouseZone?.trim() || '1창고'
      const rawQuantities =
        input.quantities.length > 0
          ? input.quantities
          : maxItems.map((item) => ({
              sku: item.sku,
              warehouseZone: defaultWarehouseZone,
              availableQuantity: input.inventoryAction === 'restock_usable' ? item.quantity : 0,
              defectiveQuantity: input.inventoryAction === 'restock_defective' ? item.quantity : 0,
            }))

      const maxBySku = new Map(maxItems.map((item) => [item.sku, item.quantity]))
      const requested = new Map<
        string,
        { sku: string; warehouseZone: string; availableQuantity: number; defectiveQuantity: number }
      >()

      for (const item of rawQuantities) {
        const sku = item.sku.trim()
        const warehouseZone = (item.warehouseZone?.trim() || defaultWarehouseZone).trim()
        const availableQuantity = Number(item.availableQuantity)
        const defectiveQuantity = Number(item.defectiveQuantity)

        if (
          !sku
          || !warehouseZone
          || !Number.isInteger(availableQuantity)
          || !Number.isInteger(defectiveQuantity)
          || availableQuantity < 0
          || defectiveQuantity < 0
        ) {
          return { ok: false, status: 400, error: '입고 창고 또는 재고 수량이 올바르지 않습니다.' }
        }

        const key = `${sku}::${warehouseZone}`
        const prev = requested.get(key) ?? {
          sku,
          warehouseZone,
          availableQuantity: 0,
          defectiveQuantity: 0,
        }
        requested.set(key, {
          sku,
          warehouseZone,
          availableQuantity: prev.availableQuantity + availableQuantity,
          defectiveQuantity: prev.defectiveQuantity + defectiveQuantity,
        })
      }

      const totalQuantity = Array.from(requested.values()).reduce(
        (sum, item) => sum + item.availableQuantity + item.defectiveQuantity,
        0,
      )
      if (totalQuantity === 0) {
        return {
          ok: false,
          status: 400,
          error: '재고 반영을 선택한 경우 가용 또는 불용 수량을 1개 이상 입력해주세요.',
        }
      }

      // Enforce per-SKU aggregate limit across zones
      const skuTotals = new Map<string, number>()
      for (const entry of requested.values()) {
        const nextTotal =
          (skuTotals.get(entry.sku) ?? 0) + entry.availableQuantity + entry.defectiveQuantity
        const max = maxBySku.get(entry.sku)
        if (max == null) {
          return { ok: false, status: 400, error: `반품/교환 대상 SKU가 아닙니다: ${entry.sku}` }
        }
        if (nextTotal > max) {
          return {
            ok: false,
            status: 400,
            error: `${entry.sku} 가용/불용 합계는 최대 ${max}개까지 처리할 수 있습니다.`,
          }
        }
        skuTotals.set(entry.sku, nextTotal)
      }

      const actionLabel = claim.claimType === 'exchange' ? '교환검수' : '반품검수'
      const reflectedItems: ClaimInspectionInventoryReflectionItem[] = []

      for (const entry of requested.values()) {
        const quantity = entry.availableQuantity + entry.defectiveQuantity
        if (quantity === 0) continue

        let [record] = await tx
          .select()
          .from(inventory)
          .where(
            and(
              eq(inventory.userId, workspaceUserId),
              eq(inventory.sku, entry.sku),
              eq(inventory.warehouseZone, entry.warehouseZone),
            ),
          )
          .orderBy(desc(inventory.availableStock), asc(inventory.createdAt))
          .limit(1)
          .for('update')

        if (!record) {
          const [template] = await tx
            .select()
            .from(inventory)
            .where(and(eq(inventory.userId, workspaceUserId), eq(inventory.sku, entry.sku)))
            .orderBy(asc(inventory.createdAt))
            .limit(1)

          ;[record] = await tx
            .insert(inventory)
            .values({
              userId: workspaceUserId,
              sku: entry.sku,
              productName: normalizeInventoryProductName(template?.productName) || entry.sku,
              warehouseZone: entry.warehouseZone,
              optionName: template?.optionName ?? null,
              packagingUnit: template?.packagingUnit ?? null,
              totalStock: 0,
              reservedStock: 0,
              availableStock: 0,
              defectiveStock: 0,
            })
            .returning()
        }

        const previousTotal = record.totalStock
        const newTotal = previousTotal + quantity

        await tx
          .update(inventory)
          .set({
            totalStock: newTotal,
            availableStock: record.availableStock + entry.availableQuantity,
            defectiveStock: record.defectiveStock + entry.defectiveQuantity,
            updatedAt: now,
          })
          .where(eq(inventory.id, record.id))

        if (entry.availableQuantity > 0) {
          await tx.insert(inventoryHistory).values({
            inventoryId: record.id,
            userId: workspaceUserId,
            adjustmentReason: 'return',
            delta: entry.availableQuantity,
            previousTotal,
            newTotal: previousTotal + entry.availableQuantity,
            note: `${actionLabel} 가용재고 입고`,
            orderId: targetOrderId,
          })
        }
        if (entry.defectiveQuantity > 0) {
          await tx.insert(inventoryHistory).values({
            inventoryId: record.id,
            userId: workspaceUserId,
            adjustmentReason: 'defective',
            delta: entry.defectiveQuantity,
            previousTotal: previousTotal + entry.availableQuantity,
            newTotal,
            note: `${actionLabel} 불용재고 입고`,
            orderId: targetOrderId,
          })
        }

        reflectedItems.push({
          sku: entry.sku,
          warehouseZone: entry.warehouseZone,
          availableQuantity: entry.availableQuantity,
          defectiveQuantity: entry.defectiveQuantity,
        })
      }

      inventoryReflectedNow = true
      inventoryReflectedAt = nowIso
      const totalAvailableQuantity = reflectedItems.reduce(
        (sum, item) => sum + item.availableQuantity,
        0,
      )
      const totalDefectiveQuantity = reflectedItems.reduce(
        (sum, item) => sum + item.defectiveQuantity,
        0,
      )
      inventoryReflectionSummary = {
        action: effectiveInventoryAction,
        warehouseZone: reflectedItems[0]?.warehouseZone ?? defaultWarehouseZone,
        totalAvailableQuantity,
        totalDefectiveQuantity,
        items: reflectedItems,
      }
    }

    const reshipAlreadyDeducted = Boolean(existingInspection?.reshipDeduction?.deductedAt)
    let reshipDeductedNow = false
    let nextReshipDeduction: ClaimInspectionReshipDeductionRecord | null =
      existingInspection?.reshipDeduction ?? null

    if (!reshipAlreadyDeducted && input.reshipDeduction?.enabled) {
      const targetWarehouseZone = input.reshipDeduction.warehouseZone?.trim() || '1창고'
      const trackingNumber = input.reshipDeduction.trackingNumber?.trim() || null
      const noteParts = [
        'CS 교환/무상 직접 재발송 출고 차감 (사방넷 미경유)',
        trackingNumber ? `송장:${trackingNumber}` : null,
        `claimId:${claim.id}`,
      ].filter(Boolean)
      const deductionNote = noteParts.join(' · ')

      for (const item of input.reshipDeduction.items) {
        const result = await adjustStockInTransaction(
          tx,
          workspaceUserId,
          item.sku,
          -item.quantity,
          'order_ship',
          {
            orderId: claim.orderId ?? undefined,
            warehouseZone: targetWarehouseZone,
            note: deductionNote,
          },
        )
        if (!result.success) {
          throw new ClaimInspectionTransactionError(
            400,
            `${targetWarehouseZone}에서 재발송 출고 차감 대상 SKU(${item.sku})의 재고를 찾을 수 없습니다.`,
          )
        }
      }

      nextReshipDeduction = {
        deductedAt: nowIso,
        deductedBy: actorId,
        warehouseId: targetWarehouseZone,
        warehouseName: targetWarehouseZone,
        items: input.reshipDeduction.items,
        trackingNumber,
        source: 'cs_direct_reship',
      }
      reshipDeductedNow = true
    }

    const nextInspection: ClaimInspectionRecord = {
      status: 'done',
      verdict: input.verdict,
      faultParty: input.faultParty,
      memo: input.memo,
      photos: input.photos,
      inventoryAction: effectiveInventoryAction,
      inventoryReflectedAt,
      inventoryReflectionSummary,
      reshipDeduction: nextReshipDeduction,
      inspectedAt: nowIso,
      inspectedBy: actorId,
    }

    const nextClaimStatus =
      claim.claimStatus === 'requested' ? 'processing' : claim.claimStatus

    await tx
      .update(claims)
      .set({
        claimStatus: nextClaimStatus,
        rawData: sql`jsonb_set(COALESCE(${claims.rawData}, '{}'::jsonb), '{_inspection}', ${JSON.stringify(nextInspection)}::jsonb, true)`,
        updatedAt: now,
      })
      .where(and(eq(claims.id, claim.id), eq(claims.userId, workspaceUserId)))

    // If manual claim has a linked original/pickup sibling, keep its _inspection in sync only if it exists
    const originalClaimId =
      claim.rawData
      && typeof claim.rawData === 'object'
      && !Array.isArray(claim.rawData)
      && typeof (claim.rawData as { originalClaimId?: unknown }).originalClaimId === 'string'
        ? (claim.rawData as { originalClaimId: string }).originalClaimId
        : null
    if (originalClaimId) {
      await tx
        .update(claims)
        .set({
          rawData: sql`jsonb_set(COALESCE(${claims.rawData}, '{}'::jsonb), '{_inspection}', ${JSON.stringify(nextInspection)}::jsonb, true)`,
          updatedAt: now,
        })
        .where(
          and(
            eq(claims.userId, workspaceUserId),
            eq(claims.id, originalClaimId),
            inArray(claims.claimType, ['return', 'exchange']),
          ),
        )
    }

    // Lightweight text-only order_memos summary for backward compatibility when orderId exists (never stores base64).
    if (claim.orderId) {
      const summaryLines = [
        '[물류 상품검수 완료]',
        `판정: ${CLAIM_INSPECTION_VERDICT_LABELS[nextInspection.verdict]}`,
        `귀책: ${CLAIM_INSPECTION_FAULT_LABELS[nextInspection.faultParty]}`,
        `재고처리: ${CLAIM_INSPECTION_INVENTORY_ACTION_LABELS[nextInspection.inventoryAction]}`,
        reshipDeductedNow && nextReshipDeduction
          ? `직접 재발송 출고 차감: ${nextReshipDeduction.warehouseName} · ${nextReshipDeduction.items.map((item) => `${item.sku} x${item.quantity}`).join(', ')}${nextReshipDeduction.trackingNumber ? ` (송장:${nextReshipDeduction.trackingNumber})` : ''}`
          : null,
        nextInspection.memo ? `메모: ${nextInspection.memo}` : null,
        nextInspection.photos.length > 0 ? `검수 사진 URL ${nextInspection.photos.length}건` : null,
      ].filter(Boolean)

      await tx.insert(orderMemos).values({
        orderId: claim.orderId,
        userId: workspaceUserId,
        content: summaryLines.join('\n'),
        memoType: 'return_inspection',
        attachments: [],
      })
    }

    return {
      ok: true,
      claimId: claim.id,
      claimStatus: nextClaimStatus,
      inspection: nextInspection,
      inventoryReflectedNow,
      inventoryAlreadyReflected,
      reshipDeductedNow,
      reshipAlreadyDeducted,
      orderlessNotice,
    }
    })
  } catch (error) {
    if (error instanceof ClaimInspectionTransactionError) {
      return { ok: false, status: error.status, error: error.message }
    }
    throw error
  }
}
