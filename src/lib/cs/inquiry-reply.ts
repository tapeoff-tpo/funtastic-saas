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
  drafted: '진행중 · 초안',
  approved: '진행중 · 승인대기',
  processing: '처리중',
  completed: '완료',
  failed: '실패',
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
  'completed',
  'failed',
] as const
export type InquiryReplyEventType = (typeof INQUIRY_REPLY_EVENT_TYPES)[number]

export const INQUIRY_SUMMARY_BUCKETS = [
  { key: 'pending', label: '미답변', states: ['pending'] as const },
  { key: 'in_progress', label: '진행중', states: ['drafted', 'approved'] as const },
  { key: 'processing', label: '처리중', states: ['processing'] as const },
  { key: 'completed', label: '완료', states: ['completed'] as const },
  { key: 'failed_held', label: '실패/보류', states: ['failed', 'held'] as const },
] as const

export type InquirySummaryBucketKey = (typeof INQUIRY_SUMMARY_BUCKETS)[number]['key']

export type InquiryReplyStatusFilterValue =
  | ''
  | InquirySummaryBucketKey
  | 'drafted'
  | 'approved'
  | 'failed'
  | 'held'

export const INQUIRY_STATUS_FILTER_OPTIONS: ReadonlyArray<{
  value: InquiryReplyStatusFilterValue
  label: string
}> = [
  { value: '', label: '전체 답변 상태' },
  { value: 'pending', label: '미답변' },
  { value: 'in_progress', label: '진행중 (초안+승인)' },
  { value: 'drafted', label: '진행중 · 초안' },
  { value: 'approved', label: '진행중 · 승인대기' },
  { value: 'processing', label: '처리중' },
  { value: 'completed', label: '완료' },
  { value: 'failed_held', label: '실패/보류 전체' },
  { value: 'failed', label: '실패' },
  { value: 'held', label: '보류' },
]

export function normalizeInquiryReplyStatusFilter(
  replyStatus?: string | null,
  legacyStatus?: string | null,
): {
  filterValue: InquiryReplyStatusFilterValue
  states: InquiryReplyState[] | null
} {
  const raw = (replyStatus?.trim() || legacyStatus?.trim() || '').toLowerCase()
  if (!raw || raw === 'all') {
    return { filterValue: '', states: null }
  }

  switch (raw) {
    case 'pending':
    case 'requested':
      return { filterValue: 'pending', states: ['pending'] }
    case 'in_progress':
      return { filterValue: 'in_progress', states: ['drafted', 'approved'] }
    case 'drafted':
    case 'draft':
      return { filterValue: 'drafted', states: ['drafted'] }
    case 'approved':
      return { filterValue: 'approved', states: ['approved'] }
    case 'processing':
      return { filterValue: 'processing', states: ['processing'] }
    case 'completed':
      return { filterValue: 'completed', states: ['completed'] }
    case 'failed_held':
    case 'rejected':
      return { filterValue: 'failed_held', states: ['failed', 'held'] }
    case 'failed':
      return { filterValue: 'failed', states: ['failed'] }
    case 'held':
      return { filterValue: 'held', states: ['held'] }
    default:
      return { filterValue: '', states: null }
  }
}

export function stateToSummaryBucket(state: InquiryReplyState): InquirySummaryBucketKey {
  switch (state) {
    case 'pending':
      return 'pending'
    case 'drafted':
    case 'approved':
      return 'in_progress'
    case 'processing':
      return 'processing'
    case 'completed':
      return 'completed'
    case 'failed':
    case 'held':
      return 'failed_held'
  }
}

export function hasUnconfirmedPlaceholder(text: string): boolean {
  return /\[확인 필요[^\]]*\]/.test(text)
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
