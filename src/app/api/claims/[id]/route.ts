/**
 * PATCH /api/claims/[id] — update a claim's status
 * Body: { claimStatus: 'requested' | 'processing' | 'completed' | 'rejected' }
 */

import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { and, eq, isNotNull, or, sql } from 'drizzle-orm'
import { createClient } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { claims, inventory, orders } from '@/lib/db/schema'
import { completeReturnClaim, getReturnableItemsForClaim } from '@/lib/inventory/actions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  INSPECTION_REQUIRED_CODE,
  INSPECTION_REQUIRED_MESSAGE,
  extractClaimInspectionFromRawData,
  isClaimInspectionDone,
  requiresInspectionForCompletion,
} from '@/lib/cs/claim-inspection'

const VALID_STATUSES = ['requested', 'processing', 'completed', 'rejected', 'withdrawn'] as const
type ClaimStatus = (typeof VALID_STATUSES)[number]
type ReasonHistoryEntry = { reason: string; registeredAt: string }

function getReasonHistory(rawData: Record<string, unknown> | null, requestedAt: Date): ReasonHistoryEntry[] {
  const stored = rawData?.reasonHistory
  if (Array.isArray(stored)) {
    const parsed = stored.flatMap((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
      const row = entry as { reason?: unknown; registeredAt?: unknown }
      if (typeof row.reason !== 'string' || !row.reason.trim() || typeof row.registeredAt !== 'string') return []
      return [{ reason: row.reason.trim(), registeredAt: row.registeredAt }]
    })
    if (parsed.length > 0) return parsed
  }

  const originalReason = rawData?.originalReason
  if (typeof originalReason !== 'string' || !originalReason.trim()) return []
  const registeredAt = typeof rawData?.reasonRegisteredAt === 'string'
    ? rawData.reasonRegisteredAt
    : requestedAt.toISOString()
  return [{ reason: originalReason.trim(), registeredAt }]
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const workspaceUserId = await getWorkspaceUserId(user.id)

  const [items, warehouseRows, [claimRow]] = await Promise.all([
    getReturnableItemsForClaim(workspaceUserId, id),
    db
      .selectDistinct({ warehouseZone: inventory.warehouseZone })
      .from(inventory)
      .where(and(
        eq(inventory.userId, workspaceUserId),
        isNotNull(inventory.warehouseZone),
        sql`TRIM(${inventory.warehouseZone}) <> ''`,
      ))
      .orderBy(inventory.warehouseZone),
    db
      .select({
        id: claims.id,
        orderId: claims.orderId,
        claimType: claims.claimType,
        claimStatus: claims.claimStatus,
        rawData: claims.rawData,
      })
      .from(claims)
      .where(and(eq(claims.id, id), eq(claims.userId, workspaceUserId)))
      .limit(1),
  ])
  const warehouseZones = warehouseRows
    .map((row) => row.warehouseZone)
    .filter((zone): zone is string => Boolean(zone))

  return NextResponse.json({
    items,
    warehouseZones,
    inspection: claimRow ? extractClaimInspectionFromRawData(claimRow.rawData) : null,
  })
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const workspaceUserId = await getWorkspaceUserId(user.id)

  const body = (await req.json()) as {
    claimStatus?: ClaimStatus
    requestReason?: string
    returnCompletion?: {
      quantities?: Array<{ sku: string; availableQuantity: number; defectiveQuantity: number; warehouseZone?: string | null }>
    }
  }

  if (typeof body.requestReason === 'string') {
    const requestReason = body.requestReason.trim()
    if (!requestReason) {
      return NextResponse.json({ error: '접수 사유를 입력해주세요.' }, { status: 400 })
    }

    const [claim] = await db
      .select({ id: claims.id, rawData: claims.rawData, requestedAt: claims.requestedAt })
      .from(claims)
      .where(and(eq(claims.id, id), eq(claims.userId, workspaceUserId)))
      .limit(1)
    if (!claim) {
      return NextResponse.json({ error: '클레임을 찾을 수 없습니다.' }, { status: 404 })
    }

    const linkedOriginalClaimId = claim.rawData && typeof claim.rawData === 'object'
      ? (claim.rawData as { originalClaimId?: unknown }).originalClaimId
      : null
    const originalClaimId = typeof linkedOriginalClaimId === 'string' ? linkedOriginalClaimId : claim.id
    const reasonRegisteredAt = new Date().toISOString()
    const reasonHistory = [
      ...getReasonHistory(claim.rawData, claim.requestedAt),
      { reason: requestReason, registeredAt: reasonRegisteredAt },
    ]
    const reasonData = JSON.stringify({ reasonHistory })

    await db
      .update(claims)
      .set({
        rawData: sql`COALESCE(${claims.rawData}, '{}'::jsonb) || ${reasonData}::jsonb`,
        updatedAt: new Date(),
      })
      .where(and(
        eq(claims.userId, workspaceUserId),
        or(
          eq(claims.id, originalClaimId),
          sql`${claims.rawData}->>'originalClaimId' = ${originalClaimId}`,
        ),
      ))

    return NextResponse.json({ success: true, reasonHistory })
  }

  if (!body.claimStatus || !VALID_STATUSES.includes(body.claimStatus)) {
    return NextResponse.json(
      { error: `유효한 상태: ${VALID_STATUSES.join(', ')}` },
      { status: 400 },
    )
  }

  // 사스 클레임 상태 변경은 주문 취소나 외부 몰 처리를 수행하지 않습니다.
  // 교환/반품 클레임은 물류 실물 검수 완료(_inspection.status === 'done') 전에는 완료 전환을 차단합니다.
  if (body.claimStatus === 'completed') {
    const [existing] = await db
      .select({
        id: claims.id,
        claimType: claims.claimType,
        rawData: claims.rawData,
      })
      .from(claims)
      .where(and(eq(claims.id, id), eq(claims.userId, workspaceUserId)))
      .limit(1)

    if (!existing) {
      return NextResponse.json({ error: '클레임을 찾을 수 없습니다.' }, { status: 404 })
    }

    if (
      requiresInspectionForCompletion(existing.claimType, body.claimStatus)
      && !isClaimInspectionDone(existing.rawData)
    ) {
      return NextResponse.json(
        { error: INSPECTION_REQUIRED_MESSAGE, code: INSPECTION_REQUIRED_CODE },
        { status: 409 },
      )
    }
  }

  if (body.claimStatus === 'completed' && body.returnCompletion) {
    const quantities = body.returnCompletion.quantities
    if (!Array.isArray(quantities)) {
      return NextResponse.json({ error: '반품완료 처리 정보가 올바르지 않습니다.' }, { status: 400 })
    }

    const result = await completeReturnClaim(workspaceUserId, id, quantities)
    if (!result.success) {
      const statusCode = result.code === INSPECTION_REQUIRED_CODE ? 409 : 400
      return NextResponse.json(
        { error: result.error ?? '반품완료 처리 실패', ...(result.code ? { code: result.code } : {}) },
        { status: statusCode },
      )
    }
    revalidatePath('/cs')
    revalidatePath('/orders/claims')
    revalidateTag('orders', 'max')
    return NextResponse.json({ success: true, claim: { id, claimStatus: 'completed' } })
  }

  const updated = await db
    .update(claims)
    .set({ claimStatus: body.claimStatus, updatedAt: new Date() })
    .where(and(eq(claims.id, id), eq(claims.userId, workspaceUserId)))
    .returning({ id: claims.id, orderId: claims.orderId, claimStatus: claims.claimStatus })

  if (updated.length === 0) {
    return NextResponse.json({ error: '클레임을 찾을 수 없습니다.' }, { status: 404 })
  }

  if (updated[0].orderId && (body.claimStatus === 'rejected' || body.claimStatus === 'withdrawn')) {
    await db
      .update(orders)
      .set({ marketplaceStatus: null, updatedAt: new Date() })
      .where(and(eq(orders.id, updated[0].orderId), eq(orders.userId, workspaceUserId)))
  }

  revalidatePath('/cs')
  revalidatePath('/orders/claims')
  revalidateTag('orders', 'max')

  return NextResponse.json({ success: true, claim: updated[0] })
}
