'use client'

import { useState } from 'react'
import type {
  SalesOwnerEntityKey,
  SalesReportMonthlyEntityPoint,
} from '@/lib/analytics/sales-report-types'

const krwFmt = new Intl.NumberFormat('ko-KR')

function formatEok(value: number): string {
  if (!Number.isFinite(value)) return '0원'
  const abs = Math.abs(value)
  const sign = value < 0 ? '-' : ''
  if (abs >= 100_000_000) return `${sign}${(abs / 100_000_000).toFixed(2)}억`
  if (abs >= 10_000) return `${sign}${Math.round(abs / 10_000).toLocaleString('ko-KR')}만`
  return `${sign}${krwFmt.format(Math.round(abs))}원`
}

function formatPct(ratio: number): string {
  if (!Number.isFinite(ratio)) return '-'
  return `${(ratio * 100).toFixed(1)}%`
}

export function EntityMonthlyTrendChart({
  series,
  activeEntity,
  activeMonth,
  onSelectMonth,
}: {
  series: SalesReportMonthlyEntityPoint[]
  activeEntity: SalesOwnerEntityKey
  activeMonth?: string | null
  onSelectMonth: (ym: string) => void
}) {
  const [hovered, setHovered] = useState<SalesReportMonthlyEntityPoint | null>(null)

  if (series.length === 0) {
    return (
      <div className="flex h-56 items-center justify-center text-xs text-muted-foreground">
        월별 사업자 매출 데이터가 없습니다.
      </div>
    )
  }

  const getValue = (pt: SalesReportMonthlyEntityPoint) => {
    if (activeEntity === 'tapeoff') return pt.tapeoffSalesKrw
    if (activeEntity === 'belload') return pt.belloadSalesKrw
    return pt.totalSalesKrw
  }
  const getRate = (pt: SalesReportMonthlyEntityPoint) => {
    if (activeEntity === 'tapeoff') return pt.tapeoffProfitRate
    if (activeEntity === 'belload') return pt.belloadProfitRate
    return pt.totalProfitRate
  }

  const maxSales = Math.max(...series.map(getValue), 1)
  const chartW = 560
  const chartH = 215
  const padL = 46
  const padR = 16
  const padT = 18
  const padB = 34
  const innerW = chartW - padL - padR
  const innerH = chartH - padT - padB
  const step = innerW / Math.max(series.length, 1)
  const barW = Math.max(12, Math.min(26, step * 0.62))

  const profitPoints = series
    .map((pt, idx) => {
      const rate = getRate(pt)
      if (!Number.isFinite(rate) || getValue(pt) <= 0) return null
      const x = padL + idx * step + step / 2
      const ratio = Math.min(0.5, Math.max(0, rate)) / 0.5
      const y = padT + innerH * (1 - ratio)
      return { x, y, month: pt.reportMonth, rate }
    })
    .filter((p): p is { x: number; y: number; month: string; rate: number } => p !== null)

  const polylineStr = profitPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')

  return (
    <div className="mt-2">
      <div className="mb-1 flex min-h-6 items-center justify-end">
        {hovered ? (
          <div className="rounded-md border bg-muted/50 px-2.5 py-0.5 text-[11px] tabular-nums">
            <span className="font-semibold">{hovered.reportMonth}</span> ·{' '}
            {activeEntity === 'all' ? (
              <>
                <span className="font-semibold text-indigo-700">
                  테이포프 {formatEok(hovered.tapeoffSalesKrw)}
                </span>{' '}
                +{' '}
                <span className="font-semibold text-teal-700">
                  벨로드 {formatEok(hovered.belloadSalesKrw)}
                </span>{' '}
                = <strong>{formatEok(hovered.totalSalesKrw)}</strong>{' '}
                <span className="text-emerald-700">({formatPct(hovered.totalProfitRate)})</span>
              </>
            ) : activeEntity === 'tapeoff' ? (
              <>
                <span className="font-semibold text-indigo-700">
                  테이포프 {formatEok(hovered.tapeoffSalesKrw)}
                </span>{' '}
                · 이익 {formatEok(hovered.tapeoffProfitKrw)}{' '}
                <span className="text-emerald-700">({formatPct(hovered.tapeoffProfitRate)})</span>
              </>
            ) : (
              <>
                <span className="font-semibold text-teal-700">
                  벨로드 {formatEok(hovered.belloadSalesKrw)}
                </span>{' '}
                · 이익 {formatEok(hovered.belloadProfitKrw)}{' '}
                <span className="text-emerald-700">({formatPct(hovered.belloadProfitRate)})</span>
              </>
            )}
          </div>
        ) : (
          <span className="text-[11px] text-muted-foreground">
            막대에 마우스를 올리면 월별 사업자 매출·이익률을 확인할 수 있습니다
          </span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${chartW} ${chartH}`}
        className="h-56 w-full overflow-visible"
        role="img"
        aria-label="월별 테이포프 대 벨로드 매출 및 이익률 추이 차트"
      >
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const y = padT + innerH * (1 - t)
          const labelVal = maxSales * t
          const tickLabel =
            maxSales >= 100_000_000
              ? `${(labelVal / 100_000_000).toFixed(1)}억`
              : `${Math.round(labelVal / 10_000).toLocaleString('ko-KR')}만`
          return (
            <g key={t}>
              <line
                x1={padL}
                x2={chartW - padR}
                y1={y}
                y2={y}
                stroke="currentColor"
                strokeOpacity={0.1}
                strokeDasharray={t > 0 ? '3 3' : undefined}
              />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-muted-foreground text-[9px]"
              >
                {tickLabel}
              </text>
            </g>
          )
        })}

        {series.map((pt, idx) => {
          const x = padL + idx * step + (step - barW) / 2
          const isActive = activeMonth && pt.reportMonth === activeMonth
          const totalVal = getValue(pt)
          const totalH = Math.max(totalVal > 0 ? 2 : 0, (totalVal / maxSales) * innerH)

          if (activeEntity === 'all') {
            const tapeoffH = (pt.tapeoffSalesKrw / maxSales) * innerH
            const belloadH = Math.max(
              pt.belloadSalesKrw > 0 ? 3 : 0,
              (pt.belloadSalesKrw / maxSales) * innerH,
            )
            const tapeoffY = padT + innerH - tapeoffH
            const belloadY = Math.max(padT, tapeoffY - belloadH)
            return (
              <g
                key={pt.reportMonth}
                className="cursor-pointer"
                onMouseEnter={() => setHovered(pt)}
                onMouseLeave={() => setHovered(null)}
                onClick={() => onSelectMonth(pt.reportMonth)}
              >
                <rect
                  x={x}
                  y={tapeoffY}
                  width={barW}
                  height={Math.max(0, tapeoffH)}
                  rx={2}
                  className={isActive ? 'fill-indigo-600' : 'fill-indigo-500/85 hover:fill-indigo-600'}
                />
                {belloadH > 0 && (
                  <rect
                    x={x}
                    y={belloadY}
                    width={barW}
                    height={belloadH}
                    rx={2}
                    className={isActive ? 'fill-teal-500' : 'fill-teal-500/90 hover:fill-teal-600'}
                  />
                )}
                <text
                  x={x + barW / 2}
                  y={chartH - 12}
                  textAnchor="middle"
                  className={`text-[9px] ${isActive ? 'fill-indigo-700 font-bold' : 'fill-muted-foreground'}`}
                >
                  {Number(pt.reportMonth.slice(5, 7))}월
                </text>
              </g>
            )
          }

          const y = padT + innerH - totalH
          const fillClass =
            activeEntity === 'belload'
              ? isActive
                ? 'fill-teal-600'
                : 'fill-teal-500/85 hover:fill-teal-600'
              : isActive
                ? 'fill-indigo-600'
                : 'fill-indigo-500/85 hover:fill-indigo-600'

          return (
            <g
              key={pt.reportMonth}
              className="cursor-pointer"
              onMouseEnter={() => setHovered(pt)}
              onMouseLeave={() => setHovered(null)}
              onClick={() => onSelectMonth(pt.reportMonth)}
            >
              <rect x={x} y={y} width={barW} height={totalH} rx={2.5} className={fillClass} />
              <text
                x={x + barW / 2}
                y={chartH - 12}
                textAnchor="middle"
                className={`text-[9px] ${isActive ? 'fill-foreground font-bold' : 'fill-muted-foreground'}`}
              >
                {Number(pt.reportMonth.slice(5, 7))}월
              </text>
            </g>
          )
        })}

        {profitPoints.length >= 2 && (
          <>
            <polyline fill="none" stroke="#059669" strokeWidth={2} points={polylineStr} />
            {profitPoints.map((p) => (
              <circle
                key={p.month}
                cx={p.x}
                cy={p.y}
                r={3}
                className="fill-emerald-600 stroke-background"
                strokeWidth={1.5}
              />
            ))}
          </>
        )}
      </svg>

      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <div className="flex items-center gap-3">
          {(activeEntity === 'all' || activeEntity === 'tapeoff') && (
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-2.5 w-2.5 rounded-xs bg-indigo-500" />
              테이포프 (법인)
            </span>
          )}
          {(activeEntity === 'all' || activeEntity === 'belload') && (
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-2.5 w-2.5 rounded-xs bg-teal-500" />
              벨로드 (개인)
            </span>
          )}
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-full bg-emerald-600" />
            이익률(%) 추이
          </span>
        </div>
        <span>월 막대 클릭 시 해당 월 단일 상세로 이동</span>
      </div>
    </div>
  )
}
