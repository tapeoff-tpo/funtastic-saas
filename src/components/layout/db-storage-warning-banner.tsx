'use client'

import { AlertTriangle } from 'lucide-react'
import type { DatabaseStorageHealth } from '@/lib/db/storage-health'

export function DbStorageWarningBanner({
  health,
}: {
  health: DatabaseStorageHealth | null | undefined
}) {
  if (!health || health.status === 'ok') {
    return null
  }

  const isCritical = health.status === 'critical'
  const effectiveMb = Math.max(health.usedMb, health.tablespaceUsedMb)
  const effectivePercent = Math.max(health.usagePercent, health.tablespaceUsagePercent)

  return (
    <div
      role={isCritical ? 'alert' : 'status'}
      data-testid="db-storage-warning-banner"
      data-storage-status={health.status}
      className={`mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border px-3 py-2 text-xs font-medium ${
        isCritical
          ? 'border-red-300 bg-red-50 text-red-900'
          : 'border-amber-300 bg-amber-50 text-amber-950'
      }`}
    >
      <AlertTriangle
        aria-hidden="true"
        className={`h-4 w-4 shrink-0 ${isCritical ? 'text-red-600' : 'text-amber-600'}`}
      />
      <span className="font-semibold">
        {isCritical
          ? `Aiven DB 용량 긴급${health.readOnly ? ' (읽기전용 상태)' : ''}`
          : 'Aiven DB 용량 사전 경고'}
      </span>
      <span className="tabular-nums">
        현재 {effectiveMb.toFixed(1)} MB / {health.limitMb} MB ({effectivePercent.toFixed(1)}%)
      </span>
      <span className="text-[11px] opacity-80 tabular-nums">
        (defaultdb {health.usedMb.toFixed(1)} MB · tablespace {health.tablespaceUsedMb.toFixed(1)} MB)
      </span>
      <span className="text-[11px] opacity-90">
        {isCritical
          ? '읽기전용 잠금 위험 — 즉시 불필요한 로그·임시 데이터 정리 또는 플랜 점검이 필요합니다.'
          : '70% 임계치 도달 — 1GB 읽기전용 잠금 전에 미리 용량 정리를 진행해 주세요.'}
      </span>
    </div>
  )
}
