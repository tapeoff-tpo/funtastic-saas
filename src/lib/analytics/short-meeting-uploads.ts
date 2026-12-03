import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import type { ShortMeetingRawData, ShortMeetingUploadItem } from './short-meeting-upload-parser'
import type { ShortMeetingData } from './short-meeting'

export type MeetingRound = '1' | '2' | 'legacy' | 'total'
export type UploadRound = 1 | 2 | null
export type ShortMeetingSnapshot = {
  rows: ShortMeetingData['rows']
  sheetStatus: ShortMeetingData['sheetStatus']
  summary: ShortMeetingData['summary']
  capturedAt: string
}

export type ShortMeetingUpload = {
  id: string
  roundNo: UploadRound
  fileName: string
  meetingDate: string
  appliedAt: string
  rowCount: number
  items: ShortMeetingUploadItem[]
  rawData: ShortMeetingRawData | null
  rawAvailable: boolean
  snapshot: ShortMeetingSnapshot | null
}

export type LegacyShortMeetingUpload = Pick<ShortMeetingUpload, 'id' | 'fileName' | 'appliedAt' | 'rowCount'>

export class DuplicateShortMeetingRoundFileError extends Error {
  constructor() {
    super('다른 차수에 이미 반영된 파일입니다. 1차에는 오전 주문, 2차에는 오후 추가 주문 파일을 선택해 주세요.')
    this.name = 'DuplicateShortMeetingRoundFileError'
  }
}

