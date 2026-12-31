import { and, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  claims,
  inquiries,
  inquiryReplyEvents,
  inquiryReplyJobs,
  marketplaceConnections,
  orderItems,
  orders,
} from '@/lib/db/schema'
import {
  isRawInquiryDataCompleted,
  isUndefinedInquiryReplyTableError,
} from '@/lib/cs/inquiry-reply'
import { generateInternalNo } from '@/lib/orders/internal-no'
import { lockAndFindMarketplaceOrder } from '@/lib/orders/collection-identity'
import { logOrderChange } from '@/lib/orders/change-log'
import { classifyCancelOrHoldStatus } from '@/lib/shipping/cancelled-waybill-recall'
import {
  MAX_CLAIM_IMAGE_COUNT,
  extractClaimImagesFromRawData,
  extractClaimProcessingMemoFromRawData,
} from '@/lib/orders/claim-attachments'
import {
  extractInquiryAttachmentsFromRawData,
  isDefectOrDamageInquiryText,
  mergeInquiryAttachmentsNonDestructively,
  type InquiryMediaAttachment,
  type InquiryMediaType,
} from '@/lib/cs/inquiry-attachments'
import {
  buildInquiryDetailUrl,
  notifyOrcaInquiryMediaReceived,
  type OrcaInquiryMediaReceivedPayload,
} from '@/lib/cs/orca-inquiry-media-webhook'
import { extractSafeSourceUrl } from '@/lib/cs/kakaobiz'
import {
  isBlankOrPlaceholderText,
  isUsableUnmaskedText,
  normalizeBotIngestEntries,
  shouldUpgradeInquiryQuestion,
  type BotEntityType,
  type NormalizedBotClaim,
  type NormalizedBotInquiry,
  type NormalizedBotOrder,
  type RawIngestEntry,
} from './normalize'

export { isBlankOrPlaceholderText, isUsableUnmaskedText }

export type BotIngestItemStatus =
  | 'inserted'
  | 'would_insert'
  | 'updated'
  | 'would_update'
  | 'skipped_duplicate'
  | 'conflict'
  | 'error'

export interface BotIngestItemReport {
  index: number
  entityType: BotEntityType | 'unknown'
  marketplaceId: string | null
  externalId: string | null
  marketplaceOrderId: string | null
  status: BotIngestItemStatus
  recordId: string | null
  linkedOrderId: string | null
  itemCount?: number
  newMediaAttached?: boolean
  newMediaCount?: number
  newMediaUrls?: string[]
  mediaWebhookDispatched?: boolean
  reasonCode: string
  message: string
}

export interface BotIngestReport {
  ok: boolean
  dryRun: boolean
  botId: string | null
  summary: {
    received: number
    inserted: number
    wouldInsert: number
    updated: number
    wouldUpdate: number
    skippedDuplicate: number
    conflict: number
    error: number
    newMediaAttachedCount: number
    byEntity: {
      order: { inserted: number; wouldInsert: number; updated: number; wouldUpdate: number; skippedDuplicate: number; conflict: number }
      claim: { inserted: number; wouldInsert: number; updated: number; wouldUpdate: number; skippedDuplicate: number; conflict: number }
      inquiry: { inserted: number; wouldInsert: number; updated: number; wouldUpdate: number; skippedDuplicate: number; conflict: number }
    }
  }
  results: BotIngestItemReport[]
}

function readRawOrderId(rawData: unknown): string | null {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return null
  const val = (rawData as Record<string, unknown>).marketplaceOrderId
  return typeof val === 'string' && val.trim() ? val.trim() : null
}

async function resolveConnectionIdForOrder(
  userId: string,
  order: NormalizedBotOrder,
  singleConnectionByMarketplace: Map<string, string | null>,
): Promise<string | null> {
  if (order.connectionId) {
    const [conn] = await db
      .select({ id: marketplaceConnections.id })
      .from(marketplaceConnections)
      .where(
        and(
          eq(marketplaceConnections.id, order.connectionId),
          eq(marketplaceConnections.userId, userId),
          eq(marketplaceConnections.marketplaceId, order.marketplaceId),
        ),
      )
      .limit(1)
    if (conn) return conn.id
  }

  if (order.storeAlias) {
    const normalizedAlias = order.storeAlias.trim().toLowerCase()
    const conns = await db
      .select({
        id: marketplaceConnections.id,
        storeAlias: marketplaceConnections.storeAlias,
        displayName: marketplaceConnections.displayName,
      })
      .from(marketplaceConnections)
      .where(
        and(
          eq(marketplaceConnections.userId, userId),
          eq(marketplaceConnections.marketplaceId, order.marketplaceId),
        ),
      )
    const match = conns.find(
      (c) =>
        c.storeAlias.trim().toLowerCase() === normalizedAlias
        || c.displayName.trim().toLowerCase() === normalizedAlias,
    )
    if (match) return match.id
  }

  if (singleConnectionByMarketplace.has(order.marketplaceId)) {
    return singleConnectionByMarketplace.get(order.marketplaceId) ?? null
  }

  const conns = await db
    .select({ id: marketplaceConnections.id })
    .from(marketplaceConnections)
    .where(
      and(
        eq(marketplaceConnections.userId, userId),
        eq(marketplaceConnections.marketplaceId, order.marketplaceId),
      ),
    )
    .limit(2)
  const resolved = conns.length === 1 ? conns[0].id : null
  singleConnectionByMarketplace.set(order.marketplaceId, resolved)
  return resolved
}

type ExistingOrderRecipientRow = {
  id: string
  userId: string
  isCopy: boolean
  status: string
  previousStatus: string | null
  isHeld: boolean
  holdReason: string | null
  heldAt: Date | null
  marketplaceStatus: string | null
  marketplaceCollectionStatus: string | null
  buyerName: string | null
  recipientName: string | null
  recipientPhone: string | null
  recipientPhone2: string | null
  shippingAddress: { zipCode?: string; address1?: string; address2?: string } | null
}

const BOT_CANCEL_PROTECTED_SHIPPED_STATUSES = new Set(['shipped', 'delivering', 'delivered'])

function buildOrderCancelSyncPatch(
  existing: Pick<
    ExistingOrderRecipientRow,
    'status' | 'previousStatus' | 'isHeld' | 'holdReason' | 'heldAt' | 'marketplaceStatus' | 'marketplaceCollectionStatus'
  >,
  signal: 'cancelled' | 'cancel_requested',
  rawStatusLabel: string | null,
  reason: string | null,
  now: Date,
): {
  hasChanges: boolean
  preservedShipped: boolean
  changedFields: string[]
  updates: Partial<{
    status: 'cancelled'
    previousStatus: 'new' | 'confirmed' | 'preparing' | 'ready' | 'shipped' | 'delivering' | 'delivered' | 'cancelled'
    isHeld: boolean
    holdReason: string | null
    heldAt: Date | null
    marketplaceStatus: string | null
    marketplaceCollectionStatus: string | null
  }>
} {
  if (BOT_CANCEL_PROTECTED_SHIPPED_STATUSES.has(existing.status)) {
    return { hasChanges: false, preservedShipped: true, changedFields: [], updates: {} }
  }

  const updates: Partial<{
    status: 'cancelled'
    previousStatus: 'new' | 'confirmed' | 'preparing' | 'ready' | 'shipped' | 'delivering' | 'delivered' | 'cancelled'
    isHeld: boolean
    holdReason: string | null
    heldAt: Date | null
    marketplaceStatus: string | null
    marketplaceCollectionStatus: string | null
  }> = {}
  const changedFields: string[] = []

  if (signal === 'cancelled') {
    if (existing.status !== 'cancelled') {
      updates.status = 'cancelled'
      updates.previousStatus = existing.status as
        | 'new'
        | 'confirmed'
        | 'preparing'
        | 'ready'
        | 'shipped'
        | 'delivering'
        | 'delivered'
        | 'cancelled'
      changedFields.push('status')
    }
    const nextMktStatus = rawStatusLabel?.trim() || '취소완료'
    if (existing.marketplaceStatus !== nextMktStatus) {
      updates.marketplaceStatus = nextMktStatus
      changedFields.push('marketplaceStatus')
    }
    if (existing.marketplaceCollectionStatus !== 'cancelled') {
      updates.marketplaceCollectionStatus = 'cancelled'
      changedFields.push('marketplaceCollectionStatus')
    }
  } else {
    // cancel_requested / shipping_hold / 출고중지 -> immediately block scan & expose in unrecalled list
    if (existing.status !== 'cancelled') {
      const nextHoldReason = reason?.trim()
        ? `[봇 취소요청] ${reason.trim()}`.slice(0, 300)
        : `[봇 취소요청] ${rawStatusLabel?.trim() || '취소요청'}`.slice(0, 300)
      if (!existing.isHeld) {
        updates.isHeld = true
        updates.heldAt = existing.heldAt ?? now
        updates.previousStatus = existing.status as
          | 'new'
          | 'confirmed'
          | 'preparing'
          | 'ready'
          | 'shipped'
          | 'delivering'
          | 'delivered'
          | 'cancelled'
        updates.holdReason = nextHoldReason
        changedFields.push('isHeld')
      } else if (!existing.holdReason?.trim()) {
        updates.holdReason = nextHoldReason
        changedFields.push('holdReason')
      }
      const nextMktStatus = rawStatusLabel?.trim() || '취소요청'
      if (classifyCancelOrHoldStatus(existing.marketplaceStatus) === null) {
        updates.marketplaceStatus = nextMktStatus
        changedFields.push('marketplaceStatus')
      }
      if (existing.marketplaceCollectionStatus !== 'cancelled') {
        updates.marketplaceCollectionStatus = 'cancelled'
        changedFields.push('marketplaceCollectionStatus')
      }
    }
  }

  return {
    hasChanges: changedFields.length > 0,
    preservedShipped: false,
    changedFields,
    updates,
  }
}

function hasMaskCharacter(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.includes('*')
}

function readExistingShippingAddress(
  value: ExistingOrderRecipientRow['shippingAddress'],
): { zipCode: string; address1: string; address2: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { zipCode: '', address1: '', address2: '' }
  }
  return {
    zipCode: typeof value.zipCode === 'string' ? value.zipCode.trim() : '',
    address1: typeof value.address1 === 'string' ? value.address1.trim() : '',
    address2: typeof value.address2 === 'string' ? value.address2.trim() : '',
  }
}

