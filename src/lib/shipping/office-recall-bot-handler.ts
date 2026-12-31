import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { eq } from 'drizzle-orm'
import { authenticateBotOrderBulkIdentity } from '@/lib/bot-ingest/auth'
import { assertMenuAccess, assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { db } from '@/lib/db'
import { userProfiles } from '@/lib/db/schema'
import {
  listOfficeWaybillRecalls,
  patchOfficeWaybillRecalls,
  type OfficeRecallCategory,
  type SiteProcessStatus,
  type SpecialReviewStatus,
  type WarehouseInspectionStatus,
} from '@/lib/shipping/office-recall-hub'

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
    // Minimal test DB fallback
  }
  return '사무실 담당자'
}

function parseBotPatchBody(
  rawBody: unknown,
  defaultDryRun: boolean,
):
  | {
      ok: true
      dryRun: boolean
      rawItems: Array<{ index: number; raw: Record<string, unknown> }>
    }
  | { ok: false; error: string } {
  if (Array.isArray(rawBody)) {
    if (rawBody.length === 0) {
      return { ok: false, error: '갱신할 항목 배열이 비어 있습니다.' }
    }
    if (rawBody.length > 500) {
      return { ok: false, error: '요청당 최대 500건까지 처리할 수 있습니다.' }
    }
    const rawItems: Array<{ index: number; raw: Record<string, unknown> }> = []
    for (let i = 0; i < rawBody.length; i += 1) {
      const entry = rawBody[i]
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { ok: false, error: `items[${i}]는 JSON 객체여야 합니다.` }
      }
      rawItems.push({ index: i, raw: entry as Record<string, unknown> })
    }
    return { ok: true, dryRun: defaultDryRun, rawItems }
  }

  if (!rawBody || typeof rawBody !== 'object') {
    return { ok: false, error: '요청 본문은 JSON 객체 또는 배열이어야 합니다.' }
  }

  const obj = rawBody as Record<string, unknown>
  const dryRun = typeof obj.dryRun === 'boolean' ? obj.dryRun : defaultDryRun
  const list = Array.isArray(obj.items) ? obj.items : null
  if (list) {
    if (list.length === 0) {
      return { ok: false, error: 'items 배열은 최소 1건 이상이어야 합니다.' }
    }
    if (list.length > 500) {
      return { ok: false, error: '요청당 최대 500건까지 처리할 수 있습니다.' }
    }
    const rawItems: Array<{ index: number; raw: Record<string, unknown> }> = []
    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i]
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return { ok: false, error: `items[${i}]는 JSON 객체여야 합니다.` }
      }
      rawItems.push({ index: i, raw: entry as Record<string, unknown> })
    }
    return { ok: true, dryRun, rawItems }
  }

  return { ok: true, dryRun, rawItems: [{ index: 0, raw: obj }] }
}