let schemaPromise: Promise<void> | null = null
export function ensureShortMeetingUploadSchema() {
  schemaPromise ??= db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('short_meeting_uploads_schema'))`)
    await tx.execute(sql`CREATE TABLE IF NOT EXISTS short_meeting_uploads (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      applied_by uuid NOT NULL,
      meeting_date date NOT NULL,
      file_name text NOT NULL,
      file_hash text NOT NULL,
      row_count integer NOT NULL,
      items jsonb NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`)
    await tx.execute(sql`ALTER TABLE short_meeting_uploads ADD COLUMN IF NOT EXISTS raw_data jsonb`)
    await tx.execute(sql`ALTER TABLE short_meeting_uploads ADD COLUMN IF NOT EXISTS round_no smallint CHECK (round_no IN (1, 2))`)
    await tx.execute(sql`ALTER TABLE short_meeting_uploads ADD COLUMN IF NOT EXISTS snapshot jsonb`)
    await tx.execute(sql`CREATE INDEX IF NOT EXISTS short_meeting_uploads_user_date_idx ON short_meeting_uploads (user_id, meeting_date, applied_at DESC)`)
    await tx.execute(sql`CREATE INDEX IF NOT EXISTS short_meeting_uploads_user_date_round_idx ON short_meeting_uploads (user_id, meeting_date, round_no, applied_at DESC, id DESC)`)
    await tx.execute(sql`ALTER TABLE short_meeting_uploads ENABLE ROW LEVEL SECURITY`)
  }).catch((error) => { schemaPromise = null; throw error })
  return schemaPromise
}

export async function getLatestShortMeetingUpload(userId: string, meetingDate: string, options?: { round?: UploadRound; includeRaw?: boolean; uploadId?: string }): Promise<ShortMeetingUpload | null> {
  await ensureShortMeetingUploadSchema()
  const round = options?.round ?? null
  if (options?.uploadId !== undefined && (round !== null || !isUploadId(options.uploadId))) {
    throw new Error('올바른 미분류 주문서 기록을 선택해 주세요.')
  }
  const rawData = options?.includeRaw ? sql`raw_data` : sql`NULL::jsonb`
  const uploadFilter = options?.uploadId ? sql`AND id = ${options.uploadId}::uuid` : sql``
  const result = await db.execute<ShortMeetingUpload>(sql`
    SELECT id, round_no AS "roundNo", file_name AS "fileName", meeting_date::text AS "meetingDate", applied_at::text AS "appliedAt",
           row_count AS "rowCount", items, snapshot, ${rawData} AS "rawData", (raw_data IS NOT NULL) AS "rawAvailable"
    FROM short_meeting_uploads
    WHERE user_id = ${userId}::uuid AND meeting_date = ${meetingDate}::date
      AND round_no IS NOT DISTINCT FROM ${round}::smallint ${uploadFilter}
    ORDER BY applied_at DESC, id DESC LIMIT 1
  `)
  return resultRows(result)[0] ?? null
}

/** Existing uploads predate round selection; retain and show each one without assigning a round. */
export async function listLegacyShortMeetingUploads(userId: string, meetingDate: string): Promise<LegacyShortMeetingUpload[]> {
  await ensureShortMeetingUploadSchema()
  const result = await db.execute<LegacyShortMeetingUpload>(sql`
    SELECT id, file_name AS "fileName", applied_at::text AS "appliedAt", row_count AS "rowCount"
    FROM short_meeting_uploads
    WHERE user_id = ${userId}::uuid AND meeting_date = ${meetingDate}::date AND round_no IS NULL
    ORDER BY applied_at DESC, id DESC
  `)
  return resultRows(result)
}

/** Return each round's latest upload from the same workspace/date query; legacy rows remain separate. */
export async function getShortMeetingRoundUploads(userId: string, meetingDate: string): Promise<{
  first: ShortMeetingUpload | null; second: ShortMeetingUpload | null; legacy: ShortMeetingUpload | null
}> {
  await ensureShortMeetingUploadSchema()
  const result = await db.execute<ShortMeetingUpload>(sql`
    SELECT DISTINCT ON (round_no) id, round_no AS "roundNo", file_name AS "fileName",
      meeting_date::text AS "meetingDate", applied_at::text AS "appliedAt", row_count AS "rowCount",
      items, snapshot, NULL::jsonb AS "rawData", (raw_data IS NOT NULL) AS "rawAvailable"
    FROM short_meeting_uploads
    WHERE user_id = ${userId}::uuid AND meeting_date = ${meetingDate}::date
    ORDER BY round_no, applied_at DESC, id DESC
  `)
  const uploads = resultRows(result)
  return {
    first: uploads.find((upload) => upload.roundNo === 1) ?? null,
    second: uploads.find((upload) => upload.roundNo === 2) ?? null,
    legacy: uploads.find((upload) => upload.roundNo === null) ?? null,
  }
}

export async function saveShortMeetingUpload(input: {
  userId: string; actorId: string; meetingDate: string; fileName: string; buffer: Buffer;
  round: 1 | 2; rowCount: number; items: ShortMeetingUploadItem[]; rawData: ShortMeetingRawData; snapshot: ShortMeetingSnapshot
}) {
  await ensureShortMeetingUploadSchema()
  const hash = createHash('sha256').update(input.buffer).digest('hex')
  const otherRound = input.round === 1 ? 2 : 1
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('short_meeting_round_upload'), hashtext(${`${input.userId}:${input.meetingDate}`}))`)
    const otherResult = await tx.execute<{ fileHash: string }>(sql`
      SELECT file_hash AS "fileHash" FROM short_meeting_uploads
      WHERE user_id = ${input.userId}::uuid AND meeting_date = ${input.meetingDate}::date AND round_no = ${otherRound}::smallint
      ORDER BY applied_at DESC, id DESC LIMIT 1
    `)
    if (resultRows(otherResult)[0]?.fileHash === hash) throw new DuplicateShortMeetingRoundFileError()
    await tx.execute(sql`INSERT INTO short_meeting_uploads
      (user_id, applied_by, meeting_date, file_name, file_hash, row_count, items, raw_data, round_no, snapshot)
      VALUES (${input.userId}::uuid, ${input.actorId}::uuid, ${input.meetingDate}::date,
        ${input.fileName.slice(0, 255)}, ${hash}, ${input.rowCount}, ${JSON.stringify(input.items)}::jsonb, ${JSON.stringify(input.rawData)}::jsonb,
        ${input.round}, ${JSON.stringify(input.snapshot)}::jsonb)`)
  })
}

export function isUploadId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}

export function isMeetingDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value
}

export function todayInSeoul(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

function resultRows<T>(result: T[] | { rows?: T[] }): T[] {
  return Array.isArray(result) ? result : result.rows ?? []
}
