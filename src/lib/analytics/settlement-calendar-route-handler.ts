/**
 * Shared route handlers for:
 * - `/api/bot/analytics/settlement-calendar` (Bot token OR admin session)
 * - `/api/analytics/settlements` (Admin session, plus backward-compatible legacy confirmation/rule POST)
 */

import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { authenticateBotOrderBulkIdentity } from '@/lib/bot-ingest/auth'
import { createClient } from '@/lib/auth/server'
import { assertMenuAccess, assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  deleteSettlementCalendarEntry,
  deleteSettlementPlatformRule,
  generateMonthProjectionFromSalesReport,
  listSettlementCalendarData,
  patchSettlementCalendarEntry,
  upsertSettlementCalendarEntries,
  upsertSettlementPlatformRules,
  type PatchEntryFields,
} from './settlement-calendar-service'
import {
  isValidYearMonth,
  isValidYmd,
  normalizeApplicationStatus,
  normalizeDepositStatus,
  normalizeInvoiceStatus,
  normalizeRecordType,
  type SettlementCalendarEntryInput,
  type SettlementPlatformRuleInput,
} from './settlement-calendar-types'
import { saveSettlementConfirmation, saveSettlementRule } from './settlement-calendar'

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }
const SETTLEMENT_MENUS = ['/analytics/settlements', '/analytics', '/analytics/sales-report'] as const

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
        await assertMenuEdit(...SETTLEMENT_MENUS)
      } else {
        await assertMenuAccess(...SETTLEMENT_MENUS)
      }
    } catch (error) {
      return {
        ok: false,
        status: 403,
        error: error instanceof Error ? error.message : '정산 캘린더 권한이 없습니다.',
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
      await assertMenuEdit(...SETTLEMENT_MENUS)
    } else {
      await assertMenuAccess(...SETTLEMENT_MENUS)
    }
  } catch (error) {
    return {
      ok: false,
      status: 403,
      error: error instanceof Error ? error.message : '정산 캘린더 권한이 없습니다.',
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

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined
}

function asNullableString(v: unknown): string | null | undefined {
  if (v === null) return null
  if (typeof v === 'string') return v.trim() || null
  return undefined
}

function asNumber(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v.replace(/,/g, ''))
    if (Number.isFinite(n)) return n
  }
  return undefined
}

function parseRuleInput(raw: unknown): SettlementPlatformRuleInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const platformName = asString(r.platformName ?? r.platform_name ?? r.name)
  const platformCode = asString(r.platformCode ?? r.platform_code ?? r.code) ?? platformName
  if (!platformName || !platformCode) return null

  const aliases = Array.isArray(r.aliases)
    ? r.aliases.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
    : undefined

  return {
    externalKey: asNullableString(r.externalKey ?? r.external_key),
    platformCode,
    platformName,
    aliases,
    adminUrl: asNullableString(r.adminUrl ?? r.admin_url),
    payoutBasis: asNullableString(r.payoutBasis ?? r.payout_basis),
    businessRegNo: asNullableString(r.businessRegNo ?? r.business_reg_no),
    requiresApplication:
      typeof r.requiresApplication === 'boolean'
        ? r.requiresApplication
        : typeof r.requires_application === 'boolean'
          ? r.requires_application
          : undefined,
    applicationNote: asNullableString(r.applicationNote ?? r.application_note),
    invoiceMethod: asString(r.invoiceMethod ?? r.invoice_method),
    requiresManualInvoice:
      typeof r.requiresManualInvoice === 'boolean'
        ? r.requiresManualInvoice
        : typeof r.requires_manual_invoice === 'boolean'
          ? r.requires_manual_invoice
          : undefined,
    payoutScheduleType: asString(r.payoutScheduleType ?? r.payout_schedule_type),
    payoutDay: r.payoutDay === null ? null : asNumber(r.payoutDay ?? r.payout_day),
    payoutDelayDays: asNumber(r.payoutDelayDays ?? r.payout_delay_days),
    commissionRate:
      r.commissionRate === null ? null : asNumber(r.commissionRate ?? r.commission_rate),
    channelGroup: asNullableString(r.channelGroup ?? r.channel_group),
    sortOrder: asNumber(r.sortOrder ?? r.sort_order),
    isActive: typeof r.isActive === 'boolean' ? r.isActive : undefined,
    source: asString(r.source),
    metadata:
      r.metadata && typeof r.metadata === 'object' && !Array.isArray(r.metadata)
        ? (r.metadata as Record<string, unknown>)
        : undefined,
  }
}

