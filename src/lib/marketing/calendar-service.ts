import { and, asc, eq, gte, inArray, lte } from 'drizzle-orm'
import { db } from '@/lib/db'
import { marketingCalendarEvents } from '@/lib/db/schema'
import {
  getMonthDateBounds,
  getStatusStyle,
  inferChannelCode,
  isValidYearMonth,
  isValidYmd,
  normalizeMarketingStatus,
  summarizeMarketingCalendarEvents,
  type MarketingCalendarEventDto,
  type MarketingCalendarSummary,
} from './calendar-types'

type DbRow = typeof marketingCalendarEvents.$inferSelect

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface ListMarketingCalendarFilters {
  month?: string | null
  from?: string | null
  to?: string | null
  channel?: string | null
  status?: string | null
  externalKey?: string | null
  q?: string | null
}

export interface MarketingCalendarUpsertInput {
  externalKey: string | null
  title: string
  channel: string
  channelCode: string
  eventType: string
  startDate: string
  endDate: string
  status: string
  sellerBurdenText: string | null
  marginGuardrailText: string | null
  participatingSkuCount: number | null
  participatingSkusSummary: string | null
  externalEventId: string | null
  description: string | null
  metadata: Record<string, unknown>
  createdBy: string | null
}

export interface MarketingCalendarPatchFields {
  externalKey?: string | null
  title?: string
  channel?: string
  channelCode?: string
  eventType?: string
  startDate?: string
  endDate?: string
  status?: string
  sellerBurdenText?: string | null
  marginGuardrailText?: string | null
  participatingSkuCount?: number | null
  participatingSkusSummary?: string | null
  externalEventId?: string | null
  description?: string | null
  metadata?: Record<string, unknown>
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function readOptionalString(record: Record<string, unknown>, ...keys: string[]): string | null | undefined {
  for (const key of keys) {
    if (Object.hasOwn(record, key)) {
      const val = record[key]
      if (val === null) return null
      if (typeof val === 'string') {
        const trimmed = val.trim()
        return trimmed.length > 0 ? trimmed : null
      }
      if (typeof val === 'number' && Number.isFinite(val)) {
        return String(val)
      }
      return null
    }
  }
  return undefined
}

function readSkusSummary(
  record: Record<string, unknown>,
  ...keys: string[]
): { summary: string | null | undefined; skuList?: string[] } {
  for (const key of keys) {
    if (Object.hasOwn(record, key)) {
      const val = record[key]
      if (val === null) return { summary: null }
      if (typeof val === 'string') {
        const trimmed = val.trim()
        return { summary: trimmed.length > 0 ? trimmed : null }
      }
      if (Array.isArray(val)) {
        const cleaned = val
          .map((item) => (typeof item === 'string' || typeof item === 'number' ? String(item).trim() : ''))
          .filter(Boolean)
        return {
          summary: cleaned.length > 0 ? cleaned.join(', ') : null,
          skuList: cleaned,
        }
      }
      return { summary: null }
    }
  }
  return { summary: undefined }
}

function readOptionalInt(
  record: Record<string, unknown>,
  ...keys: string[]
): { provided: boolean; value: number | null; error?: string } {
  for (const key of keys) {
    if (Object.hasOwn(record, key)) {
      const val = record[key]
      if (val === null || val === '') return { provided: true, value: null }
      const num = typeof val === 'number' ? val : Number(String(val).trim())
      if (!Number.isFinite(num) || num < 0 || !Number.isInteger(num)) {
        return { provided: true, value: null, error: `${key}는 0 이상의 정수여야 합니다.` }
      }
      return { provided: true, value: num }
    }
  }
  return { provided: false, value: null }
}

function readMetadata(record: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!Object.hasOwn(record, 'metadata')) return undefined
  const val = record.metadata
  if (val === null) return {}
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return val as Record<string, unknown>
  }
  return undefined
}

