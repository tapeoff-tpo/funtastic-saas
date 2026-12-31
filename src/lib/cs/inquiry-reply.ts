export const INQUIRY_REPLY_STATES = [
  'pending',
  'drafted',
  'approved',
  'processing',
  'completed',
  'failed',
  'held',
] as const

export type InquiryReplyState = (typeof INQUIRY_REPLY_STATES)[number]

export const INQUIRY_REPLY_STATE_LABELS: Record<InquiryReplyState, string> = {
  pending: '미답변',
  drafted: '초안 준비',
  approved: '등록대기',
  processing: '처리중',
  completed: '등록완료',
  failed: '등록실패',
  held: '보류',
}

export const INQUIRY_AUTHOR_TYPES = ['manual', 'bot', 'external'] as const
export type InquiryAuthorType = (typeof INQUIRY_AUTHOR_TYPES)[number]

export const INQUIRY_COMPLETION_SOURCES = ['external', 'bot'] as const
export type InquiryCompletionSource = (typeof INQUIRY_COMPLETION_SOURCES)[number]

export const INQUIRY_REPLY_EVENT_TYPES = [
  'draft_saved',
  'bot_draft_saved',
  'approved',
  'approval_cancelled',
  'returned_to_draft',
  'held',
  'external_completed',
  'processing_started',
  'lease_expired_reclaimed',
  'completed',
  'failed',
] as const
export type InquiryReplyEventType = (typeof INQUIRY_REPLY_EVENT_TYPES)[number]

export const ACTIVE_INQUIRY_SUMMARY_BUCKETS = [
  { key: 'unanswered', label: '미답변', states: ['pending', 'drafted'] as const },
  { key: 'queued_processing', label: '등록대기·처리중', states: ['approved', 'processing'] as const },
  { key: 'failed_held', label: '보류·실패', states: ['held', 'failed'] as const },
] as const

export const INQUIRY_SUMMARY_BUCKETS = [
  ...ACTIVE_INQUIRY_SUMMARY_BUCKETS,
  { key: 'completed', label: '등록완료', states: ['completed'] as const },
] as const

export type InquirySummaryBucketKey = (typeof INQUIRY_SUMMARY_BUCKETS)[number]['key']

export const COMPLETED_INQUIRY_RAW_STATUSES = [
  'answered',
  'completed',
  'closed',
  'resolved',
  'done',
  'replied',
  '답변완료',
  '처리완료',
  '종결',
  '종료',
  '완료',
] as const

const COMPLETED_INQUIRY_RAW_STATUS_SET = new Set<string>(COMPLETED_INQUIRY_RAW_STATUSES)

const RAW_COMPLETED_STATUS_KEYS = [
  'originalStatus',
  'original_status',
  'answerStatus',
  'answer_status',
  'replyStatus',
  'reply_status',
  'status',
  'state',
] as const

const RAW_COMPLETED_BOOLEAN_KEYS = [
  'isAnswered',
  'is_answered',
  'answered',
  'closed',
  'completed',
] as const

export function isRawInquiryDataCompleted(
  rawData: Record<string, unknown> | null | undefined,
): boolean {
  if (!rawData || typeof rawData !== 'object') return false

  for (const answerKey of ['answer', 'reply'] as const) {
    const val = rawData[answerKey]
    if (typeof val === 'string' && val.trim().length > 0) {
      return true
    }
  }

  for (const boolKey of RAW_COMPLETED_BOOLEAN_KEYS) {
    const val = rawData[boolKey]
    if (val === true || val === 1) return true
    if (typeof val === 'string') {
      const normalized = val.trim().toLowerCase()
      if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'y') {
        return true
      }
    }
  }

  for (const statusKey of RAW_COMPLETED_STATUS_KEYS) {
    const val = rawData[statusKey]
    if (typeof val === 'string') {
      const normalized = val.trim().toLowerCase()
      if (normalized && COMPLETED_INQUIRY_RAW_STATUS_SET.has(normalized)) {
        return true
      }
    }
  }

  return false
}

