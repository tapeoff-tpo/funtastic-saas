/**
 * Core DB service for the redesigned Settlement Calendar (0088).
 * Handles platform master rules (23+ platforms), monthly actual/projected/manual
 * settlement schedules, KPI aggregations, idempotent upserts by `externalKey`,
 * non-destructive PATCH, safe DELETE, and automatic monthly projection generation
 * from `sales_report_snapshots` / `sales_report_channel_rows`.
 */

import { and, asc, desc, eq, gte, ilike, lte, or, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  salesReportChannelRows,
  salesReportSnapshots,
  settlementCalendarEntries,
  settlementPlatformRules,
} from '@/lib/db/schema'
import {
  computeSettlementSummary,
  entryNeedsManualAction,
  getKstCurrentMonth,
  getKstTodayYmd,
  getMonthDateBounds,
  isManualInvoiceMethod,
  isValidYearMonth,
  isValidYmd,
  normalizeApplicationStatus,
  normalizeDepositStatus,
  normalizeInvoiceStatus,
  normalizeRecordType,
  shiftYearMonth,
  type SettlementApplicationStatus,
  type SettlementCalendarEntryDto,
  type SettlementCalendarEntryInput,
  type SettlementCalendarPageData,
  type SettlementDepositStatus,
  type SettlementInvoiceStatus,
  type SettlementPlatformRuleDto,
  type SettlementPlatformRuleInput,
  type SettlementRecordType,
} from './settlement-calendar-types'
import {
  generateProjectedSettlementsFromSalesReport,
  resolveCanonicalPlatform,
} from './settlement-daou-parser'

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function toIsoString(val: Date | string | null | undefined): string {
  if (!val) return new Date().toISOString()
  if (val instanceof Date) return val.toISOString()
  return String(val)
}

function toNullableIso(val: Date | string | null | undefined): string | null {
  if (!val) return null
  if (val instanceof Date) return val.toISOString()
  return String(val)
}