export function rowToDto(row: DbRow): MarketingCalendarEventDto {
  const status = normalizeMarketingStatus(row.status)
  return {
    id: row.id,
    externalKey: row.externalKey ?? null,
    title: row.title,
    channel: row.channel,
    channelCode: row.channelCode || inferChannelCode(row.channel),
    eventType: row.eventType,
    startDate: row.startDate,
    endDate: row.endDate,
    status,
    statusLabel: getStatusStyle(status).label,
    sellerBurdenText: row.sellerBurdenText ?? null,
    marginGuardrailText: row.marginGuardrailText ?? null,
    participatingSkuCount: row.participatingSkuCount ?? null,
    participatingSkusSummary: row.participatingSkusSummary ?? null,
    externalEventId: row.externalEventId ?? null,
    description: row.description ?? null,
    metadata: (row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
      ? row.metadata
      : {}) as Record<string, unknown>,
    createdBy: row.createdBy ?? null,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
  }
}

export function parseUpsertItem(
  raw: unknown,
  indexLabel: string,
  defaultActor?: string | null,
): { ok: true; item: MarketingCalendarUpsertInput } | { ok: false; error: string } {
  const record = asRecord(raw)
  if (!record) {
    return { ok: false, error: `${indexLabel}: 객체 형식의 일정 데이터가 필요합니다.` }
  }

  const title = readOptionalString(record, 'title')
  if (!title) {
    return { ok: false, error: `${indexLabel}: title(행사 제목)은 필수입니다.` }
  }

  const channel = readOptionalString(record, 'channel')
  if (!channel) {
    return { ok: false, error: `${indexLabel}: channel(채널명)은 필수입니다.` }
  }

  const startDate = readOptionalString(record, 'startDate', 'start_date')
  if (!startDate || !isValidYmd(startDate)) {
    return { ok: false, error: `${indexLabel}: startDate는 YYYY-MM-DD 형식이어야 합니다.` }
  }

  const endDate = readOptionalString(record, 'endDate', 'end_date') ?? startDate
  if (!isValidYmd(endDate)) {
    return { ok: false, error: `${indexLabel}: endDate는 YYYY-MM-DD 형식이어야 합니다.` }
  }
  if (endDate < startDate) {
    return { ok: false, error: `${indexLabel}: endDate(${endDate})는 startDate(${startDate})보다 빠를 수 없습니다.` }
  }

  const skuCountRes = readOptionalInt(record, 'participatingSkuCount', 'participating_sku_count')
  if (skuCountRes.error) {
    return { ok: false, error: `${indexLabel}: ${skuCountRes.error}` }
  }

  const explicitChannelCode = readOptionalString(record, 'channelCode', 'channel_code')
  const channelCode = inferChannelCode(channel, explicitChannelCode)
  const eventType = readOptionalString(record, 'eventType', 'event_type') ?? '기획전'
  const rawStatus = readOptionalString(record, 'status') ?? 'scheduled'
  const status = normalizeMarketingStatus(rawStatus)
  const externalKey = readOptionalString(record, 'externalKey', 'external_key') ?? null
  const sellerBurdenText = readOptionalString(record, 'sellerBurdenText', 'seller_burden_text') ?? null
  const marginGuardrailText = readOptionalString(record, 'marginGuardrailText', 'margin_guardrail_text') ?? null
  const skusRes = readSkusSummary(record, 'participatingSkusSummary', 'participating_skus_summary', 'participatingSkus')
  const externalEventId = readOptionalString(record, 'externalEventId', 'external_event_id') ?? null
  const description = readOptionalString(record, 'description') ?? null
  const createdBy = readOptionalString(record, 'createdBy', 'created_by') ?? defaultActor ?? null

  const baseMeta = readMetadata(record) ?? {}
  const metadata: Record<string, unknown> = skusRes.skuList
    ? { ...baseMeta, participatingSkus: skusRes.skuList }
    : baseMeta

  return {
    ok: true,
    item: {
      externalKey,
      title,
      channel,
      channelCode,
      eventType,
      startDate,
      endDate,
      status,
      sellerBurdenText,
      marginGuardrailText,
      participatingSkuCount: skuCountRes.provided
        ? skuCountRes.value
        : (skusRes.skuList ? skusRes.skuList.length : null),
      participatingSkusSummary: skusRes.summary ?? null,
      externalEventId,
      description,
      metadata,
      createdBy,
    },
  }
}