export const ACTIVE_INQUIRY_REPLY_STATES: readonly InquiryReplyState[] = [
  'pending',
  'drafted',
  'approved',
  'processing',
  'failed',
  'held',
]

export const INQUIRY_PAGE_SIZE_OPTIONS = [15, 25, 50] as const
export type InquiryPageSizeOption = (typeof INQUIRY_PAGE_SIZE_OPTIONS)[number]
export const DEFAULT_INQUIRY_PAGE_SIZE: InquiryPageSizeOption = 15

export function normalizeInquiryPageSize(raw?: string | number | null): InquiryPageSizeOption {
  const parsed = typeof raw === 'number' ? raw : Number(raw)
  if (parsed === 15 || parsed === 25 || parsed === 50) {
    return parsed
  }
  return DEFAULT_INQUIRY_PAGE_SIZE
}

export type InquiryReplyStatusFilterValue =
  | 'active'
  | 'all'
  | InquirySummaryBucketKey
  | 'pending'
  | 'drafted'
  | 'approved'
  | 'processing'
  | 'failed'
  | 'held'

export function isCompletedInquiryFilter(
  replyStatus?: InquiryReplyStatusFilterValue | string | null,
): boolean {
  return replyStatus === 'completed' || replyStatus === 'all'
}

export const ACTIVE_INQUIRY_STATUS_FILTER_OPTIONS: ReadonlyArray<{
  value: InquiryReplyStatusFilterValue
  label: string
}> = [
  { value: 'active', label: '진행·미답변 (완료 숨김)' },
  { value: 'unanswered', label: '미답변 (미작성+초안)' },
  { value: 'pending', label: '미답변 · 초안 없음' },
  { value: 'drafted', label: '미답변 · 초안 준비' },
  { value: 'queued_processing', label: '등록대기·처리중' },
  { value: 'approved', label: '등록대기' },
  { value: 'processing', label: '처리중' },
  { value: 'failed_held', label: '보류·실패' },
  { value: 'held', label: '보류' },
  { value: 'failed', label: '등록실패' },
]

export const INQUIRY_STATUS_FILTER_OPTIONS: ReadonlyArray<{
  value: InquiryReplyStatusFilterValue
  label: string
}> = [
  ...ACTIVE_INQUIRY_STATUS_FILTER_OPTIONS,
  { value: 'completed', label: '등록완료' },
  { value: 'all', label: '전체 상태 (완료 포함)' },
]

export function normalizeInquiryReplyStatusFilter(
  replyStatus?: string | null,
  legacyStatus?: string | null,
): {
  filterValue: InquiryReplyStatusFilterValue
  states: InquiryReplyState[] | null
} {
  const raw = (replyStatus?.trim() || legacyStatus?.trim() || '').toLowerCase()
  if (!raw || raw === 'active') {
    return { filterValue: 'active', states: [...ACTIVE_INQUIRY_REPLY_STATES] }
  }
  if (raw === 'all') {
    return { filterValue: 'all', states: null }
  }

  switch (raw) {
    case 'unanswered':
    case 'open':
      return { filterValue: 'unanswered', states: ['pending', 'drafted'] }
    case 'pending':
    case 'requested':
      return { filterValue: 'pending', states: ['pending'] }
    case 'drafted':
    case 'draft':
      return { filterValue: 'drafted', states: ['drafted'] }
    case 'queued_processing':
    case 'queued':
    case 'dispatching':
    case 'in_progress':
      return { filterValue: 'queued_processing', states: ['approved', 'processing'] }
    case 'approved':
      return { filterValue: 'approved', states: ['approved'] }
    case 'processing':
      return { filterValue: 'processing', states: ['processing'] }
    case 'completed':
      return { filterValue: 'completed', states: ['completed'] }
    case 'failed_held':
    case 'held_failed':
    case 'attention':
    case 'rejected':
      return { filterValue: 'failed_held', states: ['held', 'failed'] }
    case 'failed':
      return { filterValue: 'failed', states: ['failed'] }
    case 'held':
      return { filterValue: 'held', states: ['held'] }
    default:
      return { filterValue: 'active', states: [...ACTIVE_INQUIRY_REPLY_STATES] }
  }
}

