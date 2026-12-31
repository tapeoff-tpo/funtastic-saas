/**
 * GET / POST /api/bot/shipping/unshipped-waybills
 *
 * 사방넷 `미발송장 보유중` / 품절 미발송 회수대상 송장을 일괄 등록·조회하는 멱등 API.
 * - `alreadyRecalled: false` (기본): 물류 스캔 시 `"오류입니다"` 차단 + 사무실 `[미회수 송장 목록]` 노출,
 *   사무실 바코드 스캔 즉시 `discarded_unshipped_waybill` + `awaiting_inbound_reprint` 대기열로 전환.
 * - `alreadyRecalled: true`: 폐기 이력 기록과 동시에 `awaiting_inbound_reprint` 대기열에 즉시 진입.
 */

import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { and, desc, eq } from 'drizzle-orm'
import { authenticateBotOrderBulkIdentity } from '@/lib/bot-ingest/auth'
import { assertMenuAccess, assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { db } from '@/lib/db'
import { cancelledWaybillRecalls, userProfiles } from '@/lib/db/schema'
import {
  parseUnshippedWaybillsPayload,
  upsertUnshippedWaybills,
} from '@/lib/shipping/inbound-reprint-queue'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

async function resolveSessionLabel(userId: string): Promise<string> {
  try {
    const [profile] = await db
      .select({ displayName: userProfiles.displayName, email: userProfiles.email })
      .from(userProfiles)
      .where(eq(userProfiles.id, userId))
      .limit(1)
    if (profile?.displayName?.trim()) return profile.displayName.trim()
    if (profile?.email?.trim()) return profile.email.trim()
  } catch {
    // Minimal test schema fallback
  }
  return '사무실 담당자'
}

export async function GET(req: NextRequest) {
  const identity = await authenticateBotOrderBulkIdentity(req)
  if (!identity.ok) {
    return NextResponse.json({ error: identity.error }, { status: identity.status, headers: NO_STORE })
  }

  let workspaceUserId: string
  if (identity.authType === 'session') {
    try {
      await assertMenuAccess('/shipping/scan', '/orders', '/shipping/held')
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '권한이 없습니다.' },
        { status: 403, headers: NO_STORE },
      )
    }
    workspaceUserId = await getWorkspaceUserId(identity.sessionUserId)
  } else {
    workspaceUserId = identity.workspaceUserId
  }

  const rawStatus = req.nextUrl.searchParams.get('status')?.trim()
  const conditions = [
    eq(cancelledWaybillRecalls.userId, workspaceUserId),
    eq(cancelledWaybillRecalls.recallCategory, 'soldout_unshipped'),
  ]
  if (rawStatus === 'pending' || rawStatus === 'recalled_and_discarded') {
    conditions.push(eq(cancelledWaybillRecalls.recallStatus, rawStatus))
  }

  const rows = await db
    .select()
    .from(cancelledWaybillRecalls)
    .where(and(...conditions))
    .orderBy(desc(cancelledWaybillRecalls.updatedAt))
    .limit(500)

  return NextResponse.json(
    {
      ok: true,
      totalCount: rows.length,
      pendingCount: rows.filter((r) => r.recallStatus === 'pending').length,
      recalledCount: rows.filter((r) => r.recallStatus === 'recalled_and_discarded').length,
      items: rows.map((r) => ({
        trackingNumber: r.trackingNumber,
        normalizedTrackingNumber: r.normalizedTrackingNumber,
        recallStatus: r.recallStatus,
        recallCategory: r.recallCategory,
        discardedWaybillKind: r.discardedWaybillKind,
        sourceType: r.sourceType,
        marketplaceId: r.externalMarketplaceId,
        marketplaceOrderId: r.externalMarketplaceOrderId,
        linkedOrderId: r.externalOrderId,
        sku: r.externalSku,
        productName: r.externalProductName,
        optionName: r.externalOptionName,
        quantity: r.externalQuantity,
        recipientName: r.externalRecipientName,
        reason: r.externalReason,
        logisticsBlockedAt: r.logisticsBlockedAt ? r.logisticsBlockedAt.toISOString() : null,
        recalledAt: r.recalledAt ? r.recalledAt.toISOString() : null,
        recalledByLabel: r.recalledByLabel,
        registeredBy: r.registeredBy,
        registeredAt: r.registeredAt ? r.registeredAt.toISOString() : null,
      })),
    },
    { status: 200, headers: NO_STORE },
  )
}

export async function POST(req: NextRequest) {
  const identity = await authenticateBotOrderBulkIdentity(req)
  if (!identity.ok) {
    return NextResponse.json({ error: identity.error }, { status: identity.status, headers: NO_STORE })
  }

  let rawBody: unknown
  try {
    rawBody = await req.json()
  } catch {
    return NextResponse.json(
      { error: '유효하지 않은 JSON 본문입니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const parsed = parseUnshippedWaybillsPayload(rawBody)
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400, headers: NO_STORE })
  }

  let workspaceUserId: string
  let actorUserId: string | null = null
  let registeredBy: string
  let allowedMarketplaces: string[] | null = null

  if (identity.authType === 'session') {
    try {
      if (parsed.data.dryRun) {
        await assertMenuAccess('/shipping/scan', '/orders', '/shipping/held')
      } else {
        await assertMenuEdit('/shipping/scan', '/orders', '/shipping/held')
      }
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '수정 권한이 없습니다.' },
        { status: 403, headers: NO_STORE },
      )
    }
    workspaceUserId = await getWorkspaceUserId(identity.sessionUserId)
    actorUserId = identity.sessionUserId
    registeredBy = await resolveSessionLabel(identity.sessionUserId)
  } else {
    workspaceUserId = identity.workspaceUserId
    registeredBy = identity.botId
    allowedMarketplaces = identity.allowedMarketplaces
  }

  try {
    const report = await upsertUnshippedWaybills({
      workspaceUserId,
      actorUserId,
      registeredBy,
      allowedMarketplaces,
      dryRun: parsed.data.dryRun,
      reopenRecalled: parsed.data.reopenRecalled,
      defaultAlreadyRecalled: parsed.data.defaultAlreadyRecalled,
      rawItems: parsed.data.rawItems,
    })

    if (!report.dryRun && (report.summary.inserted > 0 || report.summary.updated > 0 || report.summary.enqueuedForReprint > 0)) {
      revalidatePath('/shipping/scan')
      revalidatePath('/orders')
      revalidateTag('orders', 'max')
    }

    return NextResponse.json(report, { status: 200, headers: NO_STORE })
  } catch (error) {
    console.error(
      '[Bot/UnshippedWaybills] Error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '미발송장 등록 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