export function parsePostPayload(
  rawBody: unknown,
  defaultDryRun: boolean,
  defaultActor?: string | null,
):
  | { ok: true; dryRun: boolean; items: MarketingCalendarUpsertInput[] }
  | { ok: false; error: string } {
  const record = asRecord(rawBody)
  if (!record) {
    return { ok: false, error: 'JSON 본문은 객체 형식이어야 합니다.' }
  }

  const dryRun =
    typeof record.dryRun === 'boolean'
      ? record.dryRun
      : typeof record.dry_run === 'boolean'
        ? record.dry_run
        : defaultDryRun

  const listCandidate = Array.isArray(record.items)
    ? record.items
    : Array.isArray(record.events)
      ? record.events
      : null

  if (listCandidate) {
    if (listCandidate.length === 0) {
      return { ok: false, error: 'items/events 배열에 최소 1건 이상의 일정이 필요합니다.' }
    }
    const items: MarketingCalendarUpsertInput[] = []
    for (let i = 0; i < listCandidate.length; i++) {
      const parsed = parseUpsertItem(listCandidate[i], `items[${i}]`, defaultActor)
      if (!parsed.ok) return parsed
      items.push(parsed.item)
    }
    return { ok: true, dryRun, items }
  }

  const single = parseUpsertItem(record, 'event', defaultActor)
  if (!single.ok) return single
  return { ok: true, dryRun, items: [single.item] }
}

export function parsePatchPayload(
  rawBody: unknown,
  queryTarget: { id?: string | null; externalKey?: string | null },
  defaultDryRun: boolean,
):
  | {
      ok: true
      dryRun: boolean
      id: string | null
      externalKey: string | null
      patch: MarketingCalendarPatchFields
    }
  | { ok: false; error: string } {
  const record = asRecord(rawBody)
  if (!record) {
    return { ok: false, error: 'JSON 본문은 객체 형식이어야 합니다.' }
  }

  const dryRun =
    typeof record.dryRun === 'boolean'
      ? record.dryRun
      : typeof record.dry_run === 'boolean'
        ? record.dry_run
        : defaultDryRun

  const id = readOptionalString(record, 'id') ?? queryTarget.id?.trim() ?? null
  const externalKey =
    readOptionalString(record, 'externalKey', 'external_key')
    ?? queryTarget.externalKey?.trim()
    ?? null

  if (!id && !externalKey) {
    return { ok: false, error: '수정할 대상을 지정하려면 id 또는 externalKey가 필요합니다.' }
  }
  if (id && !UUID_REGEX.test(id)) {
    return { ok: false, error: '유효한 UUID 형식의 id가 아닙니다.' }
  }

  const patch: MarketingCalendarPatchFields = {}

  const title = readOptionalString(record, 'title')
  if (title !== undefined) {
    if (!title) return { ok: false, error: 'title은 비워둘 수 없습니다.' }
    patch.title = title
  }

  const channel = readOptionalString(record, 'channel')
  if (channel !== undefined) {
    if (!channel) return { ok: false, error: 'channel은 비워둘 수 없습니다.' }
    patch.channel = channel
  }

  const explicitChannelCode = readOptionalString(record, 'channelCode', 'channel_code')
  if (explicitChannelCode !== undefined) {
    patch.channelCode = inferChannelCode(channel ?? '', explicitChannelCode)
  } else if (channel !== undefined) {
    patch.channelCode = inferChannelCode(channel)
  }

  const eventType = readOptionalString(record, 'eventType', 'event_type')
  if (eventType !== undefined) {
    if (!eventType) return { ok: false, error: 'eventType은 비워둘 수 없습니다.' }
    patch.eventType = eventType
  }

  const startDate = readOptionalString(record, 'startDate', 'start_date')
  if (startDate !== undefined) {
    if (!startDate || !isValidYmd(startDate)) {
      return { ok: false, error: 'startDate는 YYYY-MM-DD 형식이어야 합니다.' }
    }
    patch.startDate = startDate
  }

  const endDate = readOptionalString(record, 'endDate', 'end_date')
  if (endDate !== undefined) {
    if (!endDate || !isValidYmd(endDate)) {
      return { ok: false, error: 'endDate는 YYYY-MM-DD 형식이어야 합니다.' }
    }
    patch.endDate = endDate
  }

  const status = readOptionalString(record, 'status')
  if (status !== undefined) {
    if (!status) return { ok: false, error: 'status는 비워둘 수 없습니다.' }
    patch.status = normalizeMarketingStatus(status)
  }

  const sellerBurdenText = readOptionalString(record, 'sellerBurdenText', 'seller_burden_text')
  if (sellerBurdenText !== undefined) {
    patch.sellerBurdenText = sellerBurdenText
  }

  const marginGuardrailText = readOptionalString(record, 'marginGuardrailText', 'margin_guardrail_text')
  if (marginGuardrailText !== undefined) {
    patch.marginGuardrailText = marginGuardrailText
  }

  const skuCountRes = readOptionalInt(record, 'participatingSkuCount', 'participating_sku_count')
  if (skuCountRes.error) {
    return { ok: false, error: skuCountRes.error }
  }
  if (skuCountRes.provided) {
    patch.participatingSkuCount = skuCountRes.value
  }

  const skusRes = readSkusSummary(record, 'participatingSkusSummary', 'participating_skus_summary', 'participatingSkus')
  if (skusRes.summary !== undefined) {
    patch.participatingSkusSummary = skusRes.summary
  }

  const externalEventId = readOptionalString(record, 'externalEventId', 'external_event_id')
  if (externalEventId !== undefined) {
    patch.externalEventId = externalEventId
  }

  const description = readOptionalString(record, 'description')
  if (description !== undefined) {
    patch.description = description
  }

  const meta = readMetadata(record)
  if (meta !== undefined) {
    patch.metadata = skusRes.skuList ? { ...meta, participatingSkus: skusRes.skuList } : meta
  } else if (skusRes.skuList) {
    patch.metadata = { participatingSkus: skusRes.skuList }
  }

  if (Object.keys(patch).length === 0) {
    return { ok: false, error: '수정할 필드가 하나 이상 필요합니다.' }
  }

  return { ok: true, dryRun, id, externalKey, patch }
}

