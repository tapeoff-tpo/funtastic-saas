import type { ClaimStatus } from './types'

export type ClaimStatusFilterValue = '' | 'open' | 'exception' | ClaimStatus

export interface ClaimStatusStepMeta {
  value: ClaimStatus
  label: string
  description: string
  badgeClass: string
  activeClass: string
  cardClass: string
  group: 'main' | 'exception'
}

/**
 * Canonical display order for return/exchange claim workflow:
 * Main progression: 접수 (requested) → 진행중 (processing) → 완료 (completed)
 * Exception / closed states (shown separately after the 3 main steps):
 *   반려 (rejected), 철회 (withdrawn)
 *
 * Preserves existing DB enum values ('requested' | 'processing' | 'completed' | 'rejected' | 'withdrawn')
 * without any breaking schema or API changes.
 */
export const CLAIM_MAIN_STATUS_STEPS: readonly ClaimStatusStepMeta[] = [
  {
    value: 'requested',
    label: '접수',
    description: '요청 접수됨',
    badgeClass: 'bg-amber-100 text-amber-800',
    activeClass: 'border-amber-600 bg-amber-600 text-white',
    cardClass: 'border-amber-200 bg-amber-50/70 text-amber-950 hover:bg-amber-100/70',
    group: 'main',
  },
  {
    value: 'processing',
    label: '진행중',
    description: '회수·검수·재배송',
    badgeClass: 'bg-blue-100 text-blue-800',
    activeClass: 'border-blue-600 bg-blue-600 text-white',
    cardClass: 'border-blue-200 bg-blue-50/70 text-blue-950 hover:bg-blue-100/70',
    group: 'main',
  },
  {
    value: 'completed',
    label: '완료',
    description: '처리 완료',
    badgeClass: 'bg-emerald-100 text-emerald-800',
    activeClass: 'border-emerald-600 bg-emerald-600 text-white',
    cardClass: 'border-emerald-200 bg-emerald-50/70 text-emerald-950 hover:bg-emerald-100/70',
    group: 'main',
  },
] as const

export const CLAIM_EXCEPTION_STATUS_STEPS: readonly ClaimStatusStepMeta[] = [
  {
    value: 'rejected',
    label: '반려',
    description: '요청 거절·반려',
    badgeClass: 'bg-rose-100 text-rose-800',
    activeClass: 'border-rose-600 bg-rose-600 text-white',
    cardClass: 'border-rose-200 bg-rose-50/60 text-rose-900 hover:bg-rose-100/70',
    group: 'exception',
  },
  {
    value: 'withdrawn',
    label: '철회',
    description: '고객 요청 철회',
    badgeClass: 'bg-gray-100 text-gray-700',
    activeClass: 'border-gray-700 bg-gray-700 text-white',
    cardClass: 'border-gray-200 bg-gray-50 text-gray-800 hover:bg-gray-100',
    group: 'exception',
  },
] as const

export const CLAIM_ALL_STATUS_STEPS: readonly ClaimStatusStepMeta[] = [
  ...CLAIM_MAIN_STATUS_STEPS,
  ...CLAIM_EXCEPTION_STATUS_STEPS,
] as const

export const CLAIM_STATUS_LABELS: Record<ClaimStatus, string> = {
  requested: '접수',
  processing: '진행중',
  completed: '완료',
  rejected: '반려',
  withdrawn: '철회',
}

export const CLAIM_STATUS_STYLES: Record<ClaimStatus, string> = {
  requested: 'bg-amber-100 text-amber-800',
  processing: 'bg-blue-100 text-blue-800',
  completed: 'bg-emerald-100 text-emerald-800',
  rejected: 'bg-rose-100 text-rose-800',
  withdrawn: 'bg-gray-100 text-gray-700',
}

export const CLAIM_STATUS_ORDER: Record<ClaimStatus, number> = {
  requested: 0,
  processing: 1,
  completed: 2,
  rejected: 3,
  withdrawn: 4,
}

export function normalizeClaimStatusFilter(raw?: string | null): {
  filterValue: ClaimStatusFilterValue
  statuses: ClaimStatus[] | null
} {
  const normalized = (raw?.trim() ?? '').toLowerCase()
  if (!normalized || normalized === 'all') {
    return { filterValue: '', statuses: null }
  }
  switch (normalized) {
    case 'open':
    case 'unprocessed':
      return { filterValue: 'open', statuses: ['requested', 'processing'] }
    case 'requested':
      return { filterValue: 'requested', statuses: ['requested'] }
    case 'processing':
    case 'in_progress':
      return { filterValue: 'processing', statuses: ['processing'] }
    case 'completed':
      return { filterValue: 'completed', statuses: ['completed'] }
    case 'exception':
    case 'closed_exception':
      return { filterValue: 'exception', statuses: ['rejected', 'withdrawn'] }
    case 'rejected':
      return { filterValue: 'rejected', statuses: ['rejected'] }
    case 'withdrawn':
      return { filterValue: 'withdrawn', statuses: ['withdrawn'] }
    default:
      return { filterValue: '', statuses: null }
  }
}

export function getClaimRowTransitions(current: ClaimStatus): {
  mainSteps: ClaimStatus[]
  primaryNext: ClaimStatus | null
  exceptionSteps: ClaimStatus[]
} {
  const mainSteps = (['requested', 'processing', 'completed'] as const).filter(
    (step) => step !== current,
  )
  const primaryNext: ClaimStatus | null =
    current === 'requested'
      ? 'processing'
      : current === 'processing'
        ? 'completed'
        : null
  const exceptionSteps = (['rejected', 'withdrawn'] as const).filter(
    (step) => step !== current,
  )
  return {
    mainSteps,
    primaryNext,
    exceptionSteps,
  }
}
