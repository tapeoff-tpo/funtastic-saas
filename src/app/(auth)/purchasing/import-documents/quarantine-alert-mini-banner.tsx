import { ShieldAlert } from 'lucide-react'
import {
  formatDDay,
  isManufacturerRenewalDue,
  type QuarantineSummary,
} from '@/lib/purchasing/quarantine-types'

interface QuarantineAlertMiniBannerProps {
  summary: QuarantineSummary | null
}

/**
 * Pure informational 30-day overseas manufacturer renewal indicator (no cross-menu jump buttons).
 * Returns null when no manufacturer expires within 30 days.
 */
export function QuarantineAlertMiniBanner({ summary }: QuarantineAlertMiniBannerProps) {
  if (!summary) return null

  const renewalDueManufacturers = summary.urgentManufacturers.filter((m) =>
    isManufacturerRenewalDue(m.status, m.daysRemaining),
  )

  if (renewalDueManufacturers.length === 0) return null

  const firstDue = renewalDueManufacturers[0]
  const shortName = firstDue.manufacturerNameEn.split(' ').slice(0, 2).join(' ')

  return (
    <div
      role="region"
      aria-label="해외제조업소 30일내 갱신 안내"
      className="flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50/80 px-3.5 py-2 text-xs text-red-950"
    >
      <ShieldAlert className="h-4 w-4 shrink-0 text-red-600" />
      <span className="font-bold text-red-800">
        해외제조업소 30일내 갱신 {renewalDueManufacturers.length}건:
      </span>
      <span className="font-medium text-red-900">
        {firstDue.manufacturerCode} {shortName} ({firstDue.expiresAt ?? '-'} · {formatDDay(firstDue.daysRemaining)})
        {renewalDueManufacturers.length > 1 ? ` 외 ${renewalDueManufacturers.length - 1}개소` : ''}
      </span>
    </div>
  )
}