export async function listMarketingCalendarEvents(
  workspaceUserId: string,
  filters: ListMarketingCalendarFilters = {},
): Promise<{ events: MarketingCalendarEventDto[]; summary: MarketingCalendarSummary }> {
  const conditions = [eq(marketingCalendarEvents.userId, workspaceUserId)]

  const month = filters.month?.trim() || null
  let from = filters.from?.trim() || null
  let to = filters.to?.trim() || null

  if (month && isValidYearMonth(month)) {
    const bounds = getMonthDateBounds(month)
    from = from && isValidYmd(from) ? from : bounds.start
    to = to && isValidYmd(to) ? to : bounds.end
  }

  if (from && isValidYmd(from)) {
    conditions.push(gte(marketingCalendarEvents.endDate, from))
  }
  if (to && isValidYmd(to)) {
    conditions.push(lte(marketingCalendarEvents.startDate, to))
  }
  if (filters.externalKey?.trim()) {
    conditions.push(eq(marketingCalendarEvents.externalKey, filters.externalKey.trim()))
  }

  const rows = await db
    .select()
    .from(marketingCalendarEvents)
    .where(and(...conditions))
    .orderBy(
      asc(marketingCalendarEvents.startDate),
      asc(marketingCalendarEvents.endDate),
      asc(marketingCalendarEvents.createdAt),
    )

  let events = rows.map(rowToDto)

  const channelFilter = filters.channel?.trim().toLowerCase()
  if (channelFilter && channelFilter !== 'all') {
    events = events.filter(
      (ev) =>
        ev.channelCode.toLowerCase() === channelFilter
        || ev.channel.toLowerCase().includes(channelFilter),
    )
  }

  const statusFilter = filters.status?.trim()
  if (statusFilter && statusFilter.toLowerCase() !== 'all') {
    const normalizedFilter = normalizeMarketingStatus(statusFilter).toLowerCase()
    events = events.filter(
      (ev) =>
        ev.status.toLowerCase() === normalizedFilter
        || ev.statusLabel.toLowerCase() === statusFilter.toLowerCase(),
    )
  }

  const q = filters.q?.trim().toLowerCase()
  if (q) {
    events = events.filter((ev) =>
      [
        ev.title,
        ev.channel,
        ev.channelCode,
        ev.eventType,
        ev.status,
        ev.statusLabel,
        ev.sellerBurdenText ?? '',
        ev.marginGuardrailText ?? '',
        ev.participatingSkusSummary ?? '',
        ev.externalEventId ?? '',
        ev.externalKey ?? '',
        ev.description ?? '',
      ]
        .join(' ')
        .toLowerCase()
        .includes(q),
    )
  }

  return {
    events,
    summary: summarizeMarketingCalendarEvents(events),
  }
}