function buildOrderUnmaskPatch(
  existing: ExistingOrderRecipientRow,
  incoming: NormalizedBotOrder,
): {
  hasChanges: boolean
  changedFields: string[]
  updates: Partial<{
    buyerName: string
    recipientName: string
    recipientPhone: string | null
    recipientPhone2: string | null
    shippingAddress: { zipCode: string; address1: string; address2?: string }
  }>
} {
  const updates: Partial<{
    buyerName: string
    recipientName: string
    recipientPhone: string | null
    recipientPhone2: string | null
    shippingAddress: { zipCode: string; address1: string; address2?: string }
  }> = {}
  const changedFields: string[] = []

  // Never downgrade an already-unmasked real name; only upgrade masked ('*') or blank values.
  if (
    incoming.hasExplicitRecipientName
    && (hasMaskCharacter(existing.recipientName) || isBlankOrPlaceholderText(existing.recipientName))
    && isUsableUnmaskedText(incoming.recipientName)
  ) {
    updates.recipientName = incoming.recipientName.trim()
    changedFields.push('recipientName')
  }

  if (
    incoming.hasExplicitBuyerName
    && (hasMaskCharacter(existing.buyerName) || isBlankOrPlaceholderText(existing.buyerName))
    && isUsableUnmaskedText(incoming.buyerName)
  ) {
    updates.buyerName = incoming.buyerName.trim()
    changedFields.push('buyerName')
  }

  const existingAddr = readExistingShippingAddress(existing.shippingAddress)
  const existingRecipientIsPlaceholder = isBlankOrPlaceholderText(existing.recipientName)
  const existingAddr1IsPlaceholder = isBlankOrPlaceholderText(existingAddr.address1)

  // Non-destructive phone unmasking: never overwrite an existing real phone on a normal order.
  // Exception: when BOTH recipientName AND address1 were system placeholders (e.g. Kakao Gift
  // pending acceptance "배송지미입력" + "카카오선물하기(배송지확인)"), replace temporary pre-acceptance
  // phone values once the real recipient phone arrives.
  const existingPhone1Unmasked = isUsableUnmaskedText(existing.recipientPhone)
  const existingPhone2Unmasked = isUsableUnmaskedText(existing.recipientPhone2)
  const existingPhone1Masked = hasMaskCharacter(existing.recipientPhone)
  const existingPhone2Masked = hasMaskCharacter(existing.recipientPhone2)
  const incomingPhone1 = isUsableUnmaskedText(incoming.recipientPhone) ? incoming.recipientPhone.trim() : null
  const incomingPhone2 = isUsableUnmaskedText(incoming.recipientPhone2) ? incoming.recipientPhone2.trim() : null

  if (!existingPhone1Unmasked && !existingPhone2Unmasked) {
    if (incomingPhone1 || incomingPhone2) {
      if (incomingPhone1) {
        updates.recipientPhone = incomingPhone1
        changedFields.push('recipientPhone')
      } else if (existingPhone1Masked || (existing.recipientPhone && isBlankOrPlaceholderText(existing.recipientPhone))) {
        updates.recipientPhone = null
      }
      if (incomingPhone2) {
        updates.recipientPhone2 = incomingPhone2
        changedFields.push('recipientPhone2')
      } else if (existingPhone2Masked || (existing.recipientPhone2 && isBlankOrPlaceholderText(existing.recipientPhone2))) {
        updates.recipientPhone2 = null
      }
    }
  } else if (existingRecipientIsPlaceholder && existingAddr1IsPlaceholder) {
    if (incomingPhone2 && incomingPhone2 !== existing.recipientPhone2?.trim()) {
      updates.recipientPhone2 = incomingPhone2
      changedFields.push('recipientPhone2')
    }
    const effectivePhone2 = updates.recipientPhone2 ?? existing.recipientPhone2?.trim() ?? null
    if (incomingPhone1 && incomingPhone1 !== existing.recipientPhone?.trim() && incomingPhone1 !== effectivePhone2) {
      updates.recipientPhone = incomingPhone1
      changedFields.push('recipientPhone')
    }
  } else {
    if (existingPhone1Masked && incomingPhone1 && incomingPhone1 !== existing.recipientPhone2?.trim()) {
      updates.recipientPhone = incomingPhone1
      changedFields.push('recipientPhone')
    }
    if (existingPhone2Masked && incomingPhone2 && incomingPhone2 !== existing.recipientPhone?.trim()) {
      updates.recipientPhone2 = incomingPhone2
      changedFields.push('recipientPhone2')
    }
  }

  // Non-destructive address unmasking: upgrade masked ('*') or blank/placeholder sub-fields only,
  // avoiding appending address2 onto an already-complete single-line unmasked address1.
  const incomingZip = isUsableUnmaskedText(incoming.shippingAddress.zipCode) ? incoming.shippingAddress.zipCode.trim() : null
  const incomingAddr1 = isUsableUnmaskedText(incoming.shippingAddress.address1) ? incoming.shippingAddress.address1.trim() : null
  const incomingAddr2 = isUsableUnmaskedText(incoming.shippingAddress.address2) ? incoming.shippingAddress.address2.trim() : null

  const existingAddr1NeedsUpgrade = hasMaskCharacter(existingAddr.address1) || existingAddr1IsPlaceholder
  const existingZipNeedsUpgrade =
    hasMaskCharacter(existingAddr.zipCode)
    || isBlankOrPlaceholderText(existingAddr.zipCode)
    || (existingAddr1IsPlaceholder && Boolean(incomingAddr1))
  const nextZip = existingZipNeedsUpgrade && incomingZip
    ? incomingZip
    : existingAddr.zipCode
  const nextAddr1 = existingAddr1NeedsUpgrade && incomingAddr1
    ? incomingAddr1
    : existingAddr.address1
  const existingAddr2IsPlaceholder = isBlankOrPlaceholderText(existingAddr.address2)
  let nextAddr2 = existingAddr.address2
  if (
    (
      hasMaskCharacter(existingAddr.address2)
      || (existingAddr2IsPlaceholder && existingAddr1NeedsUpgrade)
    )
    && incomingAddr2
  ) {
    nextAddr2 = incomingAddr2
  } else if (
    existingAddr1IsPlaceholder
    && Boolean(incomingAddr1)
    && !incomingAddr2
    && existingAddr2IsPlaceholder
  ) {
    // Remove leftover placeholder residue in address2 when upgrading placeholder address1 to a single-line real address
    nextAddr2 = ''
  }

  if (
    nextZip !== existingAddr.zipCode
    || nextAddr1 !== existingAddr.address1
    || nextAddr2 !== existingAddr.address2
  ) {
    updates.shippingAddress = {
      zipCode: nextZip,
      address1: nextAddr1,
      ...(nextAddr2 ? { address2: nextAddr2 } : {}),
    }
    changedFields.push('shippingAddress')
  }

  return {
    hasChanges: changedFields.length > 0,
    changedFields,
    updates,
  }
}