function mapRuleRow(row: typeof settlementPlatformRules.$inferSelect): SettlementPlatformRuleDto {
  const invoiceMethod = row.invoiceMethod || '자동발행'
  return {
    id: row.id,
    externalKey: row.externalKey ?? null,
    platformCode: row.platformCode,
    platformName: row.platformName,
    aliases: Array.isArray(row.aliases) ? row.aliases : [],
    adminUrl: row.adminUrl ?? null,
    payoutBasis: row.payoutBasis ?? null,
    businessRegNo: row.businessRegNo ?? null,
    requiresApplication: Boolean(row.requiresApplication),
    applicationNote: row.applicationNote ?? null,
    invoiceMethod,
    requiresManualInvoice: Boolean(row.requiresManualInvoice || isManualInvoiceMethod(invoiceMethod)),
    payoutScheduleType: row.payoutScheduleType || 'monthly_fixed',
    payoutDay: row.payoutDay ?? null,
    payoutDelayDays: row.payoutDelayDays ?? 14,
    commissionRate: row.commissionRate != null ? Number(row.commissionRate) : null,
    channelGroup: row.channelGroup ?? null,
    sortOrder: row.sortOrder ?? 100,
    isActive: row.isActive !== false,
    source: row.source || 'daou_master',
    metadata: (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<
      string,
      unknown
    >,
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
  }
}

function mapEntryRow(
  row: typeof settlementCalendarEntries.$inferSelect,
  ruleByCode?: Map<string, SettlementPlatformRuleDto>,
): SettlementCalendarEntryDto {
  const rule = ruleByCode?.get(row.platformCode)
  const expectedAmount = Number(row.expectedAmount ?? 0)
  const actualAmount = row.actualAmount != null ? Number(row.actualAmount) : null
  const depositStatus = normalizeDepositStatus(row.depositStatus)
  const invoiceMethod = row.invoiceMethod || rule?.invoiceMethod || '자동발행'
  const invoiceStatus = normalizeInvoiceStatus(row.invoiceStatus, invoiceMethod)
  const requiresApplication = Boolean(row.requiresApplication)
  const applicationStatus = normalizeApplicationStatus(row.applicationStatus, requiresApplication)
  const effectiveAmount =
    depositStatus === 'confirmed' && actualAmount != null ? actualAmount : expectedAmount
  const requiresManualInvoice = isManualInvoiceMethod(invoiceMethod)

  return {
    id: row.id,
    externalKey: row.externalKey ?? null,
    platformCode: row.platformCode,
    platformName: row.platformName,
    rawLabel: row.rawLabel ?? null,
    sourceMonth: row.sourceMonth ?? null,
    payoutDate: String(row.payoutDate).slice(0, 10),
    recordType: normalizeRecordType(row.recordType),
    expectedAmount,
    actualAmount,
    effectiveAmount,
    requiresApplication,
    applicationStatus,
    invoiceMethod,
    requiresManualInvoice,
    invoiceStatus,
    depositStatus,
    needsAction: entryNeedsManualAction({
      requiresApplication,
      applicationStatus,
      invoiceMethod,
      invoiceStatus,
      depositStatus,
    }),
    depositConfirmedAt: toNullableIso(row.depositConfirmedAt),
    invoiceIssuedAt: toNullableIso(row.invoiceIssuedAt),
    adminUrl: row.adminUrl ?? rule?.adminUrl ?? null,
    payoutBasis: rule?.payoutBasis ?? null,
    source: row.source || 'manual',
    memo: row.memo ?? null,
    metadata: (row.metadata && typeof row.metadata === 'object' ? row.metadata : {}) as Record<
      string,
      unknown
    >,
    createdBy: row.createdBy ?? null,
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
  }
}

export async function listSettlementPlatformRules(
  workspaceUserId: string,
): Promise<SettlementPlatformRuleDto[]> {
  const rows = await db
    .select()
    .from(settlementPlatformRules)
    .where(eq(settlementPlatformRules.userId, workspaceUserId))
    .orderBy(asc(settlementPlatformRules.sortOrder), asc(settlementPlatformRules.platformName))
  return rows.map(mapRuleRow)
}

export interface ListSettlementEntriesFilter {
  month?: string | null
  from?: string | null
  to?: string | null
  platform?: string | null
  recordType?: string | null
  depositStatus?: string | null
  invoiceStatus?: string | null
  actionRequired?: boolean
  externalKey?: string | null
  q?: string | null
  todayYmd?: string
}

export async function listSettlementCalendarData(
  workspaceUserId: string,
  filter: ListSettlementEntriesFilter = {},
): Promise<SettlementCalendarPageData> {
  const todayYmd = filter.todayYmd ?? getKstTodayYmd()
  const month =
    filter.month && isValidYearMonth(filter.month)
      ? filter.month
      : filter.from && isValidYmd(filter.from)
        ? filter.from.slice(0, 7)
        : getKstCurrentMonth()

  const rules = await listSettlementPlatformRules(workspaceUserId)
  const ruleByCode = new Map(rules.map((r) => [r.platformCode, r]))

  const conditions = [eq(settlementCalendarEntries.userId, workspaceUserId)]

  if (filter.externalKey) {
    conditions.push(eq(settlementCalendarEntries.externalKey, filter.externalKey))
  } else if (filter.from || filter.to) {
    if (filter.from && isValidYmd(filter.from)) {
      conditions.push(gte(settlementCalendarEntries.payoutDate, filter.from))
    }
    if (filter.to && isValidYmd(filter.to)) {
      conditions.push(lte(settlementCalendarEntries.payoutDate, filter.to))
    }
  } else if (filter.month && isValidYearMonth(filter.month)) {
    const { start, end } = getMonthDateBounds(filter.month)
    conditions.push(gte(settlementCalendarEntries.payoutDate, start))
    conditions.push(lte(settlementCalendarEntries.payoutDate, end))
  }

  if (filter.platform) {
    const resolved = resolveCanonicalPlatform(filter.platform)
    conditions.push(
      or(
        eq(settlementCalendarEntries.platformCode, resolved.code),
        ilike(settlementCalendarEntries.platformName, `%${filter.platform}%`),
      )!,
    )
  }

  if (filter.recordType) {
    conditions.push(
      eq(settlementCalendarEntries.recordType, normalizeRecordType(filter.recordType)),
    )
  }

  if (filter.depositStatus) {
    conditions.push(
      eq(settlementCalendarEntries.depositStatus, normalizeDepositStatus(filter.depositStatus)),
    )
  }

  if (filter.invoiceStatus) {
    conditions.push(
      eq(settlementCalendarEntries.invoiceStatus, normalizeInvoiceStatus(filter.invoiceStatus)),
    )
  }

  if (filter.q) {
    const pattern = `%${filter.q}%`
    conditions.push(
      or(
        ilike(settlementCalendarEntries.platformName, pattern),
        ilike(settlementCalendarEntries.rawLabel, pattern),
        ilike(settlementCalendarEntries.memo, pattern),
        ilike(settlementCalendarEntries.invoiceMethod, pattern),
      )!,
    )
  }

  const rawRows = await db
    .select()
    .from(settlementCalendarEntries)
    .where(and(...conditions))
    .orderBy(
      asc(settlementCalendarEntries.payoutDate),
      asc(settlementCalendarEntries.platformName),
      asc(settlementCalendarEntries.createdAt),
    )

  let entries = rawRows.map((row) => mapEntryRow(row, ruleByCode))
  if (filter.actionRequired) {
    entries = entries.filter((entry) => entry.needsAction)
  }

  // Distinct available months in DB for quick navigation
  const monthRowsRes = await db.execute<{ ym: string }>(sql`
    SELECT DISTINCT to_char(payout_date, 'YYYY-MM') AS ym
    FROM settlement_calendar_entries
    WHERE user_id = ${workspaceUserId}
    ORDER BY ym ASC
  `)
  const rawMonthRows = Array.isArray(monthRowsRes)
    ? monthRowsRes
    : 'rows' in monthRowsRes && Array.isArray((monthRowsRes as { rows: unknown }).rows)
      ? (monthRowsRes as { rows: Array<{ ym: string }> }).rows
      : []

  const availableSet = new Set<string>(rawMonthRows.map((r) => String(r.ym)))
  availableSet.add(month)
  availableSet.add(todayYmd.slice(0, 7))
  const availableMonths = Array.from(availableSet).sort()

  const summary = computeSettlementSummary(month, entries, todayYmd)

  return {
    month,
    todayYmd,
    entries,
    rules,
    summary,
    availableMonths,
  }
}

export async function upsertSettlementPlatformRules(params: {
  workspaceUserId: string
  rules: SettlementPlatformRuleInput[]
  dryRun?: boolean
}): Promise<{
  ok: true
  dryRun: boolean
  createdCount: number
  updatedCount: number
  totalProcessed: number
  rules: SettlementPlatformRuleDto[]
}> {
  const { workspaceUserId, rules, dryRun = false } = params
  if (rules.length === 0) {
    return { ok: true, dryRun, createdCount: 0, updatedCount: 0, totalProcessed: 0, rules: [] }
  }

  const existingRows = await db
    .select()
    .from(settlementPlatformRules)
    .where(eq(settlementPlatformRules.userId, workspaceUserId))
  const existingByCode = new Map(existingRows.map((r) => [r.platformCode, r]))
  const existingByExt = new Map(
    existingRows.filter((r) => r.externalKey).map((r) => [r.externalKey!, r]),
  )

  let createdCount = 0
  let updatedCount = 0
  const saved: SettlementPlatformRuleDto[] = []

  for (const input of rules) {
    const resolved = resolveCanonicalPlatform(input.platformCode || input.platformName)
    const platformCode = (input.platformCode?.trim() || resolved.code).toLowerCase()
    const platformName = input.platformName?.trim() || resolved.name
    const externalKey = input.externalKey?.trim() || `platform:${platformCode}`
    const invoiceMethod = input.invoiceMethod?.trim() || '자동발행'
    const requiresManualInvoice =
      typeof input.requiresManualInvoice === 'boolean'
        ? input.requiresManualInvoice
        : isManualInvoiceMethod(invoiceMethod)

    const existing = existingByExt.get(externalKey) ?? existingByCode.get(platformCode)
    if (existing) updatedCount += 1
    else createdCount += 1

    if (dryRun) {
      saved.push({
        id: existing?.id ?? '00000000-0000-4000-8000-000000000000',
        externalKey,
        platformCode,
        platformName,
        aliases: input.aliases ?? existing?.aliases ?? [],
        adminUrl: input.adminUrl !== undefined ? input.adminUrl : (existing?.adminUrl ?? null),
        payoutBasis:
          input.payoutBasis !== undefined ? input.payoutBasis : (existing?.payoutBasis ?? null),
        businessRegNo:
          input.businessRegNo !== undefined
            ? input.businessRegNo
            : (existing?.businessRegNo ?? null),
        requiresApplication:
          input.requiresApplication ?? existing?.requiresApplication ?? false,
        applicationNote:
          input.applicationNote !== undefined
            ? input.applicationNote
            : (existing?.applicationNote ?? null),
        invoiceMethod,
        requiresManualInvoice,
        payoutScheduleType:
          input.payoutScheduleType ?? existing?.payoutScheduleType ?? 'monthly_fixed',
        payoutDay: input.payoutDay !== undefined ? input.payoutDay : (existing?.payoutDay ?? null),
        payoutDelayDays: input.payoutDelayDays ?? existing?.payoutDelayDays ?? 14,
        commissionRate:
          input.commissionRate !== undefined
            ? input.commissionRate
            : existing?.commissionRate != null
              ? Number(existing.commissionRate)
              : null,
        channelGroup:
          input.channelGroup !== undefined ? input.channelGroup : (existing?.channelGroup ?? null),
        sortOrder: input.sortOrder ?? existing?.sortOrder ?? 100,
        isActive: input.isActive ?? existing?.isActive ?? true,
        source: input.source ?? existing?.source ?? 'daou_master',
        metadata: {
          ...((existing?.metadata as Record<string, unknown> | undefined) ?? {}),
          ...(input.metadata ?? {}),
        },
        createdAt: toIsoString(existing?.createdAt),
        updatedAt: new Date().toISOString(),
      })
      continue
    }

    const mergedMetadata = {
      ...((existing?.metadata as Record<string, unknown> | undefined) ?? {}),
      ...(input.metadata ?? {}),
    }

    if (existing) {
      const [updated] = await db
        .update(settlementPlatformRules)
        .set({
          externalKey,
          platformName,
          aliases: input.aliases ?? existing.aliases,
          adminUrl: input.adminUrl !== undefined ? input.adminUrl : existing.adminUrl,
          payoutBasis: input.payoutBasis !== undefined ? input.payoutBasis : existing.payoutBasis,
          businessRegNo:
            input.businessRegNo !== undefined ? input.businessRegNo : existing.businessRegNo,
          requiresApplication: input.requiresApplication ?? existing.requiresApplication,
          applicationNote:
            input.applicationNote !== undefined ? input.applicationNote : existing.applicationNote,
          invoiceMethod,
          requiresManualInvoice,
          payoutScheduleType: input.payoutScheduleType ?? existing.payoutScheduleType,
          payoutDay: input.payoutDay !== undefined ? input.payoutDay : existing.payoutDay,
          payoutDelayDays: input.payoutDelayDays ?? existing.payoutDelayDays,
          commissionRate:
            input.commissionRate !== undefined
              ? input.commissionRate == null
                ? null
                : String(input.commissionRate)
              : existing.commissionRate,
          channelGroup:
            input.channelGroup !== undefined ? input.channelGroup : existing.channelGroup,
          sortOrder: input.sortOrder ?? existing.sortOrder,
          isActive: input.isActive ?? existing.isActive,
          source: input.source ?? existing.source,
          metadata: mergedMetadata,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(settlementPlatformRules.id, existing.id),
            eq(settlementPlatformRules.userId, workspaceUserId),
          ),
        )
        .returning()
      if (updated) {
        existingByCode.set(platformCode, updated)
        existingByExt.set(externalKey, updated)
        saved.push(mapRuleRow(updated))
      }
    } else {
      const [inserted] = await db
        .insert(settlementPlatformRules)
        .values({
          userId: workspaceUserId,
          externalKey,
          platformCode,
          platformName,
          aliases: input.aliases ?? [],
          adminUrl: input.adminUrl ?? null,
          payoutBasis: input.payoutBasis ?? null,
          businessRegNo: input.businessRegNo ?? null,
          requiresApplication: input.requiresApplication ?? false,
          applicationNote: input.applicationNote ?? null,
          invoiceMethod,
          requiresManualInvoice,
          payoutScheduleType: input.payoutScheduleType ?? 'monthly_fixed',
          payoutDay: input.payoutDay ?? null,
          payoutDelayDays: input.payoutDelayDays ?? 14,
          commissionRate: input.commissionRate == null ? null : String(input.commissionRate),
          channelGroup: input.channelGroup ?? null,
          sortOrder: input.sortOrder ?? 100,
          isActive: input.isActive ?? true,
          source: input.source ?? 'daou_master',
          metadata: mergedMetadata,
        })
        .returning()
      if (inserted) {
        existingByCode.set(platformCode, inserted)
        existingByExt.set(externalKey, inserted)
        saved.push(mapRuleRow(inserted))
      }
    }
  }

  return {
    ok: true,
    dryRun,
    createdCount,
    updatedCount,
    totalProcessed: createdCount + updatedCount,
    rules: saved,
  }
}

export async function upsertSettlementCalendarEntries(params: {
  workspaceUserId: string
  items: SettlementCalendarEntryInput[]
  dryRun?: boolean
}): Promise<{
  ok: true
  dryRun: boolean
  createdCount: number
  updatedCount: number
  totalProcessed: number
  entries: SettlementCalendarEntryDto[]
}> {
  const { workspaceUserId, items, dryRun = false } = params
  if (items.length === 0) {
    return { ok: true, dryRun, createdCount: 0, updatedCount: 0, totalProcessed: 0, entries: [] }
  }

  const rules = await listSettlementPlatformRules(workspaceUserId)
  const ruleByCode = new Map(rules.map((r) => [r.platformCode, r]))

  const externalKeys = items
    .map((item) => item.externalKey?.trim())
    .filter((k): k is string => Boolean(k))

  const existingByExt = new Map<string, typeof settlementCalendarEntries.$inferSelect>()
  if (externalKeys.length > 0) {
    const existingRows = await db
      .select()
      .from(settlementCalendarEntries)
      .where(eq(settlementCalendarEntries.userId, workspaceUserId))
    for (const row of existingRows) {
      if (row.externalKey) existingByExt.set(row.externalKey, row)
    }
  }

  let createdCount = 0
  let updatedCount = 0
  const saved: SettlementCalendarEntryDto[] = []

  for (const input of items) {
    const resolved = resolveCanonicalPlatform(input.platformCode || input.platformName)
    const platformCode = (input.platformCode?.trim() || resolved.code).toLowerCase()
    const rule = ruleByCode.get(platformCode)
    const platformName = input.platformName?.trim() || rule?.platformName || resolved.name
    const externalKey = input.externalKey?.trim() || null
    const recordType: SettlementRecordType = normalizeRecordType(input.recordType ?? 'actual')
    const requiresApplication =
      input.requiresApplication !== undefined
        ? Boolean(input.requiresApplication)
        : (rule?.requiresApplication ?? false)
    const invoiceMethod = input.invoiceMethod?.trim() || rule?.invoiceMethod || '자동발행'
    const invoiceStatus: SettlementInvoiceStatus = normalizeInvoiceStatus(
      input.invoiceStatus,
      invoiceMethod,
    )
    const applicationStatus: SettlementApplicationStatus = normalizeApplicationStatus(
      input.applicationStatus,
      requiresApplication,
    )
    const depositStatus: SettlementDepositStatus = normalizeDepositStatus(
      input.depositStatus ?? 'pending',
    )
    const adminUrl = input.adminUrl !== undefined ? input.adminUrl : (rule?.adminUrl ?? null)

    const existing = externalKey ? existingByExt.get(externalKey) : undefined
    if (existing) updatedCount += 1
    else createdCount += 1

    const expectedAmount = Number(input.expectedAmount) || 0
    const actualAmount =
      input.actualAmount !== undefined
        ? input.actualAmount
        : depositStatus === 'confirmed'
          ? expectedAmount
          : (existing?.actualAmount != null ? Number(existing.actualAmount) : null)

    const mergedMetadata = {
      ...((existing?.metadata as Record<string, unknown> | undefined) ?? {}),
      ...(input.metadata ?? {}),
    }

    if (dryRun) {
      const effectiveAmount =
        depositStatus === 'confirmed' && actualAmount != null ? actualAmount : expectedAmount
      saved.push({
        id: existing?.id ?? '00000000-0000-4000-8000-000000000000',
        externalKey,
        platformCode,
        platformName,
        rawLabel: input.rawLabel ?? existing?.rawLabel ?? null,
        sourceMonth: input.sourceMonth ?? existing?.sourceMonth ?? null,
        payoutDate: input.payoutDate,
        recordType,
        expectedAmount,
        actualAmount,
        effectiveAmount,
        requiresApplication,
        applicationStatus,
        invoiceMethod,
        requiresManualInvoice: isManualInvoiceMethod(invoiceMethod),
        invoiceStatus,
        depositStatus,
        needsAction: entryNeedsManualAction({
          requiresApplication,
          applicationStatus,
          invoiceMethod,
          invoiceStatus,
          depositStatus,
        }),
        depositConfirmedAt:
          depositStatus === 'confirmed'
            ? toNullableIso(existing?.depositConfirmedAt) ?? new Date().toISOString()
            : null,
        invoiceIssuedAt:
          invoiceStatus === 'issued'
            ? toNullableIso(existing?.invoiceIssuedAt) ?? new Date().toISOString()
            : null,
        adminUrl,
        payoutBasis: rule?.payoutBasis ?? null,
        source: input.source ?? existing?.source ?? 'manual',
        memo: input.memo !== undefined ? input.memo : (existing?.memo ?? null),
        metadata: mergedMetadata,
        createdBy: input.createdBy ?? existing?.createdBy ?? null,
        createdAt: toIsoString(existing?.createdAt),
        updatedAt: new Date().toISOString(),
      })
      continue
    }

    if (existing) {
      // Preserve user's confirmed deposit or issued invoice flags if re-seeding with default pending status
      const preserveConfirmedDeposit =
        existing.depositStatus === 'confirmed' &&
        (input.source === 'daou_2026' || input.source === 'sales_report_projection') &&
        depositStatus === 'pending'

      const finalDepositStatus = preserveConfirmedDeposit ? 'confirmed' : depositStatus
      const finalDepositConfirmedAt =
        finalDepositStatus === 'confirmed'
          ? existing.depositConfirmedAt ?? new Date()
          : null

      const preserveIssuedInvoice =
        existing.invoiceStatus === 'issued' &&
        input.source === 'sales_report_projection' &&
        invoiceStatus === 'pending'

      const finalInvoiceStatus = preserveIssuedInvoice ? 'issued' : invoiceStatus
      const finalInvoiceIssuedAt =
        finalInvoiceStatus === 'issued' ? existing.invoiceIssuedAt ?? new Date() : null

      const [updated] = await db
        .update(settlementCalendarEntries)
        .set({
          platformCode,
          platformName,
          rawLabel: input.rawLabel !== undefined ? input.rawLabel : existing.rawLabel,
          sourceMonth: input.sourceMonth !== undefined ? input.sourceMonth : existing.sourceMonth,
          payoutDate: input.payoutDate,
          recordType,
          expectedAmount: String(expectedAmount),
          actualAmount:
            preserveConfirmedDeposit
              ? existing.actualAmount
              : actualAmount == null
                ? null
                : String(actualAmount),
          requiresApplication,
          applicationStatus:
            existing.applicationStatus === 'applied' &&
            input.source === 'sales_report_projection'
              ? 'applied'
              : applicationStatus,
          invoiceMethod,
          invoiceStatus: finalInvoiceStatus,
          depositStatus: finalDepositStatus,
          depositConfirmedAt: finalDepositConfirmedAt,
          invoiceIssuedAt: finalInvoiceIssuedAt,
          adminUrl,
          source: input.source ?? existing.source,
          memo: input.memo !== undefined ? input.memo : existing.memo,
          metadata: mergedMetadata,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(settlementCalendarEntries.id, existing.id),
            eq(settlementCalendarEntries.userId, workspaceUserId),
          ),
        )
        .returning()
      if (updated) {
        if (updated.externalKey) existingByExt.set(updated.externalKey, updated)
        saved.push(mapEntryRow(updated, ruleByCode))
      }
    } else {
      const [inserted] = await db
        .insert(settlementCalendarEntries)
        .values({
          userId: workspaceUserId,
          externalKey,
          platformCode,
          platformName,
          rawLabel: input.rawLabel ?? null,
          sourceMonth: input.sourceMonth ?? null,
          payoutDate: input.payoutDate,
          recordType,
          expectedAmount: String(expectedAmount),
          actualAmount: actualAmount == null ? null : String(actualAmount),
          requiresApplication,
          applicationStatus,
          invoiceMethod,
          invoiceStatus,
          depositStatus,
          depositConfirmedAt: depositStatus === 'confirmed' ? new Date() : null,
          invoiceIssuedAt: invoiceStatus === 'issued' ? new Date() : null,
          adminUrl,
          source: input.source ?? 'manual',
          memo: input.memo ?? null,
          metadata: mergedMetadata,
          createdBy: input.createdBy ?? null,
        })
        .returning()
      if (inserted) {
        if (inserted.externalKey) existingByExt.set(inserted.externalKey, inserted)
        saved.push(mapEntryRow(inserted, ruleByCode))
      }
    }
  }

  return {
    ok: true,
    dryRun,
    createdCount,
    updatedCount,
    totalProcessed: createdCount + updatedCount,
    entries: saved,
  }
}

export interface PatchEntryFields {
  platformCode?: string
  platformName?: string
  payoutDate?: string
  recordType?: SettlementRecordType
  expectedAmount?: number
  actualAmount?: number | null
  requiresApplication?: boolean
  applicationStatus?: SettlementApplicationStatus
  invoiceMethod?: string
  invoiceStatus?: SettlementInvoiceStatus
  depositStatus?: SettlementDepositStatus
  adminUrl?: string | null
  memo?: string | null
  metadata?: Record<string, unknown>
}

export async function patchSettlementCalendarEntry(params: {
  workspaceUserId: string
  id?: string | null
  externalKey?: string | null
  patch: PatchEntryFields
  dryRun?: boolean
}): Promise<
  | { ok: true; dryRun: boolean; updated: boolean; entry: SettlementCalendarEntryDto }
  | { ok: false; status: 400 | 404; error: string }
> {
  const { workspaceUserId, id, externalKey, patch, dryRun = false } = params
  if (!id && !externalKey) {
    return { ok: false, status: 400, error: '수정할 항목의 id 또는 externalKey가 필요합니다.' }
  }
  if (id && !UUID_REGEX.test(id)) {
    return { ok: false, status: 400, error: '유효하지 않은 id 형식입니다.' }
  }

  const whereClause = id
    ? and(
        eq(settlementCalendarEntries.userId, workspaceUserId),
        eq(settlementCalendarEntries.id, id),
      )
    : and(
        eq(settlementCalendarEntries.userId, workspaceUserId),
        eq(settlementCalendarEntries.externalKey, externalKey!),
      )

  const [existing] = await db.select().from(settlementCalendarEntries).where(whereClause).limit(1)
  if (!existing) {
    return { ok: false, status: 404, error: '해당 정산 일정을 찾을 수 없습니다.' }
  }

  const rules = await listSettlementPlatformRules(workspaceUserId)
  const ruleByCode = new Map(rules.map((r) => [r.platformCode, r]))

  const nextPlatformCode = patch.platformCode ?? existing.platformCode
  const nextPlatformName = patch.platformName ?? existing.platformName
  const nextPayoutDate = patch.payoutDate ?? String(existing.payoutDate).slice(0, 10)
  const nextRecordType = patch.recordType ?? normalizeRecordType(existing.recordType)
  const nextExpectedAmount =
    patch.expectedAmount !== undefined ? patch.expectedAmount : Number(existing.expectedAmount)
  const nextDepositStatus =
    patch.depositStatus !== undefined
      ? normalizeDepositStatus(patch.depositStatus)
      : normalizeDepositStatus(existing.depositStatus)
  const nextActualAmount =
    patch.actualAmount !== undefined
      ? patch.actualAmount
      : nextDepositStatus === 'confirmed' && existing.actualAmount == null
        ? nextExpectedAmount
        : existing.actualAmount != null
          ? Number(existing.actualAmount)
          : null

  const nextRequiresApp =
    patch.requiresApplication !== undefined
      ? patch.requiresApplication
      : existing.requiresApplication
  const nextAppStatus =
    patch.applicationStatus !== undefined
      ? normalizeApplicationStatus(patch.applicationStatus, nextRequiresApp)
      : normalizeApplicationStatus(existing.applicationStatus, nextRequiresApp)
  const nextInvoiceMethod = patch.invoiceMethod ?? existing.invoiceMethod
  const nextInvoiceStatus =
    patch.invoiceStatus !== undefined
      ? normalizeInvoiceStatus(patch.invoiceStatus, nextInvoiceMethod)
      : normalizeInvoiceStatus(existing.invoiceStatus, nextInvoiceMethod)

  const nextDepositConfirmedAt =
    nextDepositStatus === 'confirmed'
      ? existing.depositConfirmedAt ?? new Date()
      : null
  const nextInvoiceIssuedAt =
    nextInvoiceStatus === 'issued' ? existing.invoiceIssuedAt ?? new Date() : null
  const nextAdminUrl = patch.adminUrl !== undefined ? patch.adminUrl : existing.adminUrl
  const nextMemo = patch.memo !== undefined ? patch.memo : existing.memo
  const nextMetadata = patch.metadata
    ? { ...((existing.metadata as Record<string, unknown>) ?? {}), ...patch.metadata }
    : ((existing.metadata as Record<string, unknown>) ?? {})

  if (dryRun) {
    const simulated = mapEntryRow(
      {
        ...existing,
        platformCode: nextPlatformCode,
        platformName: nextPlatformName,
        payoutDate: nextPayoutDate,
        recordType: nextRecordType,
        expectedAmount: String(nextExpectedAmount),
        actualAmount: nextActualAmount == null ? null : String(nextActualAmount),
        requiresApplication: nextRequiresApp,
        applicationStatus: nextAppStatus,
        invoiceMethod: nextInvoiceMethod,
        invoiceStatus: nextInvoiceStatus,
        depositStatus: nextDepositStatus,
        depositConfirmedAt: nextDepositConfirmedAt,
        invoiceIssuedAt: nextInvoiceIssuedAt,
        adminUrl: nextAdminUrl,
        memo: nextMemo,
        metadata: nextMetadata,
      },
      ruleByCode,
    )
    return { ok: true, dryRun: true, updated: false, entry: simulated }
  }

  const [updated] = await db
    .update(settlementCalendarEntries)
    .set({
      platformCode: nextPlatformCode,
      platformName: nextPlatformName,
      payoutDate: nextPayoutDate,
      recordType: nextRecordType,
      expectedAmount: String(nextExpectedAmount),
      actualAmount: nextActualAmount == null ? null : String(nextActualAmount),
      requiresApplication: nextRequiresApp,
      applicationStatus: nextAppStatus,
      invoiceMethod: nextInvoiceMethod,
      invoiceStatus: nextInvoiceStatus,
      depositStatus: nextDepositStatus,
      depositConfirmedAt: nextDepositConfirmedAt,
      invoiceIssuedAt: nextInvoiceIssuedAt,
      adminUrl: nextAdminUrl,
      memo: nextMemo,
      metadata: nextMetadata,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(settlementCalendarEntries.id, existing.id),
        eq(settlementCalendarEntries.userId, workspaceUserId),
      ),
    )
    .returning()

  return {
    ok: true,
    dryRun: false,
    updated: true,
    entry: mapEntryRow(updated, ruleByCode),
  }
}

export async function deleteSettlementCalendarEntry(params: {
  workspaceUserId: string
  id?: string | null
  externalKey?: string | null
  dryRun?: boolean
}): Promise<
  | { ok: true; dryRun: boolean; deleted: boolean; id: string; externalKey: string | null }
  | { ok: false; status: 400 | 404; error: string }
> {
  const { workspaceUserId, id, externalKey, dryRun = false } = params
  if (!id && !externalKey) {
    return { ok: false, status: 400, error: '삭제할 항목의 id 또는 externalKey가 필요합니다.' }
  }
  if (id && !UUID_REGEX.test(id)) {
    return { ok: false, status: 400, error: '유효하지 않은 id 형식입니다.' }
  }

  const whereClause = id
    ? and(
        eq(settlementCalendarEntries.userId, workspaceUserId),
        eq(settlementCalendarEntries.id, id),
      )
    : and(
        eq(settlementCalendarEntries.userId, workspaceUserId),
        eq(settlementCalendarEntries.externalKey, externalKey!),
      )

  const [existing] = await db.select().from(settlementCalendarEntries).where(whereClause).limit(1)
  if (!existing) {
    return { ok: false, status: 404, error: '해당 정산 일정을 찾을 수 없습니다.' }
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      deleted: false,
      id: existing.id,
      externalKey: existing.externalKey ?? null,
    }
  }

  await db
    .delete(settlementCalendarEntries)
    .where(
      and(
        eq(settlementCalendarEntries.id, existing.id),
        eq(settlementCalendarEntries.userId, workspaceUserId),
      ),
    )

  return {
    ok: true,
    dryRun: false,
    deleted: true,
    id: existing.id,
    externalKey: existing.externalKey ?? null,
  }
}