function parseEntryInput(
  raw: unknown,
  actorLabel: string,
): { ok: true; item: SettlementCalendarEntryInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '정산 일정 항목 형식이 올바르지 않습니다.' }
  }
  const r = raw as Record<string, unknown>
  const platformName = asString(r.platformName ?? r.platform_name ?? r.platform)
  const platformCode = asString(r.platformCode ?? r.platform_code) ?? platformName
  const payoutDate = asString(r.payoutDate ?? r.payout_date ?? r.date)
  const expectedAmount = asNumber(r.expectedAmount ?? r.expected_amount ?? r.amount)

  if (!platformName || !platformCode) {
    return { ok: false, error: 'platformName(플랫폼명)은 필수입니다.' }
  }
  if (!payoutDate || !isValidYmd(payoutDate)) {
    return { ok: false, error: `payoutDate는 YYYY-MM-DD 형식이어야 합니다: ${String(r.payoutDate ?? '')}` }
  }
  if (expectedAmount === undefined) {
    return { ok: false, error: 'expectedAmount(입금예정금액)는 숫자여야 합니다.' }
  }

  const sourceMonth = asNullableString(r.sourceMonth ?? r.source_month)
  if (sourceMonth && !isValidYearMonth(sourceMonth)) {
    return { ok: false, error: `sourceMonth는 YYYY-MM 형식이어야 합니다: ${sourceMonth}` }
  }

  return {
    ok: true,
    item: {
      externalKey: asNullableString(r.externalKey ?? r.external_key),
      platformCode,
      platformName,
      rawLabel: asNullableString(r.rawLabel ?? r.raw_label),
      sourceMonth: sourceMonth ?? null,
      payoutDate,
      recordType: r.recordType || r.record_type ? normalizeRecordType(r.recordType ?? r.record_type) : undefined,
      expectedAmount,
      actualAmount:
        r.actualAmount === null || r.actual_amount === null
          ? null
          : asNumber(r.actualAmount ?? r.actual_amount),
      requiresApplication:
        typeof r.requiresApplication === 'boolean'
          ? r.requiresApplication
          : typeof r.requires_application === 'boolean'
            ? r.requires_application
            : undefined,
      applicationStatus:
        r.applicationStatus || r.application_status
          ? normalizeApplicationStatus(r.applicationStatus ?? r.application_status, true)
          : undefined,
      invoiceMethod: asString(r.invoiceMethod ?? r.invoice_method),
      invoiceStatus:
        r.invoiceStatus || r.invoice_status
          ? normalizeInvoiceStatus(r.invoiceStatus ?? r.invoice_status, asString(r.invoiceMethod ?? r.invoice_method))
          : undefined,
      depositStatus:
        r.depositStatus || r.deposit_status
          ? normalizeDepositStatus(r.depositStatus ?? r.deposit_status)
          : undefined,
      adminUrl: asNullableString(r.adminUrl ?? r.admin_url),
      source: asString(r.source),
      memo: asNullableString(r.memo),
      metadata:
        r.metadata && typeof r.metadata === 'object' && !Array.isArray(r.metadata)
          ? (r.metadata as Record<string, unknown>)
          : undefined,
      createdBy: asString(r.createdBy ?? r.created_by) ?? actorLabel,
    },
  }
}

