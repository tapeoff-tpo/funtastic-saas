import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { authenticateBotOrderBulkIdentity } from '@/lib/bot-ingest/auth'
import { createClient } from '@/lib/auth/server'
import { assertMenuAccess, assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  deleteMarketingCalendarEvent,
  listMarketingCalendarEvents,
  parsePatchPayload,
  parsePostPayload,
  patchMarketingCalendarEvent,
  upsertMarketingCalendarEvents,
} from './calendar-service'
import { isValidYearMonth, isValidYmd } from './calendar-types'

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }
const MARKETING_MENU = '/marketing/calendar'

type ResolvedActor =
  | {
      ok: true
      authType: 'bot_token' | 'session'
      workspaceUserId: string
      actorLabel: string
    }
  | { ok: false; status: 401 | 403 | 503; error: string }

async function resolveActor(
  req: NextRequest,
  options: { allowBotToken: boolean; write: boolean },
): Promise<ResolvedActor> {
  if (options.allowBotToken) {
    const identity = await authenticateBotOrderBulkIdentity(req)
    if (!identity.ok) {
      return { ok: false, status: identity.status, error: identity.error }
    }
    if (identity.authType === 'bot_token') {
      return {
        ok: true,
        authType: 'bot_token',
        workspaceUserId: identity.workspaceUserId,
        actorLabel: `bot:${identity.botId}`,
      }
    }
    try {
      if (options.write) {
        await assertMenuEdit(MARKETING_MENU)
      } else {
        await assertMenuAccess(MARKETING_MENU)
      }
    } catch (error) {
      return {
        ok: false,
        status: 403,
        error: error instanceof Error ? error.message : '마케팅 캘린더 권한이 없습니다.',
      }
    }
    const workspaceUserId = await getWorkspaceUserId(identity.sessionUserId)
    return {
      ok: true,
      authType: 'session',
      workspaceUserId,
      actorLabel: `user:${identity.sessionUserId}`,
    }
  }

  const supabase = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()

  if (authError || !user) {
    return { ok: false, status: 401, error: '로그인이 필요합니다.' }
  }

  try {
    if (options.write) {
      await assertMenuEdit(MARKETING_MENU)
    } else {
      await assertMenuAccess(MARKETING_MENU)
    }
  } catch (error) {
    return {
      ok: false,
      status: 403,
      error: error instanceof Error ? error.message : '마케팅 캘린더 권한이 없습니다.',
    }
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  return {
    ok: true,
    authType: 'session',
    workspaceUserId,
    actorLabel: user.email || `user:${user.id}`,
  }
}

function parseQueryDryRun(req: NextRequest): boolean {
  const raw = req.nextUrl.searchParams.get('dryRun')?.trim().toLowerCase()
  return raw === 'true' || raw === '1'
}

export async function handleMarketingCalendarGet(
  req: NextRequest,
  options: { allowBotToken: boolean },
) {
  const actor = await resolveActor(req, { allowBotToken: options.allowBotToken, write: false })
  if (!actor.ok) {
    return NextResponse.json({ error: actor.error }, { status: actor.status, headers: NO_STORE })
  }

  const sp = req.nextUrl.searchParams
  const month = sp.get('month')?.trim() || null
  const from = sp.get('from')?.trim() || null
  const to = sp.get('to')?.trim() || null
  const channel = sp.get('channel')?.trim() || null
  const status = sp.get('status')?.trim() || null
  const externalKey = sp.get('externalKey')?.trim() || sp.get('external_key')?.trim() || null
  const q = sp.get('q')?.trim() || null

  if (month && !isValidYearMonth(month)) {
    return NextResponse.json(
      { error: 'month는 YYYY-MM 형식이어야 합니다. (예: 2027-01)' },
      { status: 400, headers: NO_STORE },
    )
  }
  if (from && !isValidYmd(from)) {
    return NextResponse.json(
      { error: 'from은 YYYY-MM-DD 형식이어야 합니다.' },
      { status: 400, headers: NO_STORE },
    )
  }
  if (to && !isValidYmd(to)) {
    return NextResponse.json(
      { error: 'to는 YYYY-MM-DD 형식이어야 합니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  try {
    const result = await listMarketingCalendarEvents(actor.workspaceUserId, {
      month,
      from,
      to,
      channel,
      status,
      externalKey,
      q,
    })

    return NextResponse.json(
      {
        ok: true,
        count: result.events.length,
        summary: result.summary,
        events: result.events,
      },
      { status: 200, headers: NO_STORE },
    )
  } catch (error) {
    console.error(
      '[MarketingCalendar] GET error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '마케팅 캘린더 일정 조회 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}

export async function handleMarketingCalendarPost(
  req: NextRequest,
  options: { allowBotToken: boolean },
) {
  // Check identity first so unauthenticated callers always get 401 before body parsing
  if (options.allowBotToken) {
    const preAuth = await authenticateBotOrderBulkIdentity(req)
    if (!preAuth.ok) {
      return NextResponse.json({ error: preAuth.error }, { status: preAuth.status, headers: NO_STORE })
    }
  } else {
    const supabase = await createClient()
    const { data: { user }, error } = await supabase.auth.getUser()
    if (error || !user) {
      return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401, headers: NO_STORE })
    }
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

  const parsed = parsePostPayload(rawBody, parseQueryDryRun(req))
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400, headers: NO_STORE })
  }

  const actor = await resolveActor(req, {
    allowBotToken: options.allowBotToken,
    write: !parsed.dryRun,
  })
  if (!actor.ok) {
    return NextResponse.json({ error: actor.error }, { status: actor.status, headers: NO_STORE })
  }

  const itemsWithActor = parsed.items.map((item) => ({
    ...item,
    createdBy: item.createdBy ?? actor.actorLabel,
  }))

  try {
    const result = await upsertMarketingCalendarEvents({
      workspaceUserId: actor.workspaceUserId,
      items: itemsWithActor,
      dryRun: parsed.dryRun,
    })

    if (!result.dryRun) {
      revalidatePath('/marketing/calendar')
    }

    return NextResponse.json(result, { status: 200, headers: NO_STORE })
  } catch (error) {
    console.error(
      '[MarketingCalendar] POST error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '마케팅 캘린더 일정 저장 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}

export async function handleMarketingCalendarPatch(
  req: NextRequest,
  options: { allowBotToken: boolean },
) {
  if (options.allowBotToken) {
    const preAuth = await authenticateBotOrderBulkIdentity(req)
    if (!preAuth.ok) {
      return NextResponse.json({ error: preAuth.error }, { status: preAuth.status, headers: NO_STORE })
    }
  } else {
    const supabase = await createClient()
    const { data: { user }, error } = await supabase.auth.getUser()
    if (error || !user) {
      return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401, headers: NO_STORE })
    }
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

  const sp = req.nextUrl.searchParams
  const parsed = parsePatchPayload(
    rawBody,
    {
      id: sp.get('id'),
      externalKey: sp.get('externalKey') ?? sp.get('external_key'),
    },
    parseQueryDryRun(req),
  )
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400, headers: NO_STORE })
  }

  const actor = await resolveActor(req, {
    allowBotToken: options.allowBotToken,
    write: !parsed.dryRun,
  })
  if (!actor.ok) {
    return NextResponse.json({ error: actor.error }, { status: actor.status, headers: NO_STORE })
  }

  try {
    const result = await patchMarketingCalendarEvent({
      workspaceUserId: actor.workspaceUserId,
      id: parsed.id,
      externalKey: parsed.externalKey,
      patch: parsed.patch,
      dryRun: parsed.dryRun,
    })

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE })
    }

    if (!result.dryRun) {
      revalidatePath('/marketing/calendar')
    }

    return NextResponse.json(result, { status: 200, headers: NO_STORE })
  } catch (error) {
    console.error(
      '[MarketingCalendar] PATCH error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '마케팅 캘린더 일정 수정 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}

export async function handleMarketingCalendarDelete(
  req: NextRequest,
  options: { allowBotToken: boolean },
) {
  if (options.allowBotToken) {
    const preAuth = await authenticateBotOrderBulkIdentity(req)
    if (!preAuth.ok) {
      return NextResponse.json({ error: preAuth.error }, { status: preAuth.status, headers: NO_STORE })
    }
  } else {
    const supabase = await createClient()
    const { data: { user }, error } = await supabase.auth.getUser()
    if (error || !user) {
      return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401, headers: NO_STORE })
    }
  }

  const sp = req.nextUrl.searchParams
  let id = sp.get('id')?.trim() || null
  let externalKey = sp.get('externalKey')?.trim() || sp.get('external_key')?.trim() || null
  let dryRun = parseQueryDryRun(req)

  // Also accept JSON body for DELETE
  const rawText = await req.text().catch(() => '')
  if (rawText.trim()) {
    try {
      const parsed = JSON.parse(rawText) as Record<string, unknown>
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (!id && typeof parsed.id === 'string' && parsed.id.trim()) {
          id = parsed.id.trim()
        }
        const bodyKey =
          typeof parsed.externalKey === 'string'
            ? parsed.externalKey.trim()
            : typeof parsed.external_key === 'string'
              ? parsed.external_key.trim()
              : ''
        if (!externalKey && bodyKey) {
          externalKey = bodyKey
        }
        if (typeof parsed.dryRun === 'boolean') dryRun = parsed.dryRun
        else if (typeof parsed.dry_run === 'boolean') dryRun = parsed.dry_run
      }
    } catch {
      return NextResponse.json(
        { error: '유효하지 않은 JSON 본문입니다.' },
        { status: 400, headers: NO_STORE },
      )
    }
  }

  const actor = await resolveActor(req, {
    allowBotToken: options.allowBotToken,
    write: !dryRun,
  })
  if (!actor.ok) {
    return NextResponse.json({ error: actor.error }, { status: actor.status, headers: NO_STORE })
  }

  try {
    const result = await deleteMarketingCalendarEvent({
      workspaceUserId: actor.workspaceUserId,
      id,
      externalKey,
      dryRun,
    })

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE })
    }

    if (!result.dryRun) {
      revalidatePath('/marketing/calendar')
    }

    return NextResponse.json(result, { status: 200, headers: NO_STORE })
  } catch (error) {
    console.error(
      '[MarketingCalendar] DELETE error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '마케팅 캘린더 일정 삭제 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