export function stateToSummaryBucket(state: InquiryReplyState): InquirySummaryBucketKey {
  switch (state) {
    case 'pending':
    case 'drafted':
      return 'unanswered'
    case 'approved':
    case 'processing':
      return 'queued_processing'
    case 'completed':
      return 'completed'
    case 'failed':
    case 'held':
      return 'failed_held'
  }
}

export const UNCONFIRMED_PLACEHOLDER_APPROVE_ERROR =
  '답변 본문에 내부 메모([확인 필요])가 남아 있습니다. 제거 후 승인해 주세요.'

export function hasUnconfirmedPlaceholder(text: string): boolean {
  return /\[\s*확인\s*필요/i.test(text)
}

export function extractUnconfirmedPlaceholderReason(text: string): string | null {
  const match = text.match(/\[\s*확인\s*필요(?:\s*[:：-]\s*([^\]\n]+))?\]?/)
  if (!match) return null
  const detail = match[1]?.trim()
  return detail || '초안에 [확인 필요] 표시가 포함되어 있습니다.'
}

const FAILURE_CODE_LABELS: Record<string, string> = {
  AUTH_EXPIRED: '쇼핑몰 로그인 세션이 만료되었습니다.',
  LOGIN_EXPIRED: '쇼핑몰 로그인 세션이 만료되었습니다.',
  SESSION_EXPIRED: '쇼핑몰 로그인 세션이 만료되었습니다.',
  RATE_LIMITED: '쇼핑몰 요청 한도가 일시적으로 초과되었습니다.',
  TIMEOUT: '쇼핑몰 응답 시간이 초과되었습니다.',
  NETWORK_ERROR: '쇼핑몰 연결 중 네트워크 오류가 발생했습니다.',
  INQUIRY_NOT_FOUND: '쇼핑몰에서 해당 문의를 찾을 수 없습니다.',
  ALREADY_ANSWERED: '쇼핑몰에 이미 답변이 등록되어 있습니다.',
  VALIDATION_ERROR: '쇼핑몰 답변 입력 형식 제한에 걸렸습니다.',
  POST_FAILED: '쇼핑몰 답변 등록에 실패했습니다.',
}

export function formatInquiryFailureMessage(
  errorCode?: string | null,
  errorSummary?: string | null,
): string {
  const summary = errorSummary?.trim()
  const code = errorCode?.trim()
  if (summary) return summary
  if (code && FAILURE_CODE_LABELS[code.toUpperCase()]) {
    return FAILURE_CODE_LABELS[code.toUpperCase()]
  }
  if (code) return `쇼핑몰 등록 중 오류가 발생했습니다 (${code}).`
  return '쇼핑몰 답변 등록에 실패했습니다. 내용을 확인한 뒤 다시 승인하거나 보류해 주세요.'
}

export function isInquiryReplyStateLocked(
  state: InquiryReplyState,
  answeredAt?: string | Date | null,
): boolean {
  if (state === 'processing' || state === 'completed') return true
  if (answeredAt) return true
  return false
}

export function isUndefinedInquiryReplyTableError(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const rec = current as { code?: unknown; message?: unknown; cause?: unknown }
    const msg = typeof rec.message === 'string' ? rec.message : ''
    if (
      msg.includes('relation "inquiry_reply_jobs" does not exist')
      || msg.includes('relation "inquiry_reply_events" does not exist')
    ) {
      return true
    }
    if (rec.code === '42P01' && (!msg || msg.includes('inquiry_reply_'))) {
      return true
    }
    current = rec.cause
  }
  return false
}