export async function deleteSettlementPlatformRule(params: {
  workspaceUserId: string
  id?: string | null
  externalKey?: string | null
  platformCode?: string | null
  dryRun?: boolean
}): Promise<
  | { ok: true; dryRun: boolean; deleted: boolean; id: string; platformCode: string }
  | { ok: false; status: 400 | 404; error: string }
> {
  const { workspaceUserId, id, externalKey, platformCode, dryRun = false } = params
  if (!id && !externalKey && !platformCode) {
    return {
      ok: false,
      status: 400,
      error: '삭제할 플랫폼 규칙의 id, externalKey 또는 platformCode가 필요합니다.',
    }
  }
  if (id && !UUID_REGEX.test(id)) {
    return { ok: false, status: 400, error: '유효하지 않은 id 형식입니다.' }
  }

  const whereClause = id
    ? and(eq(settlementPlatformRules.userId, workspaceUserId), eq(settlementPlatformRules.id, id))
    : externalKey
      ? and(
          eq(settlementPlatformRules.userId, workspaceUserId),
          eq(settlementPlatformRules.externalKey, externalKey),
        )
      : and(
          eq(settlementPlatformRules.userId, workspaceUserId),
          eq(settlementPlatformRules.platformCode, platformCode!),
        )

  const [existing] = await db.select().from(settlementPlatformRules).where(whereClause).limit(1)
  if (!existing) {
    return { ok: false, status: 404, error: '해당 플랫폼 정산 규칙을 찾을 수 없습니다.' }
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      deleted: false,
      id: existing.id,
      platformCode: existing.platformCode,
    }
  }

  await db
    .delete(settlementPlatformRules)
    .where(
      and(
        eq(settlementPlatformRules.id, existing.id),
        eq(settlementPlatformRules.userId, workspaceUserId),
      ),
    )

  return {
    ok: true,
    dryRun: false,
    deleted: true,
    id: existing.id,
    platformCode: existing.platformCode,
  }
}