export async function handleSettlementCalendarGet(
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
  const platform = sp.get('platform')?.trim() || null
  const recordType = sp.get('recordType')?.trim() || sp.get('record_type')?.trim() || null
  const depositStatus = sp.get('depositStatus')?.trim() || sp.get('deposit_status')?.trim() || null
  const invoiceStatus = sp.get('invoiceStatus')?.trim() || sp.get('invoice_status')?.trim() || null
  const externalKey = sp.get('externalKey')?.trim() || sp.get('external_key')?.trim() || null
  const q = sp.get('q')?.trim() || null
  const actionRequired =
    sp.get('actionRequired')?.trim().toLowerCase() === 'true' ||
    sp.get('action_required')?.trim().toLowerCase() === 'true'
  const includeRules = sp.get('includeRules')?.trim().toLowerCase() !== 'false'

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
    const data = await listSettlementCalendarData(actor.workspaceUserId, {
      month,
      from,
      to,
      platform,
      recordType,
      depositStatus,
      invoiceStatus,
      actionRequired,
      externalKey,
      q,
    })

    return NextResponse.json(
      {
        ok: true,
        month: data.month,
        todayYmd: data.todayYmd,
        count: data.entries.length,
        rulesCount: data.rules.length,
        summary: data.summary,
        availableMonths: data.availableMonths,
        entries: data.entries,
        events: data.entries,
        items: data.entries,
        ...(includeRules ? { rules: data.rules } : {}),
      },
      { status: 200, headers: NO_STORE },
    )
  } catch (error) {
    console.error(
      '[SettlementCalendar] GET error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '정산 캘린더 조회 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}

export async function handleSettlementCalendarPost(
  req: NextRequest,
  options: { allowBotToken: boolean; allowLegacyPayload?: boolean },
) {
  // Always check auth before parsing body so unauthenticated callers get 401 JSON
  if (options.allowBotToken) {
    const preAuth = await authenticateBotOrderBulkIdentity(req)
    if (!preAuth.ok) {
      return NextResponse.json({ error: preAuth.error }, { status: preAuth.status, headers: NO_STORE })
    }
  } else {
    const supabase = await createClient()
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser()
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

  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return NextResponse.json(
      { error: '요청 본문은 JSON 객체여야 합니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const body = rawBody as Record<string, unknown>
  const dryRun =
    typeof body.dryRun === 'boolean'
      ? body.dryRun
      : typeof body.dry_run === 'boolean'
        ? body.dry_run
        : parseQueryDryRun(req)

  const actor = await resolveActor(req, {
    allowBotToken: options.allowBotToken,
    write: !dryRun,
  })
  if (!actor.ok) {
    return NextResponse.json({ error: actor.error }, { status: actor.status, headers: NO_STORE })
  }

  try {
    // 1. Preserve legacy `/api/analytics/settlements` POST payload (`{ type: 'confirmation' | 'rule', ... }`)
    if (options.allowLegacyPayload && (body.type === 'confirmation' || body.type === 'rule')) {
      if (body.type === 'confirmation') {
        const marketplaceId = asString(body.marketplaceId)
        const date = asString(body.date)
        const actualAmount = asNumber(body.actualAmount)
        if (!marketplaceId || !date || !isValidYmd(date) || actualAmount === undefined || actualAmount < 0) {
          return NextResponse.json({ error: '정산 입력값을 확인해주세요.' }, { status: 400, headers: NO_STORE })
        }
        await saveSettlementConfirmation(actor.workspaceUserId, {
          marketplaceId,
          date,
          actualAmount,
          memo: asNullableString(body.memo) ?? null,
        })
        revalidatePath('/analytics/settlements')
        return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE })
      }
      const marketplaceId = asString(body.marketplaceId)
      const payoutDelayDays = asNumber(body.payoutDelayDays)
      const commissionRate = body.commissionRate === null ? null : asNumber(body.commissionRate)
      if (!marketplaceId || payoutDelayDays === undefined || payoutDelayDays < 0 || payoutDelayDays > 180) {
        return NextResponse.json({ error: '정산 입력값을 확인해주세요.' }, { status: 400, headers: NO_STORE })
      }
      await saveSettlementRule(actor.workspaceUserId, {
        marketplaceId,
        payoutDelayDays: Math.round(payoutDelayDays),
        commissionRate: commissionRate ?? null,
      })
      revalidatePath('/analytics/settlements')
      return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE })
    }

    // 2. Projection generation action from previous month's sales report snapshot
    if (body.action === 'generate_projection') {
      const targetMonth = asString(body.targetMonth ?? body.target_month ?? body.month)
      if (!targetMonth || !isValidYearMonth(targetMonth)) {
        return NextResponse.json(
          { error: 'targetMonth는 YYYY-MM 형식이어야 합니다. (예: 2027-01)' },
          { status: 400, headers: NO_STORE },
        )
      }
      const projRes = await generateMonthProjectionFromSalesReport({
        workspaceUserId: actor.workspaceUserId,
        targetMonth,
        sourceMonth: asNullableString(body.sourceMonth ?? body.source_month),
        snapshotKey: asNullableString(body.snapshotKey ?? body.snapshot_key),
        dryRun,
      })
      if (!projRes.ok) {
        return NextResponse.json({ error: projRes.error }, { status: projRes.status, headers: NO_STORE })
      }
      if (!dryRun) {
        revalidatePath('/analytics/settlements')
      }
      return NextResponse.json(projRes, { status: 200, headers: NO_STORE })
    }

    // 3. Upsert rules and/or entries (supports bulk `{ rules, items/events/entries }` or single item/rule)
    const rawRules: unknown[] = Array.isArray(body.rules)
      ? body.rules
      : body.rule && typeof body.rule === 'object'
        ? [body.rule]
        : body.entity === 'rule'
          ? [body]
          : []

    const rawEntries: unknown[] = Array.isArray(body.items)
      ? body.items
      : Array.isArray(body.events)
        ? body.events
        : Array.isArray(body.entries)
          ? body.entries
          : body.entry && typeof body.entry === 'object'
            ? [body.entry]
            : rawRules.length === 0 && (body.payoutDate || body.payout_date || body.date)
              ? [body]
              : []

    if (rawRules.length === 0 && rawEntries.length === 0) {
      return NextResponse.json(
        { error: '저장할 rules 또는 items(events/entries)가 비어 있습니다.' },
        { status: 400, headers: NO_STORE },
      )
    }

    const parsedRules: SettlementPlatformRuleInput[] = []
    for (const r of rawRules) {
      const p = parseRuleInput(r)
      if (!p) {
        return NextResponse.json(
          { error: '플랫폼 정산 규칙 항목에 platformName 또는 platformCode가 필요합니다.' },
          { status: 400, headers: NO_STORE },
        )
      }
      parsedRules.push(p)
    }

    const parsedEntries: SettlementCalendarEntryInput[] = []
    for (const e of rawEntries) {
      const p = parseEntryInput(e, actor.actorLabel)
      if (!p.ok) {
        return NextResponse.json({ error: p.error }, { status: 400, headers: NO_STORE })
      }
      parsedEntries.push(p.item)
    }

    const rulesResult =
      parsedRules.length > 0
        ? await upsertSettlementPlatformRules({
            workspaceUserId: actor.workspaceUserId,
            rules: parsedRules,
            dryRun,
          })
        : null

    const entriesResult =
      parsedEntries.length > 0
        ? await upsertSettlementCalendarEntries({
            workspaceUserId: actor.workspaceUserId,
            items: parsedEntries,
            dryRun,
          })
        : null

    if (!dryRun) {
      revalidatePath('/analytics/settlements')
    }

    return NextResponse.json(
      {
        ok: true,
        dryRun,
        rulesCreatedCount: rulesResult?.createdCount ?? 0,
        rulesUpdatedCount: rulesResult?.updatedCount ?? 0,
        entriesCreatedCount: entriesResult?.createdCount ?? 0,
        entriesUpdatedCount: entriesResult?.updatedCount ?? 0,
        createdCount: (rulesResult?.createdCount ?? 0) + (entriesResult?.createdCount ?? 0),
        updatedCount: (rulesResult?.updatedCount ?? 0) + (entriesResult?.updatedCount ?? 0),
        totalProcessed: (rulesResult?.totalProcessed ?? 0) + (entriesResult?.totalProcessed ?? 0),
        rules: rulesResult?.rules ?? [],
        entries: entriesResult?.entries ?? [],
        events: entriesResult?.entries ?? [],
        items: entriesResult?.entries ?? [],
      },
      { status: 200, headers: NO_STORE },
    )
  } catch (error) {
    console.error(
      '[SettlementCalendar] POST error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '정산 캘린더 저장 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}

export async function handleSettlementCalendarPatch(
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
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser()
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

  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return NextResponse.json(
      { error: '요청 본문은 JSON 객체여야 합니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const body = rawBody as Record<string, unknown>
  const sp = req.nextUrl.searchParams
  const dryRun =
    typeof body.dryRun === 'boolean'
      ? body.dryRun
      : typeof body.dry_run === 'boolean'
        ? body.dry_run
        : parseQueryDryRun(req)

  const actor = await resolveActor(req, {
    allowBotToken: options.allowBotToken,
    write: !dryRun,
  })
  if (!actor.ok) {
    return NextResponse.json({ error: actor.error }, { status: actor.status, headers: NO_STORE })
  }

  try {
    // Support patching a platform master rule
    if (body.entity === 'rule') {
      const ruleInput = parseRuleInput(body)
      if (!ruleInput) {
        return NextResponse.json(
          { error: '수정할 플랫폼 규칙의 platformCode와 platformName이 필요합니다.' },
          { status: 400, headers: NO_STORE },
        )
      }
      const res = await upsertSettlementPlatformRules({
        workspaceUserId: actor.workspaceUserId,
        rules: [ruleInput],
        dryRun,
      })
      if (!dryRun) revalidatePath('/analytics/settlements')
      return NextResponse.json(
        {
          ok: true,
          dryRun,
          updated: !dryRun,
          rule: res.rules[0] ?? null,
        },
        { status: 200, headers: NO_STORE },
      )
    }

    const id = asString(body.id) ?? sp.get('id')?.trim() ?? null
    const externalKey =
      asString(body.externalKey ?? body.external_key) ??
      sp.get('externalKey')?.trim() ??
      sp.get('external_key')?.trim() ??
      null

    const patch: PatchEntryFields = {}
    if (body.platformCode !== undefined || body.platform_code !== undefined) {
      const val = asString(body.platformCode ?? body.platform_code)
      if (val) patch.platformCode = val
    }
    if (body.platformName !== undefined || body.platform_name !== undefined) {
      const val = asString(body.platformName ?? body.platform_name)
      if (val) patch.platformName = val
    }
    if (body.payoutDate !== undefined || body.payout_date !== undefined) {
      const val = asString(body.payoutDate ?? body.payout_date)
      if (!val || !isValidYmd(val)) {
        return NextResponse.json(
          { error: 'payoutDate는 YYYY-MM-DD 형식이어야 합니다.' },
          { status: 400, headers: NO_STORE },
        )
      }
      patch.payoutDate = val
    }
    if (body.recordType !== undefined || body.record_type !== undefined) {
      patch.recordType = normalizeRecordType(body.recordType ?? body.record_type)
    }
    if (body.expectedAmount !== undefined || body.expected_amount !== undefined) {
      const num = asNumber(body.expectedAmount ?? body.expected_amount)
      if (num === undefined) {
        return NextResponse.json({ error: 'expectedAmount는 숫자여야 합니다.' }, { status: 400, headers: NO_STORE })
      }
      patch.expectedAmount = num
    }
    if (body.actualAmount !== undefined || body.actual_amount !== undefined) {
      const rawVal = body.actualAmount ?? body.actual_amount
      patch.actualAmount = rawVal === null ? null : asNumber(rawVal) ?? null
    }
    if (typeof body.requiresApplication === 'boolean' || typeof body.requires_application === 'boolean') {
      patch.requiresApplication = Boolean(body.requiresApplication ?? body.requires_application)
    }
    if (body.applicationStatus !== undefined || body.application_status !== undefined) {
      patch.applicationStatus = normalizeApplicationStatus(
        body.applicationStatus ?? body.application_status,
        true,
      )
    }
    if (body.invoiceMethod !== undefined || body.invoice_method !== undefined) {
      const val = asString(body.invoiceMethod ?? body.invoice_method)
      if (val) patch.invoiceMethod = val
    }
    if (body.invoiceStatus !== undefined || body.invoice_status !== undefined) {
      patch.invoiceStatus = normalizeInvoiceStatus(
        body.invoiceStatus ?? body.invoice_status,
        patch.invoiceMethod,
      )
    }
    if (body.depositStatus !== undefined || body.deposit_status !== undefined) {
      patch.depositStatus = normalizeDepositStatus(body.depositStatus ?? body.deposit_status)
    }
    if (body.adminUrl !== undefined || body.admin_url !== undefined) {
      patch.adminUrl = asNullableString(body.adminUrl ?? body.admin_url) ?? null
    }
    if (body.memo !== undefined) {
      patch.memo = asNullableString(body.memo) ?? null
    }
    if (body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)) {
      patch.metadata = body.metadata as Record<string, unknown>
    }

    const result = await patchSettlementCalendarEntry({
      workspaceUserId: actor.workspaceUserId,
      id,
      externalKey,
      patch,
      dryRun,
    })

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE })
    }

    if (!result.dryRun) {
      revalidatePath('/analytics/settlements')
    }

    return NextResponse.json(
      {
        ...result,
        event: result.entry,
      },
      { status: 200, headers: NO_STORE },
    )
  } catch (error) {
    console.error(
      '[SettlementCalendar] PATCH error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '정산 캘린더 수정 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}

export async function handleSettlementCalendarDelete(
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
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser()
    if (error || !user) {
      return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401, headers: NO_STORE })
    }
  }

  const sp = req.nextUrl.searchParams
  let entity = sp.get('entity')?.trim() || 'entry'
  let id = sp.get('id')?.trim() || null
  let externalKey = sp.get('externalKey')?.trim() || sp.get('external_key')?.trim() || null
  let platformCode = sp.get('platformCode')?.trim() || sp.get('platform_code')?.trim() || null
  let dryRun = parseQueryDryRun(req)

  const rawText = await req.text().catch(() => '')
  if (rawText.trim()) {
    try {
      const parsed = JSON.parse(rawText) as Record<string, unknown>
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (typeof parsed.entity === 'string' && parsed.entity.trim()) entity = parsed.entity.trim()
        if (!id && typeof parsed.id === 'string' && parsed.id.trim()) id = parsed.id.trim()
        const bodyKey = asString(parsed.externalKey ?? parsed.external_key)
        if (!externalKey && bodyKey) externalKey = bodyKey
        const bodyCode = asString(parsed.platformCode ?? parsed.platform_code)
        if (!platformCode && bodyCode) platformCode = bodyCode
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
    const result =
      entity === 'rule'
        ? await deleteSettlementPlatformRule({
            workspaceUserId: actor.workspaceUserId,
            id,
            externalKey,
            platformCode,
            dryRun,
          })
        : await deleteSettlementCalendarEntry({
            workspaceUserId: actor.workspaceUserId,
            id,
            externalKey,
            dryRun,
          })

    if (!result.ok) {
      return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE })
    }

    if (!result.dryRun) {
      revalidatePath('/analytics/settlements')
    }

    return NextResponse.json(result, { status: 200, headers: NO_STORE })
  } catch (error) {
    console.error(
      '[SettlementCalendar] DELETE error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '정산 캘린더 삭제 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