async function inspectOrderCandidate(
  userId: string,
  order: NormalizedBotOrder,
): Promise<{
  status: 'ready' | 'would_update' | 'skipped_duplicate' | 'conflict' | 'error'
  existingOrderId: string | null
  reasonCode: string
  message: string
}> {
  const existingOrders = await db
    .select({
      id: orders.id,
      userId: orders.userId,
      isCopy: orders.isCopy,
      status: orders.status,
      previousStatus: orders.previousStatus,
      isHeld: orders.isHeld,
      holdReason: orders.holdReason,
      heldAt: orders.heldAt,
      marketplaceStatus: orders.marketplaceStatus,
      marketplaceCollectionStatus: orders.marketplaceCollectionStatus,
      buyerName: orders.buyerName,
      recipientName: orders.recipientName,
      recipientPhone: orders.recipientPhone,
      recipientPhone2: orders.recipientPhone2,
      shippingAddress: orders.shippingAddress,
    })
    .from(orders)
    .where(
      and(
        eq(orders.marketplaceId, order.marketplaceId),
        eq(orders.marketplaceOrderId, order.marketplaceOrderId),
      ),
    )

  if (existingOrders.length > 0) {
    if (existingOrders.some((row) => row.userId !== userId)) {
      return {
        status: 'conflict',
        existingOrderId: null,
        reasonCode: 'WORKSPACE_ORDER_CONFLICT',
        message: '동일 주문번호가 다른 워크스페이스에 등록되어 있어 건너뛰었습니다.',
      }
    }

    const sortedRows = [...existingOrders].sort((a, b) => Number(a.isCopy) - Number(b.isCopy))
    const primaryOrderId = sortedRows[0].id
    const now = new Date()
    const changedFieldSet = new Set<string>()
    let updateRowCount = 0
    let cancelSyncRowCount = 0
    let preservedShippedCount = 0

    for (const row of sortedRows) {
      const unmaskPatch = buildOrderUnmaskPatch(row, order)
      const cancelPatch = order.cancelSignal
        ? buildOrderCancelSyncPatch(
            row,
            order.cancelSignal,
            order.marketplaceStatus,
            order.cancelReason,
            now,
          )
        : null
      if (cancelPatch?.preservedShipped) preservedShippedCount += 1
      if (cancelPatch?.hasChanges) cancelSyncRowCount += 1
      if (unmaskPatch.hasChanges || cancelPatch?.hasChanges) {
        updateRowCount += 1
        for (const field of unmaskPatch.changedFields) changedFieldSet.add(field)
        if (cancelPatch) {
          for (const field of cancelPatch.changedFields) changedFieldSet.add(field)
        }
      }
    }

    if (cancelSyncRowCount > 0) {
      return {
        status: 'would_update',
        existingOrderId: primaryOrderId,
        reasonCode: 'WOULD_SYNC_ORDER_CANCEL_BLOCK',
        message: `기존 미출고 주문(${cancelSyncRowCount}행)을 취소 차단 상태로 자동 동기화할 예정입니다 (${[...changedFieldSet].join(', ')}).`,
      }
    }

    if (updateRowCount > 0) {
      return {
        status: 'would_update',
        existingOrderId: primaryOrderId,
        reasonCode: 'WOULD_UNMASK_ORDER_RECIPIENT',
        message: `기존 주문(${updateRowCount}행)의 마스킹된 수령인/배송지 정보(${[...changedFieldSet].join(', ')})를 비파괴 갱신할 예정입니다.`,
      }
    }

    if (order.cancelSignal && preservedShippedCount > 0) {
      return {
        status: 'skipped_duplicate',
        existingOrderId: primaryOrderId,
        reasonCode: 'ALREADY_SHIPPED_PRESERVED',
        message: '이미 실제 출고완료된 주문이므로 기존 출고·재고 원장을 보존했습니다.',
      }
    }

    return {
      status: 'skipped_duplicate',
      existingOrderId: primaryOrderId,
      reasonCode: 'DUPLICATE_ORDER',
      message: '이미 등록된 주문입니다. 기존 주문과 재고는 변경하지 않았습니다.',
    }
  }

  if (order.missingForInsert || !order.orderedAt || order.items.length === 0) {
    return {
      status: 'error',
      existingOrderId: null,
      reasonCode: order.missingForInsert?.reasonCode ?? 'INVALID_ORDER_ITEMS',
      message: order.missingForInsert?.message ?? '신규 주문 등록에 필요한 필수 필드가 누락되었습니다.',
    }
  }

  const itemIds = order.items
    .map((item) => item.marketplaceItemId)
    .filter((id): id is string => Boolean(id))

  if (itemIds.length > 0) {
    const itemCollisions = await db
      .select({
        marketplaceOrderId: orders.marketplaceOrderId,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(
        and(
          eq(orders.marketplaceId, order.marketplaceId),
          inArray(orderItems.marketplaceItemId, itemIds),
        ),
      )
      .limit(1)

    if (itemCollisions.length > 0 && itemCollisions[0].marketplaceOrderId !== order.marketplaceOrderId) {
      return {
        status: 'conflict',
        existingOrderId: null,
        reasonCode: 'PRODUCT_ORDER_CONFLICT',
        message: '동일 상품주문번호가 다른 주문에 이미 등록되어 있어 보류했습니다.',
      }
    }
  }

  return {
    status: 'ready',
    existingOrderId: null,
    reasonCode: 'READY',
    message: '신규 주문 등록 대상입니다.',
  }
}

async function insertOrderAtomically(
  userId: string,
  order: NormalizedBotOrder,
  connectionId: string | null,
): Promise<BotIngestItemReport[]> {
  const itemIds = order.items
    .map((item) => item.marketplaceItemId)
    .filter((id): id is string => Boolean(id))

  const outcome = await db.transaction(async (tx) => {
    const existingOrders = await lockAndFindMarketplaceOrder(tx, order.marketplaceId, order.marketplaceOrderId)

    if (existingOrders.length > 0) {
      if (existingOrders.some((row) => row.userId !== userId)) {
        return {
          status: 'conflict' as const,
          recordId: null,
          reasonCode: 'WORKSPACE_ORDER_CONFLICT',
          message: '동일 주문번호가 다른 워크스페이스에 등록되어 있어 건너뛰었습니다.',
        }
      }

      const existingIds = existingOrders.map((row) => row.id)
      const lockedRows = await tx
        .select({
          id: orders.id,
          userId: orders.userId,
          isCopy: orders.isCopy,
          status: orders.status,
          previousStatus: orders.previousStatus,
          isHeld: orders.isHeld,
          holdReason: orders.holdReason,
          heldAt: orders.heldAt,
          marketplaceStatus: orders.marketplaceStatus,
          marketplaceCollectionStatus: orders.marketplaceCollectionStatus,
          buyerName: orders.buyerName,
          recipientName: orders.recipientName,
          recipientPhone: orders.recipientPhone,
          recipientPhone2: orders.recipientPhone2,
          shippingAddress: orders.shippingAddress,
        })
        .from(orders)
        .where(and(eq(orders.userId, userId), inArray(orders.id, existingIds)))

      const sortedRows = [...lockedRows].sort((a, b) => Number(a.isCopy) - Number(b.isCopy))
      const primaryOrderId = sortedRows[0]?.id ?? existingOrders[0].id
      const now = new Date()
      const changedFieldSet = new Set<string>()
      let updatedRowCount = 0
      let cancelSyncedRowCount = 0
      let preservedShippedCount = 0

      for (const row of sortedRows) {
        const unmaskPatch = buildOrderUnmaskPatch(row, order)
        const cancelPatch = order.cancelSignal
          ? buildOrderCancelSyncPatch(
              row,
              order.cancelSignal,
              order.marketplaceStatus,
              order.cancelReason,
              now,
            )
          : null

        if (cancelPatch?.preservedShipped) preservedShippedCount += 1
        if (!unmaskPatch.hasChanges && !cancelPatch?.hasChanges) continue

        await tx
          .update(orders)
          .set({
            ...unmaskPatch.updates,
            ...(cancelPatch ? cancelPatch.updates : {}),
            updatedAt: now,
          })
          .where(and(eq(orders.id, row.id), eq(orders.userId, userId)))

        updatedRowCount += 1
        for (const field of unmaskPatch.changedFields) changedFieldSet.add(field)
        if (cancelPatch?.hasChanges) {
          cancelSyncedRowCount += 1
          for (const field of cancelPatch.changedFields) changedFieldSet.add(field)
          try {
            await logOrderChange(
              {
                orderId: row.id,
                userId,
                action: 'bot.cancel_sync',
                title:
                  order.cancelSignal === 'cancelled'
                    ? '봇 취소 완료 자동 동기화'
                    : '봇 취소요청 출고차단 자동 동기화',
                description:
                  order.cancelReason
                  ?? order.marketplaceStatus
                  ?? (order.cancelSignal === 'cancelled' ? '취소완료' : '취소요청'),
                before: {
                  status: row.status,
                  isHeld: row.isHeld,
                  marketplaceStatus: row.marketplaceStatus,
                },
                after: {
                  status: cancelPatch.updates.status ?? row.status,
                  isHeld: cancelPatch.updates.isHeld ?? row.isHeld,
                  marketplaceStatus:
                    cancelPatch.updates.marketplaceStatus ?? row.marketplaceStatus,
                },
              },
              tx,
            )
          } catch {
            // Optional change-log table may be absent in minimal test schemas
          }
        }
      }

      if (cancelSyncedRowCount > 0) {
        return {
          status: 'updated' as const,
          recordId: primaryOrderId,
          reasonCode: 'SYNCED_ORDER_CANCEL_BLOCK',
          message: `기존 미출고 주문(${cancelSyncedRowCount}행)을 취소 차단 상태로 자동 동기화했습니다 (${[...changedFieldSet].join(', ')}).`,
        }
      }

      if (updatedRowCount > 0) {
        return {
          status: 'updated' as const,
          recordId: primaryOrderId,
          reasonCode: 'UPDATED_ORDER_RECIPIENT',
          message: `기존 주문(${updatedRowCount}행)의 마스킹된 수령인/배송지 정보(${[...changedFieldSet].join(', ')})를 비파괴 갱신했습니다.`,
        }
      }

      if (order.cancelSignal && preservedShippedCount > 0) {
        return {
          status: 'skipped_duplicate' as const,
          recordId: primaryOrderId,
          reasonCode: 'ALREADY_SHIPPED_PRESERVED',
          message: '이미 실제 출고완료된 주문이므로 기존 출고·재고 원장을 보존했습니다.',
        }
      }

      return {
        status: 'skipped_duplicate' as const,
        recordId: primaryOrderId,
        reasonCode: 'DUPLICATE_ORDER',
        message: '이미 등록된 주문입니다. 기존 주문과 재고는 변경하지 않았습니다.',
      }
    }

    if (order.missingForInsert || !order.orderedAt || order.items.length === 0) {
      return {
        status: 'error' as const,
        recordId: null,
        reasonCode: order.missingForInsert?.reasonCode ?? 'INVALID_ORDER_ITEMS',
        message: order.missingForInsert?.message ?? '신규 주문 등록에 필요한 필수 필드가 누락되었습니다.',
      }
    }

    if (itemIds.length > 0) {
      const itemCollisions = await tx
        .select({ marketplaceOrderId: orders.marketplaceOrderId })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(
          and(
            eq(orders.marketplaceId, order.marketplaceId),
            inArray(orderItems.marketplaceItemId, itemIds),
          ),
        )
        .limit(1)

      if (itemCollisions.length > 0 && itemCollisions[0].marketplaceOrderId !== order.marketplaceOrderId) {
        return {
          status: 'conflict' as const,
          recordId: null,
          reasonCode: 'PRODUCT_ORDER_CONFLICT',
          message: '동일 상품주문번호가 다른 주문에 이미 등록되어 있어 보류했습니다.',
        }
      }
    }

    const now = new Date()
    const initialOrderStatus = order.cancelSignal === 'cancelled' ? 'cancelled' : 'new'
    const initialIsHeld = order.cancelSignal === 'cancel_requested'
    const initialHoldReason = initialIsHeld
      ? `[봇 취소요청] ${order.cancelReason ?? order.marketplaceStatus ?? '취소요청'}`.slice(0, 300)
      : null
    const [insertedOrder] = await tx
      .insert(orders)
      .values({
        internalNo: generateInternalNo(),
        userId,
        connectionId,
        marketplaceId: order.marketplaceId,
        marketplaceOrderId: order.marketplaceOrderId,
        status: initialOrderStatus,
        isHeld: initialIsHeld,
        holdReason: initialHoldReason,
        heldAt: initialIsHeld ? now : null,
        marketplaceStatus: order.marketplaceStatus,
        marketplaceCollectionStatus: order.marketplaceCollectionStatus,
        buyerName: order.buyerName,
        buyerPhone: order.buyerPhone,
        buyerPhone2: order.buyerPhone2,
        recipientName: order.recipientName,
        recipientPhone: order.recipientPhone,
        recipientPhone2: order.recipientPhone2,
        shippingAddress: order.shippingAddress,
        orderedAt: order.orderedAt,
        totalAmount: String(order.totalAmount),
        shippingFee: order.shippingFee != null ? String(order.shippingFee) : null,
        shippingType: order.shippingType,
        deliveryMessage: order.deliveryMessage,
        rawData: order.rawData,
        collectedAt: now,
        isCopy: false,
      })
      .onConflictDoNothing()
      .returning({ id: orders.id })

    if (!insertedOrder) {
      return {
        status: 'skipped_duplicate' as const,
        recordId: null,
        reasonCode: 'DUPLICATE_ORDER',
        message: '이미 등록된 주문입니다.',
      }
    }

    await tx.insert(orderItems).values(
      order.items.map((item) => ({
        orderId: insertedOrder.id,
        marketplaceItemId: item.marketplaceItemId,
        productName: item.productName,
        optionText: item.optionText,
        quantity: item.quantity,
        unitPrice: String(item.unitPrice),
        sku: item.sku,
      })),
    )

    return {
      status: 'inserted' as const,
      recordId: insertedOrder.id,
      reasonCode: 'INSERTED',
      message: `신규 주문 및 품목 ${order.items.length}건을 등록했습니다.`,
    }
  })

  return order.indices.map((index) => ({
    index,
    entityType: 'order',
    marketplaceId: order.marketplaceId,
    externalId: order.marketplaceOrderId,
    marketplaceOrderId: order.marketplaceOrderId,
    status: outcome.status,
    recordId: outcome.recordId,
    linkedOrderId: outcome.recordId,
    itemCount: order.items.length,
    reasonCode: outcome.reasonCode,
    message: outcome.message,
  }))
}

async function resolveLinkedOrderId(
  userId: string,
  marketplaceId: string,
  marketplaceOrderId: string | null,
): Promise<string | null> {
  if (!marketplaceOrderId) return null
  const [match] = await db
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.userId, userId),
        eq(orders.marketplaceId, marketplaceId),
        eq(orders.marketplaceOrderId, marketplaceOrderId),
        eq(orders.isCopy, false),
      ),
    )
    .limit(1)
  return match?.id ?? null
}