/**
 * Generates or refreshes projected settlement entries for `targetMonth` (default `2027-01`)
 * from the previous month's `sales_report_snapshots` (`2026-12-31_final` or default snapshot).
 */
export async function generateMonthProjectionFromSalesReport(params: {
  workspaceUserId: string
  targetMonth: string
  sourceMonth?: string | null
  snapshotKey?: string | null
  dryRun?: boolean
}): Promise<
  | {
      ok: true
      dryRun: boolean
      targetMonth: string
      sourceMonth: string
      snapshotKey: string
      snapshotTitle: string
      createdCount: number
      updatedCount: number
      projectedCount: number
      projectedTotalKrw: number
      skippedPlatforms: Array<{ platformCode: string; platformName: string; reason: string }>
      entries: SettlementCalendarEntryDto[]
    }
  | { ok: false; status: 400 | 404; error: string }
> {
  const { workspaceUserId, targetMonth, dryRun = false } = params
  if (!isValidYearMonth(targetMonth)) {
    return { ok: false, status: 400, error: 'targetMonth는 YYYY-MM 형식이어야 합니다.' }
  }
  const sourceMonth =
    params.sourceMonth && isValidYearMonth(params.sourceMonth)
      ? params.sourceMonth
      : shiftYearMonth(targetMonth, -1)

  // Find target snapshot in sales_report_snapshots
  const snapshots = await db
    .select()
    .from(salesReportSnapshots)
    .where(
      and(
        eq(salesReportSnapshots.userId, workspaceUserId),
        eq(salesReportSnapshots.reportMonth, sourceMonth),
      ),
    )
    .orderBy(
      desc(salesReportSnapshots.isDefault),
      desc(salesReportSnapshots.asOfDate),
      desc(salesReportSnapshots.updatedAt),
    )

  const requestedKey = params.snapshotKey?.trim()
  const chosenSnapshot =
    (requestedKey ? snapshots.find((s) => s.snapshotKey === requestedKey) : undefined) ??
    snapshots.find((s) => s.snapshotKey.endsWith('_final')) ??
    snapshots.find((s) => s.snapshotType === 'final_combined') ??
    snapshots[0]

  if (!chosenSnapshot) {
    return {
      ok: false,
      status: 404,
      error: `${sourceMonth} 매출보고 스냅샷을 찾을 수 없습니다. 먼저 매출·손익 보고 데이터를 확인해주세요.`,
    }
  }

  const channelRows = await db
    .select()
    .from(salesReportChannelRows)
    .where(eq(salesReportChannelRows.snapshotId, chosenSnapshot.id))
    .orderBy(asc(salesReportChannelRows.rowOrder))

  const rules = await listSettlementPlatformRules(workspaceUserId)
  const { start, end } = getMonthDateBounds(targetMonth)

  const existingActualRows = await db
    .select()
    .from(settlementCalendarEntries)
    .where(
      and(
        eq(settlementCalendarEntries.userId, workspaceUserId),
        eq(settlementCalendarEntries.recordType, 'actual'),
        gte(settlementCalendarEntries.payoutDate, start),
        lte(settlementCalendarEntries.payoutDate, end),
      ),
    )

  const { projectedEntries, skippedPlatforms } = generateProjectedSettlementsFromSalesReport({
    targetMonth,
    sourceMonth,
    snapshotKey: chosenSnapshot.snapshotKey,
    channelRows: channelRows.map((r) => ({
      siteName: r.siteName,
      mallName: r.mallName,
      channelGroup: r.channelGroup,
      excludedFromSubtotal: r.excludedFromSubtotal,
      expectedSettlementKrw: Number(r.expectedSettlementKrw ?? 0),
      confirmedSalesKrw: Number(r.confirmedSalesKrw ?? 0),
    })),
    rules: rules.map((r) => ({
      externalKey: r.externalKey,
      platformCode: r.platformCode,
      platformName: r.platformName,
      aliases: r.aliases,
      adminUrl: r.adminUrl,
      payoutBasis: r.payoutBasis,
      businessRegNo: r.businessRegNo,
      requiresApplication: r.requiresApplication,
      applicationNote: r.applicationNote,
      invoiceMethod: r.invoiceMethod,
      requiresManualInvoice: r.requiresManualInvoice,
      payoutScheduleType: r.payoutScheduleType,
      payoutDay: r.payoutDay,
      payoutDelayDays: r.payoutDelayDays,
      commissionRate: r.commissionRate,
      channelGroup: r.channelGroup,
      sortOrder: r.sortOrder,
      isActive: r.isActive,
      source: r.source,
      metadata: r.metadata,
    })),
    existingActualEntries: existingActualRows.map((r) => ({
      platformCode: r.platformCode,
      payoutDate: String(r.payoutDate).slice(0, 10),
      expectedAmount: Number(r.expectedAmount ?? 0),
    })),
  })

  const upsertResult = await upsertSettlementCalendarEntries({
    workspaceUserId,
    items: projectedEntries,
    dryRun,
  })

  const projectedTotalKrw = projectedEntries.reduce((sum, item) => sum + item.expectedAmount, 0)

  return {
    ok: true,
    dryRun,
    targetMonth,
    sourceMonth,
    snapshotKey: chosenSnapshot.snapshotKey,
    snapshotTitle: chosenSnapshot.title,
    createdCount: upsertResult.createdCount,
    updatedCount: upsertResult.updatedCount,
    projectedCount: projectedEntries.length,
    projectedTotalKrw: Math.round(projectedTotalKrw),
    skippedPlatforms,
    entries: upsertResult.entries,
  }
}