export async function upsertMarketingCalendarEvents(params: {
  workspaceUserId: string
  items: MarketingCalendarUpsertInput[]
  dryRun: boolean
}): Promise<{
  ok: true
  dryRun: boolean
  createdCount: number
  updatedCount: number
  totalProcessed: number
  events: MarketingCalendarEventDto[]
}> {
  const { workspaceUserId, items, dryRun } = params

  // Deduplicate incoming externalKeys within the same payload (last write wins)
  const dedupedItems: MarketingCalendarUpsertInput[] = []
  const seenExternalKeyIdx = new Map<string, number>()
  for (const item of items) {
    if (item.externalKey) {
      const existingIdx = seenExternalKeyIdx.get(item.externalKey)
      if (existingIdx !== undefined) {
        dedupedItems[existingIdx] = item
      } else {
        seenExternalKeyIdx.set(item.externalKey, dedupedItems.length)
        dedupedItems.push(item)
      }
    } else {
      dedupedItems.push(item)
    }
  }

  const keysToCheck = dedupedItems
    .map((item) => item.externalKey)
    .filter((k): k is string => Boolean(k))

  const existingByKey = new Map<string, DbRow>()
  if (keysToCheck.length > 0) {
    const existingRows = await db
      .select()
      .from(marketingCalendarEvents)
      .where(
        and(
          eq(marketingCalendarEvents.userId, workspaceUserId),
          inArray(marketingCalendarEvents.externalKey, keysToCheck),
        ),
      )
    for (const row of existingRows) {
      if (row.externalKey) {
        existingByKey.set(row.externalKey, row)
      }
    }
  }

  let createdCount = 0
  let updatedCount = 0
  const resultEvents: MarketingCalendarEventDto[] = []
  const nowIso = new Date().toISOString()

  if (dryRun) {
    for (const item of dedupedItems) {
      const existing = item.externalKey ? existingByKey.get(item.externalKey) : undefined
      if (existing) {
        updatedCount += 1
        resultEvents.push({
          ...rowToDto(existing),
          title: item.title,
          channel: item.channel,
          channelCode: item.channelCode,
          eventType: item.eventType,
          startDate: item.startDate,
          endDate: item.endDate,
          status: item.status,
          statusLabel: getStatusStyle(item.status).label,
          sellerBurdenText: item.sellerBurdenText,
          marginGuardrailText: item.marginGuardrailText,
          participatingSkuCount: item.participatingSkuCount,
          participatingSkusSummary: item.participatingSkusSummary,
          externalEventId: item.externalEventId,
          description: item.description,
          metadata: item.metadata,
          updatedAt: nowIso,
        })
      } else {
        createdCount += 1
        resultEvents.push({
          id: 'dry-run-preview',
          externalKey: item.externalKey,
          title: item.title,
          channel: item.channel,
          channelCode: item.channelCode,
          eventType: item.eventType,
          startDate: item.startDate,
          endDate: item.endDate,
          status: item.status,
          statusLabel: getStatusStyle(item.status).label,
          sellerBurdenText: item.sellerBurdenText,
          marginGuardrailText: item.marginGuardrailText,
          participatingSkuCount: item.participatingSkuCount,
          participatingSkusSummary: item.participatingSkusSummary,
          externalEventId: item.externalEventId,
          description: item.description,
          metadata: item.metadata,
          createdBy: item.createdBy,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
      }
    }

    return {
      ok: true,
      dryRun: true,
      createdCount,
      updatedCount,
      totalProcessed: dedupedItems.length,
      events: resultEvents,
    }
  }

  for (const item of dedupedItems) {
    const existing = item.externalKey ? existingByKey.get(item.externalKey) : undefined
    if (existing) {
      const [updated] = await db
        .update(marketingCalendarEvents)
        .set({
          title: item.title,
          channel: item.channel,
          channelCode: item.channelCode,
          eventType: item.eventType,
          startDate: item.startDate,
          endDate: item.endDate,
          status: item.status,
          sellerBurdenText: item.sellerBurdenText,
          marginGuardrailText: item.marginGuardrailText,
          participatingSkuCount: item.participatingSkuCount,
          participatingSkusSummary: item.participatingSkusSummary,
          externalEventId: item.externalEventId,
          description: item.description,
          metadata: {
            ...(existing.metadata ?? {}),
            ...item.metadata,
          },
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(marketingCalendarEvents.userId, workspaceUserId),
            eq(marketingCalendarEvents.id, existing.id),
          ),
        )
        .returning()

      if (updated) {
        updatedCount += 1
        resultEvents.push(rowToDto(updated))
      }
    } else {
      const [inserted] = await db
        .insert(marketingCalendarEvents)
        .values({
          userId: workspaceUserId,
          externalKey: item.externalKey,
          title: item.title,
          channel: item.channel,
          channelCode: item.channelCode,
          eventType: item.eventType,
          startDate: item.startDate,
          endDate: item.endDate,
          status: item.status,
          sellerBurdenText: item.sellerBurdenText,
          marginGuardrailText: item.marginGuardrailText,
          participatingSkuCount: item.participatingSkuCount,
          participatingSkusSummary: item.participatingSkusSummary,
          externalEventId: item.externalEventId,
          description: item.description,
          metadata: item.metadata,
          createdBy: item.createdBy,
        })
        .returning()

      if (inserted) {
        createdCount += 1
        resultEvents.push(rowToDto(inserted))
      }
    }
  }

  return {
    ok: true,
    dryRun: false,
    createdCount,
    updatedCount,
    totalProcessed: resultEvents.length,
    events: resultEvents,
  }
}

async function findExistingEvent(
  workspaceUserId: string,
  target: { id?: string | null; externalKey?: string | null },
): Promise<DbRow | null> {
  if (target.id) {
    const [byId] = await db
      .select()
      .from(marketingCalendarEvents)
      .where(
        and(
          eq(marketingCalendarEvents.userId, workspaceUserId),
          eq(marketingCalendarEvents.id, target.id),
        ),
      )
      .limit(1)
    if (byId) return byId
  }

  if (target.externalKey) {
    const [byKey] = await db
      .select()
      .from(marketingCalendarEvents)
      .where(
        and(
          eq(marketingCalendarEvents.userId, workspaceUserId),
          eq(marketingCalendarEvents.externalKey, target.externalKey),
        ),
      )
      .limit(1)
    if (byKey) return byKey
  }

  return null
}

export async function patchMarketingCalendarEvent(params: {
  workspaceUserId: string
  id: string | null
  externalKey: string | null
  patch: MarketingCalendarPatchFields
  dryRun: boolean
}): Promise<
  | { ok: true; dryRun: boolean; updated: boolean; event: MarketingCalendarEventDto }
  | { ok: false; status: 400 | 404; error: string }
> {
  const { workspaceUserId, id, externalKey, patch, dryRun } = params
  const existing = await findExistingEvent(workspaceUserId, { id, externalKey })
  if (!existing) {
    return {
      ok: false,
      status: 404,
      error: '수정할 마케팅 일정을 찾을 수 없습니다.',
    }
  }

  const nextStartDate = patch.startDate ?? existing.startDate
  const nextEndDate = patch.endDate ?? existing.endDate
  if (nextEndDate < nextStartDate) {
    return {
      ok: false,
      status: 400,
      error: `endDate(${nextEndDate})는 startDate(${nextStartDate})보다 빠를 수 없습니다.`,
    }
  }

  const mergedMetadata = patch.metadata
    ? { ...(existing.metadata ?? {}), ...patch.metadata }
    : existing.metadata ?? {}

  if (dryRun) {
    const previewDto: MarketingCalendarEventDto = {
      ...rowToDto(existing),
      title: patch.title ?? existing.title,
      channel: patch.channel ?? existing.channel,
      channelCode: patch.channelCode ?? existing.channelCode,
      eventType: patch.eventType ?? existing.eventType,
      startDate: nextStartDate,
      endDate: nextEndDate,
      status: patch.status ?? normalizeMarketingStatus(existing.status),
      statusLabel: getStatusStyle(patch.status ?? existing.status).label,
      sellerBurdenText:
        patch.sellerBurdenText !== undefined ? patch.sellerBurdenText : existing.sellerBurdenText,
      marginGuardrailText:
        patch.marginGuardrailText !== undefined
          ? patch.marginGuardrailText
          : existing.marginGuardrailText,
      participatingSkuCount:
        patch.participatingSkuCount !== undefined
          ? patch.participatingSkuCount
          : existing.participatingSkuCount,
      participatingSkusSummary:
        patch.participatingSkusSummary !== undefined
          ? patch.participatingSkusSummary
          : existing.participatingSkusSummary,
      externalEventId:
        patch.externalEventId !== undefined ? patch.externalEventId : existing.externalEventId,
      description: patch.description !== undefined ? patch.description : existing.description,
      metadata: mergedMetadata,
      updatedAt: new Date().toISOString(),
    }

    return { ok: true, dryRun: true, updated: false, event: previewDto }
  }

  const updateValues: Partial<typeof marketingCalendarEvents.$inferInsert> = {
    updatedAt: new Date(),
  }
  if (patch.title !== undefined) updateValues.title = patch.title
  if (patch.channel !== undefined) updateValues.channel = patch.channel
  if (patch.channelCode !== undefined) updateValues.channelCode = patch.channelCode
  if (patch.eventType !== undefined) updateValues.eventType = patch.eventType
  if (patch.startDate !== undefined) updateValues.startDate = patch.startDate
  if (patch.endDate !== undefined) updateValues.endDate = patch.endDate
  if (patch.status !== undefined) updateValues.status = patch.status
  if (patch.sellerBurdenText !== undefined) updateValues.sellerBurdenText = patch.sellerBurdenText
  if (patch.marginGuardrailText !== undefined) {
    updateValues.marginGuardrailText = patch.marginGuardrailText
  }
  if (patch.participatingSkuCount !== undefined) {
    updateValues.participatingSkuCount = patch.participatingSkuCount
  }
  if (patch.participatingSkusSummary !== undefined) {
    updateValues.participatingSkusSummary = patch.participatingSkusSummary
  }
  if (patch.externalEventId !== undefined) updateValues.externalEventId = patch.externalEventId
  if (patch.description !== undefined) updateValues.description = patch.description
  if (patch.metadata !== undefined) updateValues.metadata = mergedMetadata

  const [updated] = await db
    .update(marketingCalendarEvents)
    .set(updateValues)
    .where(
      and(
        eq(marketingCalendarEvents.userId, workspaceUserId),
        eq(marketingCalendarEvents.id, existing.id),
      ),
    )
    .returning()

  return {
    ok: true,
    dryRun: false,
    updated: true,
    event: rowToDto(updated ?? existing),
  }
}

export async function deleteMarketingCalendarEvent(params: {
  workspaceUserId: string
  id: string | null
  externalKey: string | null
  dryRun: boolean
}): Promise<
  | { ok: true; dryRun: boolean; deleted: boolean; event: MarketingCalendarEventDto }
  | { ok: false; status: 400 | 404; error: string }
> {
  const { workspaceUserId, id, externalKey, dryRun } = params
  if (!id && !externalKey) {
    return {
      ok: false,
      status: 400,
      error: '삭제할 대상을 지정하려면 id 또는 externalKey가 필요합니다.',
    }
  }
  if (id && !UUID_REGEX.test(id)) {
    return {
      ok: false,
      status: 400,
      error: '유효한 UUID 형식의 id가 아닙니다.',
    }
  }

  const existing = await findExistingEvent(workspaceUserId, { id, externalKey })
  if (!existing) {
    return {
      ok: false,
      status: 404,
      error: '삭제할 마케팅 일정을 찾을 수 없습니다.',
    }
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      deleted: false,
      event: rowToDto(existing),
    }
  }

  const [deleted] = await db
    .delete(marketingCalendarEvents)
    .where(
      and(
        eq(marketingCalendarEvents.userId, workspaceUserId),
        eq(marketingCalendarEvents.id, existing.id),
      ),
    )
    .returning()

  return {
    ok: true,
    dryRun: false,
    deleted: true,
    event: rowToDto(deleted ?? existing),
  }
}