function readRawNonEmptyString(
  rawData: Record<string, unknown> | null | undefined,
  keys: readonly string[],
): string | null {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return null
  for (const key of keys) {
    const val = rawData[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
  }
  return null
}

function buildClaimNonDestructivePatch(
  existing: {
    orderId: string | null
    claimStatus: string
    reason: string | null
    rawData: Record<string, unknown> | null
  },
  claim: NormalizedBotClaim,
  linkedOrderId: string | null,
): {
  hasChanges: boolean
  nextStatus: NormalizedBotClaim['claimStatus'] | null
  nextReason: string | null
  nextOrderId: string | null
  rawPatch: Record<string, unknown>
} {
  const rawPatch: Record<string, unknown> = {}
  let hasChanges = false

  // Non-destructive status progression only:
  // - requested -> processing
  // - for cancel claims: requested/processing -> completed (never downgrade or alter terminal states)
  const nextStatus =
    existing.claimStatus === 'requested' && claim.claimStatus === 'processing'
      ? 'processing'
      : claim.claimType === 'cancel'
          && (existing.claimStatus === 'requested' || existing.claimStatus === 'processing')
          && claim.claimStatus === 'completed'
        ? 'completed'
        : null
  if (nextStatus) {
    hasChanges = true
    rawPatch.originalStatus = claim.rawData.originalStatus ?? nextStatus
  }

  // Only fill reason when existing reason is empty; never overwrite existing customer reason.
  const nextReason = !existing.reason?.trim() && claim.reason ? claim.reason : null
  if (nextReason) {
    hasChanges = true
    rawPatch.originalText = nextReason
  }

  const nextOrderId = !existing.orderId && linkedOrderId ? linkedOrderId : null
  if (nextOrderId) {
    hasChanges = true
  }

  // Union existing sanitized images + newly provided images (never remove existing images).
  if (claim.images.length > 0) {
    const existingImages = extractClaimImagesFromRawData(existing.rawData)
    const seen = new Set(existingImages)
    const merged = [...existingImages]
    for (const url of claim.images) {
      if (merged.length >= MAX_CLAIM_IMAGE_COUNT) break
      if (!seen.has(url)) {
        seen.add(url)
        merged.push(url)
      }
    }
    if (merged.length > existingImages.length) {
      hasChanges = true
      rawPatch.images = merged
    }
  }

  // Only backfill processingMemo when missing; never overwrite an existing operator memo.
  const existingMemo = extractClaimProcessingMemoFromRawData(existing.rawData)
  if (!existingMemo && claim.processingMemo) {
    hasChanges = true
    rawPatch.processingMemo = claim.processingMemo
  }

  if (claim.productName && !readRawNonEmptyString(existing.rawData, ['productName', 'productTitle', 'itemTitle'])) {
    hasChanges = true
    rawPatch.productName = claim.productName
  }
  if (claim.optionName && !readRawNonEmptyString(existing.rawData, ['optionName', 'optionText'])) {
    hasChanges = true
    rawPatch.optionName = claim.optionName
  }
  if (claim.buyerName && !readRawNonEmptyString(existing.rawData, ['buyerName', 'ordererCompanyName'])) {
    hasChanges = true
    rawPatch.buyerName = claim.buyerName
  }

  return { hasChanges, nextStatus, nextReason, nextOrderId, rawPatch }
}

async function inspectClaimCandidate(
  userId: string,
  claim: NormalizedBotClaim,
): Promise<BotIngestItemReport> {
  const [existing] = await db
    .select({
      id: claims.id,
      orderId: claims.orderId,
      claimType: claims.claimType,
      claimStatus: claims.claimStatus,
      reason: claims.reason,
      rawData: claims.rawData,
    })
    .from(claims)
    .where(
      and(
        eq(claims.marketplaceId, claim.marketplaceId),
        eq(claims.marketplaceClaimId, claim.marketplaceClaimId),
      ),
    )
    .limit(1)

  if (existing) {
    const existingOrderIdStr = readRawOrderId(existing.rawData)
    const isCollision =
      existing.claimType !== claim.claimType
      || (existingOrderIdStr && claim.marketplaceOrderId && existingOrderIdStr !== claim.marketplaceOrderId)

    if (isCollision) {
      return {
        index: claim.index,
        entityType: 'claim',
        marketplaceId: claim.marketplaceId,
        externalId: claim.marketplaceClaimId,
        marketplaceOrderId: claim.marketplaceOrderId,
        status: 'conflict',
        recordId: existing.id,
        linkedOrderId: existing.orderId,
        reasonCode: 'CLAIM_ID_COLLISION',
        message: `기존 클레임(${existing.claimType})과 동일한 원본 ID가 충돌합니다.`,
      }
    }

    const linkedOrderId = existing.orderId
      ? existing.orderId
      : await resolveLinkedOrderId(userId, claim.marketplaceId, claim.marketplaceOrderId)
    const patch = buildClaimNonDestructivePatch(existing, claim, linkedOrderId)
    if (patch.hasChanges) {
      return {
        index: claim.index,
        entityType: 'claim',
        marketplaceId: claim.marketplaceId,
        externalId: claim.marketplaceClaimId,
        marketplaceOrderId: claim.marketplaceOrderId,
        status: 'would_update',
        recordId: existing.id,
        linkedOrderId: patch.nextOrderId ?? existing.orderId,
        reasonCode: 'WOULD_ENRICH_CLAIM',
        message: '기존 클레임의 누락된 사유·메모·첨부사진 또는 진행 상태를 비파괴 보완할 예정입니다.',
      }
    }

    return {
      index: claim.index,
      entityType: 'claim',
      marketplaceId: claim.marketplaceId,
      externalId: claim.marketplaceClaimId,
      marketplaceOrderId: claim.marketplaceOrderId,
      status: 'skipped_duplicate',
      recordId: existing.id,
      linkedOrderId: existing.orderId,
      reasonCode: 'DUPLICATE_CLAIM',
      message: '이미 등록된 클레임입니다.',
    }
  }

  const linkedOrderId = await resolveLinkedOrderId(userId, claim.marketplaceId, claim.marketplaceOrderId)
  return {
    index: claim.index,
    entityType: 'claim',
    marketplaceId: claim.marketplaceId,
    externalId: claim.marketplaceClaimId,
    marketplaceOrderId: claim.marketplaceOrderId,
    status: 'would_insert',
    recordId: null,
    linkedOrderId,
    reasonCode: 'READY',
    message: '신규 클레임 등록 대상입니다.',
  }
}

async function syncCancelClaimToUnshippedOrders(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  userId: string,
  claim: NormalizedBotClaim,
  effectiveClaimStatus: NormalizedBotClaim['claimStatus'],
  linkedOrderId: string | null,
  now: Date,
): Promise<number> {
  if (claim.claimType !== 'cancel') return 0
  if (effectiveClaimStatus === 'rejected' || effectiveClaimStatus === 'withdrawn') return 0

  const signal: 'cancelled' | 'cancel_requested' =
    effectiveClaimStatus === 'completed' ? 'cancelled' : 'cancel_requested'
  const rawOriginalStatus =
    typeof claim.rawData.originalStatus === 'string' && claim.rawData.originalStatus.trim()
      ? claim.rawData.originalStatus.trim()
      : signal === 'cancelled'
        ? '취소완료'
        : '취소요청'
  const productOrderId =
    typeof claim.rawData.productOrderId === 'string' && claim.rawData.productOrderId.trim()
      ? claim.rawData.productOrderId.trim()
      : null

  const candidateOrderIdSet = new Set<string>()
  if (linkedOrderId) candidateOrderIdSet.add(linkedOrderId)

  if (claim.marketplaceOrderId) {
    const byOrderNo = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.userId, userId),
          eq(orders.marketplaceId, claim.marketplaceId),
          eq(orders.marketplaceOrderId, claim.marketplaceOrderId),
        ),
      )
    for (const row of byOrderNo) candidateOrderIdSet.add(row.id)
  }

  if (productOrderId) {
    const byItemId = await tx
      .select({ id: orders.id })
      .from(orderItems)
      .innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(
        and(
          eq(orders.userId, userId),
          eq(orders.marketplaceId, claim.marketplaceId),
          eq(orderItems.marketplaceItemId, productOrderId),
        ),
      )
    for (const row of byItemId) candidateOrderIdSet.add(row.id)
  }

  const candidateOrderIds = Array.from(candidateOrderIdSet)
  if (candidateOrderIds.length === 0) return 0

  const targetOrders = await tx
    .select({
      id: orders.id,
      status: orders.status,
      previousStatus: orders.previousStatus,
      isHeld: orders.isHeld,
      holdReason: orders.holdReason,
      heldAt: orders.heldAt,
      marketplaceStatus: orders.marketplaceStatus,
      marketplaceCollectionStatus: orders.marketplaceCollectionStatus,
    })
    .from(orders)
    .where(and(eq(orders.userId, userId), inArray(orders.id, candidateOrderIds)))
    .for('update')

  let syncedCount = 0
  for (const row of targetOrders) {
    const cancelPatch = buildOrderCancelSyncPatch(
      row,
      signal,
      rawOriginalStatus,
      claim.reason,
      now,
    )
    if (!cancelPatch.hasChanges) continue

    await tx
      .update(orders)
      .set({
        ...cancelPatch.updates,
        updatedAt: now,
      })
      .where(and(eq(orders.id, row.id), eq(orders.userId, userId)))

    syncedCount += 1
    try {
      await logOrderChange(
        {
          orderId: row.id,
          userId,
          action: 'bot.cancel_claim_sync',
          title:
            signal === 'cancelled'
              ? '봇 취소 클레임 자동 차단 동기화(취소완료)'
              : '봇 취소 클레임 자동 차단 동기화(취소요청)',
          description: claim.reason ?? rawOriginalStatus,
          before: {
            status: row.status,
            isHeld: row.isHeld,
            marketplaceStatus: row.marketplaceStatus,
          },
          after: {
            status: cancelPatch.updates.status ?? row.status,
            isHeld: cancelPatch.updates.isHeld ?? row.isHeld,
            marketplaceStatus: cancelPatch.updates.marketplaceStatus ?? row.marketplaceStatus,
          },
          metadata: {
            marketplaceClaimId: claim.marketplaceClaimId,
            claimStatus: effectiveClaimStatus,
          },
        },
        tx,
      )
    } catch {
      // Optional change-log table may be absent in minimal test schemas
    }
  }

  return syncedCount
}

