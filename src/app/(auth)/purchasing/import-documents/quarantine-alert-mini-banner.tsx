import Link from 'next/link'
import { AlertTriangle, Camera, ShieldAlert, ShieldCheck } from 'lucide-react'
import { formatDDay, type QuarantineSummary } from '@/lib/purchasing/quarantine-types'

interface QuarantineAlertMiniBannerProps {
  summary: QuarantineSummary | null
}

export function QuarantineAlertMiniBanner({ summary }: QuarantineAlertMiniBannerProps) {
  if (!summary) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-700">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 shrink-0 text-slate-500" />
          <span>검역·인증 마스터 데이터를 불러오는 중이거나 아직 동기화되지 않았습니다.</span>
        </div>
        <Link
          href="/purchasing/quarantine"
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-800 hover:bg-slate-100"
        >
          검역·인증 관리 열기 →
        </Link>
      </div>
    )
  }

  const totalLoaded =
    summary.manufacturersTotal
    + summary.certificationsTotal
    + summary.skuMappingsTotal
    + summary.prohibitedItemsTotal
    + summary.nonMfdsUnipassTotal

  if (totalLoaded === 0) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-700">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 shrink-0 text-slate-500" />
          <span>등록된 검역·인증 데이터가 없습니다. 출항 전 해외제조업소·정밀검사 실적을 등록해 주세요.</span>
        </div>
        <Link
          href="/purchasing/quarantine"
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-800 hover:bg-slate-100"
        >
          검역·인증 관리 열기 →
        </Link>
      </div>
    )
  }

  const hasUrgent =
    summary.manufacturersAlertCount > 0
    || summary.skuAttentionRequiredCount > 0
    || summary.skuSpecialPhotoNoteCount > 0

  const topUrgentMfr = summary.urgentManufacturers.find(
    (m) => m.status === '만료임박(90일내)' || m.status === '갱신예정(180일내)' || m.status === '만료',
  )

  if (!hasUrgent) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3.5 py-2 text-xs text-emerald-900">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
          <span className="font-semibold">검역·인증 상태 양호</span>
          <span className="text-emerald-700">
            해외제조업소 {summary.manufacturersTotal}개 · 인증 {summary.certificationsTotal}건 (무작위 +5년 연장 {summary.randomExtendedCertCount}건)
          </span>
        </div>
        <Link
          href="/purchasing/quarantine"
          className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-white px-2.5 py-1 font-medium text-emerald-800 hover:bg-emerald-50"
        >
          검역·인증 관리 열기 →
        </Link>
      </div>
    )
  }

  const isCritical = summary.manufacturersExpiringSoonCount > 0 || summary.skuManufacturerExpiredCount > 0 || summary.skuCertExpiredCount > 0

  return (
    <div
      role="region"
      aria-label="검역·인증 긴급 알람"
      className={`flex flex-wrap items-center justify-between gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs shadow-xs ${
        isCritical
          ? 'border-red-300 bg-gradient-to-r from-red-50 via-amber-50/70 to-white text-red-950'
          : 'border-amber-300 bg-amber-50/80 text-amber-950'
      }`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className={`inline-flex items-center gap-1.5 font-bold ${isCritical ? 'text-red-700' : 'text-amber-800'}`}>
          <ShieldAlert className="h-4 w-4 shrink-0" />
          검역·인증 긴급 알람:
        </span>

        <span className="inline-flex items-center gap-1 rounded-full bg-red-100/90 px-2 py-0.5 font-semibold text-red-800">
          해외제조업소 만료임박/만료 {summary.manufacturersAlertCount}건
          {topUrgentMfr ? (
            <span className="font-normal text-red-700">
              ({topUrgentMfr.manufacturerCode} {formatDDay(topUrgentMfr.daysRemaining)}
              {summary.manufacturersAlertCount > 1 ? ' 등' : ''})
            </span>
          ) : null}
        </span>

        <span className="inline-flex items-center gap-1 rounded-full bg-orange-100/90 px-2 py-0.5 font-semibold text-orange-900">
          <AlertTriangle className="h-3 w-3 shrink-0" />
          실적 만료임박/재검필요 {summary.skuAttentionRequiredCount}건
        </span>

        <span className="inline-flex items-center gap-1 rounded-full bg-violet-100/90 px-2 py-0.5 font-semibold text-violet-900">
          <Camera className="h-3 w-3 shrink-0" />
          촬영주의 {summary.skuSpecialPhotoNoteCount}건
        </span>
      </div>

      <Link
        href="/purchasing/quarantine"
        className={`inline-flex shrink-0 items-center gap-1 rounded-md px-3 py-1 font-semibold transition-colors ${
          isCritical
            ? 'bg-red-600 text-white hover:bg-red-700'
            : 'bg-amber-600 text-white hover:bg-amber-700'
        }`}
      >
        검역·인증 관리 열기 →
      </Link>
    </div>
  )
}