export async function handleBotOfficeRecallsGet(
  req: NextRequest,
  options: { defaultCategory?: OfficeRecallCategory } = {},
) {
  const identity = await authenticateBotOrderBulkIdentity(req)
  if (!identity.ok) {
    return NextResponse.json({ error: identity.error }, { status: identity.status, headers: NO_STORE })
  }

  let workspaceUserId: string
  if (identity.authType === 'session') {
    try {
      await assertMenuAccess(
        '/shipping/office-recall',
        '/shipping/scan',
        '/orders',
        '/shipping/held',
        '/cs',
        '/orders/claims',
      )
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

  const sp = req.nextUrl.searchParams
  const rawCategory = sp.get('category')?.trim() as OfficeRecallCategory | 'all' | null
  const rawRecallStatus = sp.get('recallStatus')?.trim() as 'recalled_and_discarded' | 'pending' | 'all' | null
  const rawFollowup = sp.get('followup')?.trim() === 'pending' ? 'pending' : 'all'
  const rawSpecialStatus = sp.get('specialStatus')?.trim() as SpecialReviewStatus | 'all' | null
  const rawInspection = sp.get('inspectionResult')?.trim() as WarehouseInspectionStatus | 'all' | null
  const rawSiteStatus = sp.get('siteProcessStatus')?.trim() as SiteProcessStatus | 'all' | null
  const trackingNumber = sp.get('trackingNumber')?.trim() || null
  const date = sp.get('date')?.trim() || null
  const rawLimit = Number.parseInt(sp.get('limit') ?? '200', 10)

  const data = await listOfficeWaybillRecalls(workspaceUserId, {
    category: rawCategory ?? options.defaultCategory ?? 'all',
    recallStatus: rawRecallStatus ?? 'all',
    followup: rawFollowup,
    specialStatus: rawSpecialStatus ?? 'all',
    inspectionResult: rawInspection ?? 'all',
    siteProcessStatus: rawSiteStatus ?? 'all',
    trackingNumber,
    date,
    limit: Number.isFinite(rawLimit) ? rawLimit : 200,
  })

  return NextResponse.json(
    {
      ok: true,
      counts: data.summary,
      total: data.total,
      items: data.items,
    },
    { status: 200, headers: NO_STORE },
  )
}

export async function handleBotOfficeRecallsMutate(req: NextRequest) {
  const identity = await authenticateBotOrderBulkIdentity(req)
  if (!identity.ok) {
    return NextResponse.json({ error: identity.error }, { status: identity.status, headers: NO_STORE })
  }

  let rawBody: unknown
  try {
    rawBody = await req.json()
  } catch {
    return NextResponse.json({ error: '유효하지 않은 JSON 본문입니다.' }, { status: 400, headers: NO_STORE })
  }

  const queryDryRun = req.nextUrl.searchParams.get('dryRun')?.trim().toLowerCase()
  const defaultDryRun = queryDryRun === 'true' || queryDryRun === '1'
  const parsed = parseBotPatchBody(rawBody, defaultDryRun)
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400, headers: NO_STORE })
  }

  let workspaceUserId: string
  let actorUserId: string | null = null
  let updatedBy: string
  let allowedMarketplaces: string[] | null = null

  if (identity.authType === 'session') {
    try {
      if (parsed.dryRun) {
        await assertMenuAccess(
          '/shipping/office-recall',
          '/shipping/scan',
          '/orders',
          '/shipping/held',
          '/cs',
          '/orders/claims',
        )
      } else {
        await assertMenuEdit(
          '/shipping/office-recall',
          '/shipping/scan',
          '/orders',
          '/shipping/held',
          '/cs',
          '/orders/claims',
        )
      }
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '수정 권한이 없습니다.' },
        { status: 403, headers: NO_STORE },
      )
    }
    workspaceUserId = await getWorkspaceUserId(identity.sessionUserId)
    actorUserId = identity.sessionUserId
    updatedBy = await resolveSessionLabel(identity.sessionUserId)
  } else {
    workspaceUserId = identity.workspaceUserId
    updatedBy = identity.botId
    allowedMarketplaces = identity.allowedMarketplaces
  }

  try {
    const report = await patchOfficeWaybillRecalls({
      workspaceUserId,
      actorUserId,
      updatedBy,
      allowedMarketplaces,
      dryRun: parsed.dryRun,
      isBot: identity.authType === 'bot_token',
      rawItems: parsed.rawItems,
    })

    if (!report.dryRun && (report.summary.updated > 0 || report.summary.syncedCancelledOrders > 0)) {
      revalidatePath('/shipping/office-recall')
      revalidatePath('/shipping/scan')
      revalidatePath('/cs')
      revalidatePath('/orders/claims')
      revalidateTag('orders', 'max')
    }

    return NextResponse.json(report, { status: 200, headers: NO_STORE })
  } catch (error) {
    console.error(
      '[Bot/OfficeRecalls] Error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '회수송장 후속 처리 결과 갱신 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