async function insertClaimAtomically(
  userId: string,
  claim: NormalizedBotClaim,
): Promise<BotIngestItemReport> {
  const lockKey = ['claims', claim.marketplaceId, claim.marketplaceClaimId].join(':')

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey})::bigint)`)

    const [existing] = await tx
      .select({
        id: claims.id,
        userId: claims.userId,
        orderId: claims.orderId,
        claimType: claims.claimType,
        claimStatus: claims.claimStatus,
        reason: claims.reason,
        rawData: claims.rawData,
      })
      .from(claims)
      .where(
        and(
          eq(claims.marketplaceId, claim.marketplaceId),
          eq(claims.marketplaceClaimId, claim.marketplaceClaimId),
        ),
      )
      .limit(1)

    if (existing) {
      const existingOrderIdStr = readRawOrderId(existing.rawData)
      const isCollision =
        existing.claimType !== claim.claimType
        || (existingOrderIdStr && claim.marketplaceOrderId && existingOrderIdStr !== claim.marketplaceOrderId)

      if (isCollision) {
        return {
          index: claim.index,
          entityType: 'claim',
          marketplaceId: claim.marketplaceId,
          externalId: claim.marketplaceClaimId,
          marketplaceOrderId: claim.marketplaceOrderId,
          status: 'conflict',
          recordId: existing.id,
          linkedOrderId: existing.orderId,
          reasonCode: 'CLAIM_ID_COLLISION',
          message: `기존 클레임(${existing.claimType})과 동일한 원본 ID가 충돌합니다.`,
        }
      }

      let linkedOrderId = existing.orderId
      if (!linkedOrderId && claim.marketplaceOrderId) {
        const [match] = await tx
          .select({ id: orders.id })
          .from(orders)
          .where(
            and(
              eq(orders.userId, userId),
              eq(orders.marketplaceId, claim.marketplaceId),
              eq(orders.marketplaceOrderId, claim.marketplaceOrderId),
              eq(orders.isCopy, false),
            ),
          )
          .limit(1)
        linkedOrderId = match?.id ?? null
      }

      const now = new Date()
      const patch = buildClaimNonDestructivePatch(existing, claim, linkedOrderId)
      const effectiveStatus = (patch.nextStatus ?? existing.claimStatus) as NormalizedBotClaim['claimStatus']
      if (patch.hasChanges && existing.userId === userId) {
        const mergedRawPatch = {
          ...patch.rawPatch,
          enrichedAt: now.toISOString(),
        }
        const [updated] = await tx
          .update(claims)
          .set({
            ...(patch.nextOrderId ? { orderId: sql`COALESCE(${claims.orderId}, ${patch.nextOrderId}::uuid)` } : {}),
            ...(patch.nextStatus ? { claimStatus: patch.nextStatus } : {}),
            ...(patch.nextReason ? { reason: sql`COALESCE(NULLIF(TRIM(${claims.reason}), ''), ${patch.nextReason})` } : {}),
            rawData: sql`COALESCE(${claims.rawData}, '{}'::jsonb) || ${JSON.stringify(mergedRawPatch)}::jsonb`,
            updatedAt: now,
          })
          .where(and(eq(claims.id, existing.id), eq(claims.userId, userId)))
          .returning({ id: claims.id, orderId: claims.orderId })

        if (updated) {
          const syncedOrders = await syncCancelClaimToUnshippedOrders(
            tx,
            userId,
            claim,
            effectiveStatus,
            updated.orderId ?? linkedOrderId,
            now,
          )
          return {
            index: claim.index,
            entityType: 'claim',
            marketplaceId: claim.marketplaceId,
            externalId: claim.marketplaceClaimId,
            marketplaceOrderId: claim.marketplaceOrderId,
            status: 'updated',
            recordId: updated.id,
            linkedOrderId: updated.orderId,
            reasonCode: syncedOrders > 0 ? 'UPDATED_CLAIM_AND_ORDER_BLOCKED' : 'UPDATED_CLAIM',
            message:
              syncedOrders > 0
                ? `기존 클레임을 보완하고 연결된 미출고 주문 ${syncedOrders}건을 취소 차단 상태로 동기화했습니다.`
                : '기존 클레임에 누락된 사유·메모·첨부사진 또는 진행 상태를 비파괴 반영했습니다.',
          }
        }
      }

      if (existing.userId === userId && claim.claimType === 'cancel') {
        const syncedOrders = await syncCancelClaimToUnshippedOrders(
          tx,
          userId,
          claim,
          effectiveStatus,
          linkedOrderId,
          now,
        )
        if (syncedOrders > 0) {
          return {
            index: claim.index,
            entityType: 'claim',
            marketplaceId: claim.marketplaceId,
            externalId: claim.marketplaceClaimId,
            marketplaceOrderId: claim.marketplaceOrderId,
            status: 'updated',
            recordId: existing.id,
            linkedOrderId,
            reasonCode: 'SYNCED_ORDER_CANCEL_BLOCK',
            message: `기존 취소 클레임과 연결된 미출고 주문 ${syncedOrders}건을 취소 차단 상태로 동기화했습니다.`,
          }
        }
      }

      return {
        index: claim.index,
        entityType: 'claim',
        marketplaceId: claim.marketplaceId,
        externalId: claim.marketplaceClaimId,
        marketplaceOrderId: claim.marketplaceOrderId,
        status: 'skipped_duplicate',
        recordId: existing.id,
        linkedOrderId: existing.orderId,
        reasonCode: 'DUPLICATE_CLAIM',
        message: '이미 등록된 클레임입니다.',
      }
    }

    let linkedOrderId: string | null = null
    if (claim.marketplaceOrderId) {
      const [match] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(
          and(
            eq(orders.userId, userId),
            eq(orders.marketplaceId, claim.marketplaceId),
            eq(orders.marketplaceOrderId, claim.marketplaceOrderId),
            eq(orders.isCopy, false),
          ),
        )
        .limit(1)
      linkedOrderId = match?.id ?? null
    }
    if (!linkedOrderId && typeof claim.rawData.productOrderId === 'string' && claim.rawData.productOrderId.trim()) {
      const [itemMatch] = await tx
        .select({ orderId: orders.id })
        .from(orderItems)
        .innerJoin(orders, eq(orderItems.orderId, orders.id))
        .where(
          and(
            eq(orders.userId, userId),
            eq(orders.marketplaceId, claim.marketplaceId),
            eq(orderItems.marketplaceItemId, claim.rawData.productOrderId.trim()),
          ),
        )
        .limit(1)
      linkedOrderId = itemMatch?.orderId ?? null
    }

    const [inserted] = await tx
      .insert(claims)
      .values({
        orderId: linkedOrderId,
        userId,
        marketplaceId: claim.marketplaceId,
        marketplaceClaimId: claim.marketplaceClaimId,
        claimType: claim.claimType,
        claimStatus: claim.claimStatus,
        reason: claim.reason,
        rawData: claim.rawData,
        requestedAt: claim.requestedAt,
      })
      .onConflictDoNothing({
        target: [claims.marketplaceId, claims.marketplaceClaimId],
      })
      .returning({ id: claims.id })

    if (!inserted) {
      return {
        index: claim.index,
        entityType: 'claim',
        marketplaceId: claim.marketplaceId,
        externalId: claim.marketplaceClaimId,
        marketplaceOrderId: claim.marketplaceOrderId,
        status: 'skipped_duplicate',
        recordId: null,
        linkedOrderId,
        reasonCode: 'DUPLICATE_CLAIM',
        message: '이미 등록된 클레임입니다.',
      }
    }

    const syncedOrders = await syncCancelClaimToUnshippedOrders(
      tx,
      userId,
      claim,
      claim.claimStatus,
      linkedOrderId,
      new Date(),
    )

    return {
      index: claim.index,
      entityType: 'claim',
      marketplaceId: claim.marketplaceId,
      externalId: claim.marketplaceClaimId,
      marketplaceOrderId: claim.marketplaceOrderId,
      status: 'inserted',
      recordId: inserted.id,
      linkedOrderId,
      reasonCode: syncedOrders > 0 ? 'INSERTED_AND_ORDER_BLOCKED' : 'INSERTED',
      message:
        syncedOrders > 0
          ? `신규 취소 클레임을 등록하고 미출고 주문 ${syncedOrders}건을 출고 차단 상태로 전환했습니다.`
          : '신규 클레임을 등록했습니다.',
    }
  })
}

function hasIncomingInquiryCompletion(inquiry: NormalizedBotInquiry): boolean {
  return (
    Boolean(inquiry.externalCompleted)
    || inquiry.answeredAt !== null
    || Boolean(inquiry.answer && inquiry.answer.trim().length > 0)
  )
}

function readExistingAnswerText(rawData: Record<string, unknown> | null | undefined): string | null {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return null
  const val = rawData.answer
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null
}

function isActiveProcessingJob(
  job: { state: string; claimId: string | null; leaseExpiresAt: Date | null } | null | undefined,
  now: Date,
): boolean {
  if (!job || job.state !== 'processing') return false
  if (!job.claimId) return false
  if (!job.leaseExpiresAt) return true
  return job.leaseExpiresAt.getTime() > now.getTime()
}

function readExistingFollowUpMessages(
  rawData: Record<string, unknown> | null | undefined,
): Array<{ text: string; receivedAt: string; mediaUrls?: string[] }> {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return []
  const raw = rawData.followUpMessages
  if (!Array.isArray(raw)) return []
  return raw.filter(
    (entry): entry is { text: string; receivedAt: string; mediaUrls?: string[] } =>
      Boolean(entry) && typeof entry === 'object' && typeof (entry as { text?: unknown }).text === 'string',
  )
}

function buildInquiryNonDestructivePatch(
  existing: {
    orderId: string | null
    question: string
    rawData: Record<string, unknown> | null
  },
  inquiry: NormalizedBotInquiry,
  linkedOrderId: string | null,
): {
  hasContentEnrichment: boolean
  nextQuestion: string | null
  mergedImages: string[] | null
  mergedAttachments: InquiryMediaAttachment[] | null
  addedAttachments: InquiryMediaAttachment[]
  followUpMessageText: string | null
  nextSourceUrl: string | null
  nextOrderId: string | null
} {
  const nextQuestion = shouldUpgradeInquiryQuestion(existing.question, inquiry.question)
    ? inquiry.question.trim()
    : null
  const existingAttachments = extractInquiryAttachmentsFromRawData(existing.rawData)
  const mergedAttachmentResult = mergeInquiryAttachmentsNonDestructively(
    existingAttachments,
    inquiry.attachments,
  )
  const mergedAttachments = mergedAttachmentResult?.merged ?? null
  const addedAttachments = mergedAttachmentResult?.added ?? []
  const mergedImages = mergedAttachments ? mergedAttachments.map((a) => a.url) : null

  const existingQuestionTrimmed = existing.question.trim()
  const incomingQuestionTrimmed = inquiry.question.trim()
  let followUpMessageText: string | null = null
  if (inquiry.followUpMessage && inquiry.followUpMessage.trim()) {
    followUpMessageText = inquiry.followUpMessage.trim()
  } else if (
    addedAttachments.length > 0
    && incomingQuestionTrimmed.length > 0
    && incomingQuestionTrimmed !== existingQuestionTrimmed
    && !nextQuestion
    && !existingQuestionTrimmed.includes(incomingQuestionTrimmed)
  ) {
    followUpMessageText = incomingQuestionTrimmed
  }

  const existingSourceUrl = extractSafeSourceUrl(existing.rawData)
  const nextSourceUrl =
    inquiry.sourceUrl && inquiry.sourceUrl !== existingSourceUrl
      ? inquiry.sourceUrl
      : null
  const nextOrderId = !existing.orderId && linkedOrderId ? linkedOrderId : null

  return {
    hasContentEnrichment: Boolean(
      nextQuestion || mergedAttachments || nextSourceUrl || followUpMessageText,
    ),
    nextQuestion,
    mergedImages,
    mergedAttachments,
    addedAttachments,
    followUpMessageText,
    nextSourceUrl,
    nextOrderId,
  }
}

async function inspectInquiryCandidate(
  userId: string,
  inquiry: NormalizedBotInquiry,
): Promise<BotIngestItemReport> {
  const [existing] = await db
    .select({
      id: inquiries.id,
      orderId: inquiries.orderId,
      marketplaceOrderId: inquiries.marketplaceOrderId,
      question: inquiries.question,
      answeredAt: inquiries.answeredAt,
      rawData: inquiries.rawData,
    })
    .from(inquiries)
    .where(
      and(
        eq(inquiries.userId, userId),
        eq(inquiries.marketplaceId, inquiry.marketplaceId),
        eq(inquiries.marketplaceInquiryId, inquiry.marketplaceInquiryId),
      ),
    )
    .limit(1)

  if (existing) {
    if (
      existing.marketplaceOrderId
      && inquiry.marketplaceOrderId
      && existing.marketplaceOrderId !== inquiry.marketplaceOrderId
    ) {
      return {
        index: inquiry.index,
        entityType: 'inquiry',
        marketplaceId: inquiry.marketplaceId,
        externalId: inquiry.marketplaceInquiryId,
        marketplaceOrderId: inquiry.marketplaceOrderId,
        status: 'conflict',
        recordId: existing.id,
        linkedOrderId: existing.orderId,
        reasonCode: 'INQUIRY_ORDER_CONFLICT',
        message: '기존 문의와 동일한 원본 ID이지만 주문번호가 달라 보류했습니다.',
      }
    }

    const linkedOrderId = existing.orderId
      ? existing.orderId
      : await resolveLinkedOrderId(userId, inquiry.marketplaceId, inquiry.marketplaceOrderId)
    const enrichmentPatch = buildInquiryNonDestructivePatch(existing, inquiry, linkedOrderId)

    // Non-destructive completion update preview: unanswered -> answered only (never downgrade answered).
    if (existing.answeredAt === null && hasIncomingInquiryCompletion(inquiry)) {
      const now = new Date()
      const existingJobRows = await db
        .select({
          state: inquiryReplyJobs.state,
          claimId: inquiryReplyJobs.claimId,
          leaseExpiresAt: inquiryReplyJobs.leaseExpiresAt,
        })
        .from(inquiryReplyJobs)
        .where(
          and(
            eq(inquiryReplyJobs.inquiryId, existing.id),
            eq(inquiryReplyJobs.workspaceId, userId),
          ),
        )
        .limit(1)
        .catch((error: unknown) => {
          if (isUndefinedInquiryReplyTableError(error)) return []
          throw error
        })

      if (isActiveProcessingJob(existingJobRows[0], now)) {
        return {
          index: inquiry.index,
          entityType: 'inquiry',
          marketplaceId: inquiry.marketplaceId,
          externalId: inquiry.marketplaceInquiryId,
          marketplaceOrderId: inquiry.marketplaceOrderId,
          status: 'conflict',
          recordId: existing.id,
          linkedOrderId: existing.orderId,
          reasonCode: 'ACTIVE_BOT_PROCESSING',
          message: '현재 담당봇이 쇼핑몰 답변을 등록 처리 중이어서 완료 동기화를 보류했습니다.',
        }
      }

      return {
        index: inquiry.index,
        entityType: 'inquiry',
        marketplaceId: inquiry.marketplaceId,
        externalId: inquiry.marketplaceInquiryId,
        marketplaceOrderId: inquiry.marketplaceOrderId,
        status: 'would_update',
        recordId: existing.id,
        linkedOrderId: enrichmentPatch.nextOrderId ?? existing.orderId,
        reasonCode: 'WOULD_MARK_ANSWERED',
        message: enrichmentPatch.hasContentEnrichment
          ? '기존 미답변 문의에 답변 완료(answeredAt/answer)와 상세 원문·첨부 사진을 비파괴 반영할 예정입니다.'
          : '기존 미답변 문의에 답변 완료(answeredAt/answer)를 비파괴 반영할 예정입니다.',
      }
    }

    if (enrichmentPatch.hasContentEnrichment) {
      const hasNewMedia = enrichmentPatch.addedAttachments.length > 0
      return {
        index: inquiry.index,
        entityType: 'inquiry',
        marketplaceId: inquiry.marketplaceId,
        externalId: inquiry.marketplaceInquiryId,
        marketplaceOrderId: inquiry.marketplaceOrderId,
        status: 'would_update',
        recordId: existing.id,
        linkedOrderId: enrichmentPatch.nextOrderId ?? existing.orderId,
        ...(hasNewMedia
          ? {
              newMediaAttached: true,
              newMediaCount: enrichmentPatch.addedAttachments.length,
              newMediaUrls: enrichmentPatch.addedAttachments.map((a) => a.url),
            }
          : {}),
        reasonCode: 'WOULD_ENRICH_INQUIRY',
        message:
          enrichmentPatch.nextQuestion && hasNewMedia
            ? '기존 문의의 상세 원문과 첨부 사진·영상을 비파괴 보완할 예정입니다.'
            : hasNewMedia
              ? `기존 문의에 사후 첨부 사진·영상 ${enrichmentPatch.addedAttachments.length}건을 비파괴 병합할 예정입니다.`
              : enrichmentPatch.nextQuestion
                ? '기존 문의의 상세 원문을 비파괴 보완할 예정입니다.'
                : '기존 문의의 메타 정보를 비파괴 보완할 예정입니다.',
      }
    }

    return {
      index: inquiry.index,
      entityType: 'inquiry',
      marketplaceId: inquiry.marketplaceId,
      externalId: inquiry.marketplaceInquiryId,
      marketplaceOrderId: inquiry.marketplaceOrderId,
      status: 'skipped_duplicate',
      recordId: existing.id,
      linkedOrderId: existing.orderId,
      reasonCode: 'DUPLICATE_INQUIRY',
      message:
        existing.answeredAt !== null
          ? '이미 답변 완료로 등록된 문의입니다. 기존 답변 시각과 내용은 유지합니다.'
          : '이미 등록된 문의입니다.',
    }
  }

  if (inquiry.missingForInsert || !inquiry.question || !inquiry.requestedAt) {
    return {
      index: inquiry.index,
      entityType: 'inquiry',
      marketplaceId: inquiry.marketplaceId,
      externalId: inquiry.marketplaceInquiryId,
      marketplaceOrderId: inquiry.marketplaceOrderId,
      status: 'error',
      recordId: null,
      linkedOrderId: null,
      reasonCode: inquiry.missingForInsert?.reasonCode ?? 'MISSING_QUESTION',
      message: inquiry.missingForInsert?.message ?? '신규 문의 등록에 필요한 필수 필드가 누락되었습니다.',
    }
  }

  const linkedOrderId = await resolveLinkedOrderId(userId, inquiry.marketplaceId, inquiry.marketplaceOrderId)
  const initialMediaCount = inquiry.attachments.length
  return {
    index: inquiry.index,
    entityType: 'inquiry',
    marketplaceId: inquiry.marketplaceId,
    externalId: inquiry.marketplaceInquiryId,
    marketplaceOrderId: inquiry.marketplaceOrderId,
    status: 'would_insert',
    recordId: null,
    linkedOrderId,
    ...(initialMediaCount > 0
      ? {
          newMediaAttached: true,
          newMediaCount: initialMediaCount,
          newMediaUrls: inquiry.attachments.map((a) => a.url),
        }
      : {}),
    reasonCode: 'READY',
    message: '신규 문의 등록 대상입니다.',
  }
}

function collectDistinctMediaTypes(attachments: readonly InquiryMediaAttachment[]): InquiryMediaType[] {
  const seen = new Set<InquiryMediaType>()
  const out: InquiryMediaType[] = []
  for (const att of attachments) {
    if (!seen.has(att.type)) {
      seen.add(att.type)
      out.push(att.type)
    }
  }
  return out
}

async function insertInquiryAtomically(
  userId: string,
  inquiry: NormalizedBotInquiry,
  botId: string | null,
): Promise<BotIngestItemReport> {
  const lockKey = ['inquiries', userId, inquiry.marketplaceId, inquiry.marketplaceInquiryId].join(':')
  let mediaWebhookPayload: OrcaInquiryMediaReceivedPayload | null = null

  const report = await db.transaction(async (tx): Promise<BotIngestItemReport> => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey})::bigint)`)

    const [existing] = await tx
      .select({
        id: inquiries.id,
        orderId: inquiries.orderId,
        marketplaceOrderId: inquiries.marketplaceOrderId,
        question: inquiries.question,
        answeredAt: inquiries.answeredAt,
        rawData: inquiries.rawData,
      })
      .from(inquiries)
      .where(
        and(
          eq(inquiries.userId, userId),
          eq(inquiries.marketplaceId, inquiry.marketplaceId),
          eq(inquiries.marketplaceInquiryId, inquiry.marketplaceInquiryId),
        ),
      )
      .limit(1)

    if (existing) {
      if (
        existing.marketplaceOrderId
        && inquiry.marketplaceOrderId
        && existing.marketplaceOrderId !== inquiry.marketplaceOrderId
      ) {
        return {
          index: inquiry.index,
          entityType: 'inquiry',
          marketplaceId: inquiry.marketplaceId,
          externalId: inquiry.marketplaceInquiryId,
          marketplaceOrderId: inquiry.marketplaceOrderId,
          status: 'conflict',
          recordId: existing.id,
          linkedOrderId: existing.orderId,
          reasonCode: 'INQUIRY_ORDER_CONFLICT',
          message: '기존 문의와 동일한 원본 ID이지만 주문번호가 달라 보류했습니다.',
        }
      }

      let linkedOrderId = existing.orderId
      if (!linkedOrderId && inquiry.marketplaceOrderId) {
        const [match] = await tx
          .select({ id: orders.id })
          .from(orders)
          .where(
            and(
              eq(orders.userId, userId),
              eq(orders.marketplaceId, inquiry.marketplaceId),
              eq(orders.marketplaceOrderId, inquiry.marketplaceOrderId),
              eq(orders.isCopy, false),
            ),
          )
          .limit(1)
        linkedOrderId = match?.id ?? null
      }

      const enrichmentPatch = buildInquiryNonDestructivePatch(existing, inquiry, linkedOrderId)

      // Non-destructive completion update: unanswered (answered_at IS NULL) -> answered only.
      // Never downgrades or overwrites an already-answered inquiry.
      if (existing.answeredAt === null && hasIncomingInquiryCompletion(inquiry)) {
        const now = new Date()
        const effectiveAnsweredAt = inquiry.answeredAt ?? now
        const trimmedAnswer = inquiry.answer?.trim() || null

        let existingJob:
          | {
              id: string
              state: string
              draftVersion: number
              claimId: string | null
              leaseExpiresAt: Date | null
              workerId: string | null
              approvedRevision: string | null
              approvedText: string | null
            }
          | undefined
        let hasReplyJobsTable = true
        await tx.execute(sql`SAVEPOINT sp_inquiry_reply_jobs`)
        try {
          const jobRows = await tx
            .select({
              id: inquiryReplyJobs.id,
              state: inquiryReplyJobs.state,
              draftVersion: inquiryReplyJobs.draftVersion,
              claimId: inquiryReplyJobs.claimId,
              leaseExpiresAt: inquiryReplyJobs.leaseExpiresAt,
              workerId: inquiryReplyJobs.workerId,
              approvedRevision: inquiryReplyJobs.approvedRevision,
              approvedText: inquiryReplyJobs.approvedText,
            })
            .from(inquiryReplyJobs)
            .where(
              and(
                eq(inquiryReplyJobs.inquiryId, existing.id),
                eq(inquiryReplyJobs.workspaceId, userId),
              ),
            )
            .for('update')
            .limit(1)
          existingJob = jobRows[0]
          await tx.execute(sql`RELEASE SAVEPOINT sp_inquiry_reply_jobs`)
        } catch (error) {
          await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_inquiry_reply_jobs`)
          await tx.execute(sql`RELEASE SAVEPOINT sp_inquiry_reply_jobs`)
          if (isUndefinedInquiryReplyTableError(error)) {
            hasReplyJobsTable = false
          } else {
            throw error
          }
        }

        if (isActiveProcessingJob(existingJob, now)) {
          return {
            index: inquiry.index,
            entityType: 'inquiry',
            marketplaceId: inquiry.marketplaceId,
            externalId: inquiry.marketplaceInquiryId,
            marketplaceOrderId: inquiry.marketplaceOrderId,
            status: 'conflict',
            recordId: existing.id,
            linkedOrderId: existing.orderId,
            reasonCode: 'ACTIVE_BOT_PROCESSING',
            message: '현재 담당봇이 쇼핑몰 답변을 등록 처리 중이어서 완료 동기화를 보류했습니다.',
          }
        }

        const existingAnswer = readExistingAnswerText(existing.rawData)
        const incomingStatus =
          typeof inquiry.rawData.originalStatus === 'string' && inquiry.rawData.originalStatus.trim()
            ? inquiry.rawData.originalStatus.trim()
            : null
        const rawPatch: Record<string, unknown> = {
          answeredAt: effectiveAnsweredAt.toISOString(),
          originalStatus: 'completed',
          externalSyncedAt: now.toISOString(),
          ...(botId ? { externalSyncedBy: botId } : {}),
          ...(incomingStatus ? { externalStatus: incomingStatus } : {}),
          ...(!existingAnswer && trimmedAnswer ? { answer: trimmedAnswer } : {}),
          ...(enrichmentPatch.nextQuestion ? { originalText: enrichmentPatch.nextQuestion } : {}),
          ...(enrichmentPatch.mergedImages ? { images: enrichmentPatch.mergedImages } : {}),
          ...(enrichmentPatch.mergedAttachments
            ? {
                attachments: enrichmentPatch.mergedAttachments,
                mediaEvidenceReceived: true,
                lastMediaReceivedAt: now.toISOString(),
              }
            : {}),
          ...(enrichmentPatch.nextSourceUrl ? { sourceUrl: enrichmentPatch.nextSourceUrl } : {}),
          ...(enrichmentPatch.hasContentEnrichment
            ? {
                contentEnrichedAt: now.toISOString(),
                ...(botId ? { contentEnrichedBy: botId } : {}),
              }
            : {}),
        }

        const updatedRows = await tx
          .update(inquiries)
          .set({
            orderId: linkedOrderId
              ? sql`COALESCE(${inquiries.orderId}, ${linkedOrderId}::uuid)`
              : sql`${inquiries.orderId}`,
            ...(enrichmentPatch.nextQuestion ? { question: enrichmentPatch.nextQuestion } : {}),
            answeredAt: sql`COALESCE(${inquiries.answeredAt}, ${effectiveAnsweredAt.toISOString()}::timestamptz)`,
            rawData: sql`COALESCE(${inquiries.rawData}, '{}'::jsonb) || ${JSON.stringify(rawPatch)}::jsonb`,
            updatedAt: now,
          })
          .where(
            and(
              eq(inquiries.id, existing.id),
              eq(inquiries.userId, userId),
              isNull(inquiries.answeredAt),
            ),
          )
          .returning({ id: inquiries.id, orderId: inquiries.orderId })

        if (updatedRows.length === 0) {
          return {
            index: inquiry.index,
            entityType: 'inquiry',
            marketplaceId: inquiry.marketplaceId,
            externalId: inquiry.marketplaceInquiryId,
            marketplaceOrderId: inquiry.marketplaceOrderId,
            status: 'skipped_duplicate',
            recordId: existing.id,
            linkedOrderId: existing.orderId,
            reasonCode: 'DUPLICATE_INQUIRY',
            message: '이미 답변 완료로 등록된 문의입니다. 기존 답변 시각과 내용은 유지합니다.',
          }
        }

        if (hasReplyJobsTable) {
          if (!existingJob) {
            const insertedJobs = await tx
              .insert(inquiryReplyJobs)
              .values({
                inquiryId: existing.id,
                workspaceId: userId,
                marketplaceId: inquiry.marketplaceId,
                state: 'completed',
                draftText: trimmedAnswer ?? '',
                draftVersion: 1,
                authorType: 'external',
                completionSource: 'external',
                workerId: botId ?? null,
                externalAnsweredAt: effectiveAnsweredAt,
                completedAt: now,
                updatedAt: now,
              })
              .onConflictDoNothing({ target: [inquiryReplyJobs.inquiryId] })
              .returning({ id: inquiryReplyJobs.id })

            if (insertedJobs.length > 0) {
              await tx.insert(inquiryReplyEvents).values({
                jobId: insertedJobs[0].id,
                inquiryId: existing.id,
                workspaceId: userId,
                eventType: 'external_completed',
                fromState: 'pending',
                toState: 'completed',
                actorType: 'bot',
                actorId: null,
                draftVersion: 1,
                note: '봇 재수집에서 외부 답변·종결이 확인되어 완료 상태로 동기화됨',
                metadata: {
                  source: 'bot_ingest_resync',
                  ...(botId ? { botId } : {}),
                  ...(incomingStatus ? { incomingStatus } : {}),
                  externalAnsweredAt: effectiveAnsweredAt.toISOString(),
                  hasAnswerText: Boolean(trimmedAnswer),
                },
                createdAt: now,
              })
            }
          } else if (existingJob.state !== 'completed') {
            const nextVersion = existingJob.draftVersion + 1
            const syncedJobs = await tx
              .update(inquiryReplyJobs)
              .set({
                state: 'completed',
                completionSource: 'external',
                externalAnsweredAt: sql`COALESCE(${inquiryReplyJobs.externalAnsweredAt}, ${effectiveAnsweredAt.toISOString()}::timestamptz)`,
                completedAt: sql`COALESCE(${inquiryReplyJobs.completedAt}, ${now.toISOString()}::timestamptz)`,
                claimId: null,
                leaseExpiresAt: null,
                workerId: botId ?? existingJob.workerId,
                lastErrorCode: null,
                lastErrorSummary: null,
                draftVersion: nextVersion,
                updatedAt: now,
              })
              .where(
                and(
                  eq(inquiryReplyJobs.id, existingJob.id),
                  eq(inquiryReplyJobs.draftVersion, existingJob.draftVersion),
                  notInArray(inquiryReplyJobs.state, ['completed']),
                ),
              )
              .returning({ id: inquiryReplyJobs.id })

            if (syncedJobs.length > 0) {
              await tx.insert(inquiryReplyEvents).values({
                jobId: existingJob.id,
                inquiryId: existing.id,
                workspaceId: userId,
                eventType: 'external_completed',
                fromState: existingJob.state,
                toState: 'completed',
                actorType: 'bot',
                actorId: null,
                draftVersion: nextVersion,
                snapshotRevision: existingJob.approvedRevision,
                approvedBodySnapshot: existingJob.approvedText,
                note: '봇 재수집에서 외부 답변·종결이 확인되어 완료 상태로 동기화됨',
                metadata: {
                  source: 'bot_ingest_resync',
                  ...(botId ? { botId } : {}),
                  ...(incomingStatus ? { incomingStatus } : {}),
                  externalAnsweredAt: effectiveAnsweredAt.toISOString(),
                  hasAnswerText: Boolean(trimmedAnswer),
                },
                createdAt: now,
              })
            }
          }
        }

        const addedCountOnComplete = enrichmentPatch.addedAttachments.length
        if (addedCountOnComplete > 0) {
          const combinedText = [existing.question, inquiry.question, inquiry.followUpMessage ?? ''].join(' ')
          mediaWebhookPayload = {
            event: 'inquiry.media_received',
            inquiryId: existing.id,
            marketplaceId: inquiry.marketplaceId,
            externalId: inquiry.marketplaceInquiryId,
            isFollowUpAttachment: true,
            isDefectOrDamageCandidate: isDefectOrDamageInquiryText(combinedText),
            newMediaCount: addedCountOnComplete,
            mediaTypes: collectDistinctMediaTypes(enrichmentPatch.addedAttachments),
            detailUrl: buildInquiryDetailUrl(existing.id),
            receivedAt: now.toISOString(),
          }
        }

        return {
          index: inquiry.index,
          entityType: 'inquiry',
          marketplaceId: inquiry.marketplaceId,
          externalId: inquiry.marketplaceInquiryId,
          marketplaceOrderId: inquiry.marketplaceOrderId,
          status: 'updated',
          recordId: existing.id,
          linkedOrderId: updatedRows[0].orderId,
          ...(addedCountOnComplete > 0
            ? {
                newMediaAttached: true,
                newMediaCount: addedCountOnComplete,
                newMediaUrls: enrichmentPatch.addedAttachments.map((a) => a.url),
              }
            : {}),
          reasonCode: 'UPDATED_ANSWERED',
          message: enrichmentPatch.hasContentEnrichment
            ? '기존 미답변 문의에 답변 완료(answeredAt/answer)와 상세 원문·첨부 미디어를 비파괴 반영했습니다.'
            : '기존 미답변 문의에 답변 완료(answeredAt/answer)를 비파괴 반영했습니다.',
        }
      }

      // Non-destructive content & attachment enrichment:
      // Upgrades short/truncated summary -> full detailed question and appends missing media URLs (photos + videos).
      // When follow-up media arrives on a completed or held inquiry, re-exposes it to active review while preserving existing drafts/history.
      if (enrichmentPatch.hasContentEnrichment) {
        const now = new Date()
        const nowIso = now.toISOString()
        const hasNewMedia = enrichmentPatch.addedAttachments.length > 0
        const existingFollowUps = readExistingFollowUpMessages(existing.rawData)
        const nextFollowUps =
          enrichmentPatch.followUpMessageText
            ? [
                ...existingFollowUps,
                {
                  text: enrichmentPatch.followUpMessageText,
                  receivedAt: nowIso,
                  ...(hasNewMedia
                    ? { mediaUrls: enrichmentPatch.addedAttachments.map((a) => a.url) }
                    : {}),
                },
              ]
            : null

        const wasCompleted =
          existing.answeredAt !== null || isRawInquiryDataCompleted(existing.rawData)
        const shouldReopenForFollowUpMedia = hasNewMedia && wasCompleted
        const existingAnswerText = readExistingAnswerText(existing.rawData)

        const rawPatch: Record<string, unknown> = {
          ...(enrichmentPatch.nextQuestion ? { originalText: enrichmentPatch.nextQuestion } : {}),
          ...(enrichmentPatch.mergedImages ? { images: enrichmentPatch.mergedImages } : {}),
          ...(enrichmentPatch.mergedAttachments
            ? {
                attachments: enrichmentPatch.mergedAttachments.map((att) =>
                  enrichmentPatch.addedAttachments.some((a) => a.url === att.url) && !att.receivedAt
                    ? { ...att, receivedAt: nowIso }
                    : att,
                ),
                mediaEvidenceReceived: true,
                lastMediaReceivedAt: nowIso,
              }
            : {}),
          ...(nextFollowUps ? { followUpMessages: nextFollowUps } : {}),
          ...(enrichmentPatch.nextSourceUrl ? { sourceUrl: enrichmentPatch.nextSourceUrl } : {}),
          ...(shouldReopenForFollowUpMedia
            ? {
                originalStatus: 'requested',
                mediaEvidenceReopenedAt: nowIso,
                ...(existingAnswerText ? { previousAnswer: existingAnswerText } : {}),
              }
            : {}),
          contentEnrichedAt: nowIso,
          ...(botId ? { contentEnrichedBy: botId } : {}),
        }

        const rawDataUpdateExpr = shouldReopenForFollowUpMedia
          ? sql`(COALESCE(${inquiries.rawData}, '{}'::jsonb) - 'answer' - 'reply' - 'isAnswered' - 'is_answered' - 'answered' - 'closed' - 'completed' - 'answerStatus' - 'answer_status' - 'replyStatus' - 'reply_status' - 'status' - 'state') || ${JSON.stringify(rawPatch)}::jsonb`
          : sql`COALESCE(${inquiries.rawData}, '{}'::jsonb) || ${JSON.stringify(rawPatch)}::jsonb`

        const [updatedRow] = await tx
          .update(inquiries)
          .set({
            ...(enrichmentPatch.nextOrderId
              ? { orderId: sql`COALESCE(${inquiries.orderId}, ${enrichmentPatch.nextOrderId}::uuid)` }
              : {}),
            ...(enrichmentPatch.nextQuestion ? { question: enrichmentPatch.nextQuestion } : {}),
            ...(shouldReopenForFollowUpMedia ? { answeredAt: null } : {}),
            rawData: rawDataUpdateExpr,
            updatedAt: now,
          })
          .where(and(eq(inquiries.id, existing.id), eq(inquiries.userId, userId)))
          .returning({ id: inquiries.id, orderId: inquiries.orderId })

        if (updatedRow) {
          // If new media arrived, also ensure inquiry_reply_jobs exposes it for staff review (reopening completed/held while preserving drafts).
          if (hasNewMedia) {
            await tx.execute(sql`SAVEPOINT sp_media_followup_job`)
            try {
              const [existingJob] = await tx
                .select({
                  id: inquiryReplyJobs.id,
                  state: inquiryReplyJobs.state,
                  draftText: inquiryReplyJobs.draftText,
                  draftVersion: inquiryReplyJobs.draftVersion,
                  claimId: inquiryReplyJobs.claimId,
                  leaseExpiresAt: inquiryReplyJobs.leaseExpiresAt,
                  needsHumanReview: inquiryReplyJobs.needsHumanReview,
                  reviewReason: inquiryReplyJobs.reviewReason,
                })
                .from(inquiryReplyJobs)
                .where(
                  and(
                    eq(inquiryReplyJobs.inquiryId, existing.id),
                    eq(inquiryReplyJobs.workspaceId, userId),
                  ),
                )
                .for('update')
                .limit(1)

              if (existingJob && !isActiveProcessingJob(existingJob, now)) {
                const mediaReviewNote = `고객 사진·영상 증빙 ${enrichmentPatch.addedAttachments.length}건이 사후 도착했습니다. 첨부 미디어를 확인해 주세요.`
                if (existingJob.state === 'completed' || existingJob.state === 'held') {
                  const reopenedState = existingJob.draftText.trim().length > 0 ? 'drafted' : 'pending'
                  const nextVersion = existingJob.draftVersion + 1
                  await tx
                    .update(inquiryReplyJobs)
                    .set({
                      state: reopenedState,
                      needsHumanReview: true,
                      reviewReason: mediaReviewNote,
                      draftVersion: nextVersion,
                      updatedAt: now,
                    })
                    .where(eq(inquiryReplyJobs.id, existingJob.id))

                  await tx.insert(inquiryReplyEvents).values({
                    jobId: existingJob.id,
                    inquiryId: existing.id,
                    workspaceId: userId,
                    eventType: 'media_followup_reopened',
                    fromState: existingJob.state,
                    toState: reopenedState,
                    actorType: 'bot',
                    actorId: null,
                    draftVersion: nextVersion,
                    note: mediaReviewNote,
                    metadata: {
                      newMediaCount: enrichmentPatch.addedAttachments.length,
                      mediaTypes: collectDistinctMediaTypes(enrichmentPatch.addedAttachments),
                      ...(botId ? { botId } : {}),
                    },
                    createdAt: now,
                  })
                } else if (!existingJob.needsHumanReview) {
                  await tx
                    .update(inquiryReplyJobs)
                    .set({
                      needsHumanReview: true,
                      reviewReason: existingJob.reviewReason || mediaReviewNote,
                      updatedAt: now,
                    })
                    .where(eq(inquiryReplyJobs.id, existingJob.id))
                }
              }
              await tx.execute(sql`RELEASE SAVEPOINT sp_media_followup_job`)
            } catch (error) {
              await tx.execute(sql`ROLLBACK TO SAVEPOINT sp_media_followup_job`)
              await tx.execute(sql`RELEASE SAVEPOINT sp_media_followup_job`)
              if (!isUndefinedInquiryReplyTableError(error)) {
                throw error
              }
            }

            const combinedText = [
              existing.question,
              inquiry.question,
              enrichmentPatch.followUpMessageText ?? '',
            ].join(' ')
            mediaWebhookPayload = {
              event: 'inquiry.media_received',
              inquiryId: existing.id,
              marketplaceId: inquiry.marketplaceId,
              externalId: inquiry.marketplaceInquiryId,
              isFollowUpAttachment: true,
              isDefectOrDamageCandidate: isDefectOrDamageInquiryText(combinedText),
              newMediaCount: enrichmentPatch.addedAttachments.length,
              mediaTypes: collectDistinctMediaTypes(enrichmentPatch.addedAttachments),
              detailUrl: buildInquiryDetailUrl(existing.id),
              receivedAt: nowIso,
            }
          }

          return {
            index: inquiry.index,
            entityType: 'inquiry',
            marketplaceId: inquiry.marketplaceId,
            externalId: inquiry.marketplaceInquiryId,
            marketplaceOrderId: inquiry.marketplaceOrderId,
            status: 'updated',
            recordId: updatedRow.id,
            linkedOrderId: updatedRow.orderId,
            ...(hasNewMedia
              ? {
                  newMediaAttached: true,
                  newMediaCount: enrichmentPatch.addedAttachments.length,
                  newMediaUrls: enrichmentPatch.addedAttachments.map((a) => a.url),
                }
              : {}),
            reasonCode: 'UPDATED_INQUIRY_ENRICHED',
            message:
              enrichmentPatch.nextQuestion && hasNewMedia
                ? '기존 문의의 상세 원문과 첨부 사진·영상을 비파괴 보완했습니다.'
                : hasNewMedia
                  ? `기존 문의에 사후 첨부 사진·영상 ${enrichmentPatch.addedAttachments.length}건을 비파괴 병합했습니다.`
                  : enrichmentPatch.nextQuestion
                    ? '기존 문의의 상세 원문을 비파괴 보완했습니다.'
                    : '기존 문의의 메타 정보를 비파괴 보완했습니다.',
          }
        }
      }

      return {
        index: inquiry.index,
        entityType: 'inquiry',
        marketplaceId: inquiry.marketplaceId,
        externalId: inquiry.marketplaceInquiryId,
        marketplaceOrderId: inquiry.marketplaceOrderId,
        status: 'skipped_duplicate',
        recordId: existing.id,
        linkedOrderId: existing.orderId,
        reasonCode: 'DUPLICATE_INQUIRY',
        message:
          existing.answeredAt !== null
            ? '이미 답변 완료로 등록된 문의입니다. 기존 답변 시각과 내용은 유지합니다.'
            : '이미 등록된 문의입니다.',
      }
    }

    if (inquiry.missingForInsert || !inquiry.question || !inquiry.requestedAt) {
      return {
        index: inquiry.index,
        entityType: 'inquiry',
        marketplaceId: inquiry.marketplaceId,
        externalId: inquiry.marketplaceInquiryId,
        marketplaceOrderId: inquiry.marketplaceOrderId,
        status: 'error',
        recordId: null,
        linkedOrderId: null,
        reasonCode: inquiry.missingForInsert?.reasonCode ?? 'MISSING_QUESTION',
        message: inquiry.missingForInsert?.message ?? '신규 문의 등록에 필요한 필수 필드가 누락되었습니다.',
      }
    }

    let linkedOrderId: string | null = null
    if (inquiry.marketplaceOrderId) {
      const [match] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(
          and(
            eq(orders.userId, userId),
            eq(orders.marketplaceId, inquiry.marketplaceId),
            eq(orders.marketplaceOrderId, inquiry.marketplaceOrderId),
            eq(orders.isCopy, false),
          ),
        )
        .limit(1)
      linkedOrderId = match?.id ?? null
    }

    const [inserted] = await tx
      .insert(inquiries)
      .values({
        userId,
        marketplaceId: inquiry.marketplaceId,
        marketplaceInquiryId: inquiry.marketplaceInquiryId,
        marketplaceOrderId: inquiry.marketplaceOrderId,
        orderId: linkedOrderId,
        inquiryType: inquiry.inquiryType,
        question: inquiry.question,
        answeredAt: inquiry.answeredAt,
        requestedAt: inquiry.requestedAt,
        rawData: inquiry.rawData,
      })
      .onConflictDoNothing({
        target: [inquiries.userId, inquiries.marketplaceId, inquiries.marketplaceInquiryId],
      })
      .returning({ id: inquiries.id })

    if (!inserted) {
      return {
        index: inquiry.index,
        entityType: 'inquiry',
        marketplaceId: inquiry.marketplaceId,
        externalId: inquiry.marketplaceInquiryId,
        marketplaceOrderId: inquiry.marketplaceOrderId,
        status: 'skipped_duplicate',
        recordId: null,
        linkedOrderId,
        reasonCode: 'DUPLICATE_INQUIRY',
        message: '이미 등록된 문의입니다.',
      }
    }

    const hasInitialMedia = inquiry.attachments.length > 0
    if (hasInitialMedia) {
      const nowIso = new Date().toISOString()
      mediaWebhookPayload = {
        event: 'inquiry.media_received',
        inquiryId: inserted.id,
        marketplaceId: inquiry.marketplaceId,
        externalId: inquiry.marketplaceInquiryId,
        isFollowUpAttachment: false,
        isDefectOrDamageCandidate: isDefectOrDamageInquiryText(inquiry.question),
        newMediaCount: inquiry.attachments.length,
        mediaTypes: collectDistinctMediaTypes(inquiry.attachments),
        detailUrl: buildInquiryDetailUrl(inserted.id),
        receivedAt: nowIso,
      }
    }

    return {
      index: inquiry.index,
      entityType: 'inquiry',
      marketplaceId: inquiry.marketplaceId,
      externalId: inquiry.marketplaceInquiryId,
      marketplaceOrderId: inquiry.marketplaceOrderId,
      status: 'inserted',
      recordId: inserted.id,
      linkedOrderId,
      ...(hasInitialMedia
        ? {
            newMediaAttached: true,
            newMediaCount: inquiry.attachments.length,
            newMediaUrls: inquiry.attachments.map((a) => a.url),
          }
        : {}),
      reasonCode: 'INSERTED',
      message: '신규 문의를 등록했습니다.',
    }
  })

  if (mediaWebhookPayload) {
    const dispatched = await notifyOrcaInquiryMediaReceived(mediaWebhookPayload).catch(() => false)
    return {
      ...report,
      mediaWebhookDispatched: dispatched,
    }
  }

  return report
}

export async function runBotIngest(params: {
  userId: string
  dryRun: boolean
  botId: string | null
  entries: RawIngestEntry[]
  allowedMarketplaces?: string[] | null
}): Promise<BotIngestReport> {
  const { userId, dryRun, botId, entries, allowedMarketplaces } = params

  const connRows = await db
    .select({ marketplaceId: marketplaceConnections.marketplaceId })
    .from(marketplaceConnections)
    .where(eq(marketplaceConnections.userId, userId))

  const extraAllowedMarketplaces = new Set(connRows.map((c) => c.marketplaceId))
  const normalized = normalizeBotIngestEntries({
    entries,
    botId,
    extraAllowedMarketplaces,
  })

  const allowedSet = allowedMarketplaces && allowedMarketplaces.length > 0
    ? new Set(allowedMarketplaces.map((m) => m.toLowerCase()))
    : null

  const results: BotIngestItemReport[] = [
    ...normalized.errors.map((err) => ({
      index: err.index,
      entityType: err.entityType,
      marketplaceId: err.marketplaceId,
      externalId: err.externalId,
      marketplaceOrderId: err.marketplaceOrderId,
      status: 'error' as const,
      recordId: null,
      linkedOrderId: null,
      reasonCode: err.reasonCode,
      message: err.message,
    })),
    ...normalized.inBatchDuplicateSkips.map((dup) => ({
      index: dup.index,
      entityType: dup.entityType,
      marketplaceId: dup.marketplaceId,
      externalId: dup.externalId,
      marketplaceOrderId: dup.marketplaceOrderId,
      status: 'skipped_duplicate' as const,
      recordId: null,
      linkedOrderId: null,
      reasonCode: 'IN_BATCH_DUPLICATE',
      message: dup.message,
    })),
    ...normalized.inBatchConflicts.map((conf) => ({
      index: conf.index,
      entityType: conf.entityType,
      marketplaceId: conf.marketplaceId,
      externalId: conf.externalId,
      marketplaceOrderId: conf.marketplaceOrderId,
      status: 'conflict' as const,
      recordId: null,
      linkedOrderId: null,
      reasonCode: conf.reasonCode,
      message: conf.message,
    })),
  ]

  const singleConnectionByMarketplace = new Map<string, string | null>()

  for (const order of normalized.orders) {
    if (allowedSet && !allowedSet.has(order.marketplaceId.toLowerCase())) {
      for (const index of order.indices) {
        results.push({
          index,
          entityType: 'order',
          marketplaceId: order.marketplaceId,
          externalId: order.marketplaceOrderId,
          marketplaceOrderId: order.marketplaceOrderId,
          status: 'error',
          recordId: null,
          linkedOrderId: null,
          reasonCode: 'FORBIDDEN_MARKETPLACE',
          message: `이 봇 토큰에는 ${order.marketplaceId} 등록 권한이 없습니다.`,
        })
      }
      continue
    }

    if (dryRun) {
      const check = await inspectOrderCandidate(userId, order)
      for (const index of order.indices) {
        results.push({
          index,
          entityType: 'order',
          marketplaceId: order.marketplaceId,
          externalId: order.marketplaceOrderId,
          marketplaceOrderId: order.marketplaceOrderId,
          status: check.status === 'ready' ? 'would_insert' : check.status,
          recordId: check.existingOrderId,
          linkedOrderId: check.existingOrderId,
          itemCount: order.items.length,
          reasonCode: check.reasonCode,
          message: check.message,
        })
      }
    } else {
      const connId = await resolveConnectionIdForOrder(userId, order, singleConnectionByMarketplace)
      const orderReports = await insertOrderAtomically(userId, order, connId)
      results.push(...orderReports)
    }
  }

  for (const claim of normalized.claims) {
    if (allowedSet && !allowedSet.has(claim.marketplaceId.toLowerCase())) {
      results.push({
        index: claim.index,
        entityType: 'claim',
        marketplaceId: claim.marketplaceId,
        externalId: claim.marketplaceClaimId,
        marketplaceOrderId: claim.marketplaceOrderId,
        status: 'error',
        recordId: null,
        linkedOrderId: null,
        reasonCode: 'FORBIDDEN_MARKETPLACE',
        message: `이 봇 토큰에는 ${claim.marketplaceId} 등록 권한이 없습니다.`,
      })
      continue
    }

    const report = dryRun
      ? await inspectClaimCandidate(userId, claim)
      : await insertClaimAtomically(userId, claim)
    results.push(report)
  }

  for (const inquiry of normalized.inquiries) {
    if (allowedSet && !allowedSet.has(inquiry.marketplaceId.toLowerCase())) {
      results.push({
        index: inquiry.index,
        entityType: 'inquiry',
        marketplaceId: inquiry.marketplaceId,
        externalId: inquiry.marketplaceInquiryId,
        marketplaceOrderId: inquiry.marketplaceOrderId,
        status: 'error',
        recordId: null,
        linkedOrderId: null,
        reasonCode: 'FORBIDDEN_MARKETPLACE',
        message: `이 봇 토큰에는 ${inquiry.marketplaceId} 등록 권한이 없습니다.`,
      })
      continue
    }

    const report = dryRun
      ? await inspectInquiryCandidate(userId, inquiry)
      : await insertInquiryAtomically(userId, inquiry, botId)
    results.push(report)
  }

  results.sort((a, b) => a.index - b.index)

  const byEntity = {
    order: { inserted: 0, wouldInsert: 0, updated: 0, wouldUpdate: 0, skippedDuplicate: 0, conflict: 0 },
    claim: { inserted: 0, wouldInsert: 0, updated: 0, wouldUpdate: 0, skippedDuplicate: 0, conflict: 0 },
    inquiry: { inserted: 0, wouldInsert: 0, updated: 0, wouldUpdate: 0, skippedDuplicate: 0, conflict: 0 },
  }

  let inserted = 0
  let wouldInsert = 0
  let updated = 0
  let wouldUpdate = 0
  let skippedDuplicate = 0
  let conflict = 0
  let error = 0
  let newMediaAttachedCount = 0

  for (const row of results) {
    if (row.newMediaAttached) newMediaAttachedCount++
    if (row.status === 'inserted') inserted++
    else if (row.status === 'would_insert') wouldInsert++
    else if (row.status === 'updated') updated++
    else if (row.status === 'would_update') wouldUpdate++
    else if (row.status === 'skipped_duplicate') skippedDuplicate++
    else if (row.status === 'conflict') conflict++
    else if (row.status === 'error') error++

    if (row.entityType === 'order' || row.entityType === 'claim' || row.entityType === 'inquiry') {
      const bucket = byEntity[row.entityType]
      if (row.status === 'inserted') bucket.inserted++
      else if (row.status === 'would_insert') bucket.wouldInsert++
      else if (row.status === 'updated') bucket.updated++
      else if (row.status === 'would_update') bucket.wouldUpdate++
      else if (row.status === 'skipped_duplicate') bucket.skippedDuplicate++
      else if (row.status === 'conflict') bucket.conflict++
    }
  }

  return {
    ok: error === 0,
    dryRun,
    botId,
    summary: {
      received: entries.length,
      inserted,
      wouldInsert,
      updated,
      wouldUpdate,
      skippedDuplicate,
      conflict,
      error,
      newMediaAttachedCount,
      byEntity,
    },
    results,
  }
}
