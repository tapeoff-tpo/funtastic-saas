'use client'

import { AlertTriangle, ArrowRight, Package, Truck } from 'lucide-react'
import type {
  SalesChannelShippingAlert,
  SalesShippingPnlMetrics,
} from '@/lib/analytics/sales-report-types'

const krwFmt = new Intl.NumberFormat('ko-KR')

function formatWon(value: number): string {
  if (!Number.isFinite(value)) return '0원'
  return `${krwFmt.format(Math.round(value))}원`
}

function formatSignedWon(value: number): string {
  if (!Number.isFinite(value)) return '0원'
  const rounded = Math.round(value)
  if (rounded > 0) return `+${krwFmt.format(rounded)}원`
  return `${krwFmt.format(rounded)}원`
}

function formatCompactSigned(value: number): string {
  if (!Number.isFinite(value)) return '0원'
  const abs = Math.abs(value)
  const sign = value > 0 ? '+' : value < 0 ? '-' : ''
  if (abs >= 100_000_000) {
    return `${sign}${(abs / 100_000_000).toFixed(2)}억`
  }
  if (abs >= 10_000) {
    const man = abs / 10_000
    return `${sign}${man >= 100 ? man.toFixed(1) : man.toFixed(1)}만`
  }
  return `${sign}${krwFmt.format(Math.round(abs))}원`
}

function formatPct(ratio: number, digits = 2): string {
  if (!Number.isFinite(ratio)) return '-'
  return `${(ratio * 100).toFixed(digits)}%`
}

export function ShippingPnlSection({
  metrics,
  alerts,
  entityLabel,
  periodLabel,
  onlyDeficitActive,
  onToggleDeficitFilter,
}: {
  metrics: SalesShippingPnlMetrics
  alerts: SalesChannelShippingAlert[]
  entityLabel: string
  periodLabel: string
  onlyDeficitActive: boolean
  onToggleDeficitFilter: () => void
}) {
  const isSurplus = metrics.netShippingPnlKrw >= 0
  const marginDiffSign =
    metrics.marginDiffPctPoints > 0 ? '+' : metrics.marginDiffPctPoints < 0 ? '' : ''
  const erosionAlerts = alerts.filter((a) => a.alertType === 'free_shipping_erosion')
  const topAlerts = alerts.slice(0, 6)

  return (
    <section
      className="space-y-4"
      aria-label="배송비 손익 정밀 해부 및 무료배송 마진 잠식 경보"
    >
      {/* Top Row: Shipping P&L Bridge (8 cols) + Margin Illusion Comparison (4 cols) */}
      <div className="grid gap-4 xl:grid-cols-12">
        {/* Shipping P&L Bridge Card */}
        <div className="rounded-xl border bg-card p-5 shadow-xs xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Truck className="size-5 text-indigo-600" />
              <div>
                <h2 className="text-base font-semibold">
                  배송비 손익 브릿지 (Shipping P&amp;L Bridge)
                </h2>
                <p className="text-xs text-muted-foreground">
                  {periodLabel} · {entityLabel} 기준 — 고객 유상배송비 수취액과 실지출 택배·박스비를
                  분리해 실제 배송비 수지를 산출합니다.
                </p>
              </div>
            </div>
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-bold tabular-nums ${
                isSurplus
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-rose-200 bg-rose-50 text-rose-700'
              }`}
            >
              {isSurplus ? '배송비 수지 흑자' : '배송비 수지 적자'} ·{' '}
              {formatCompactSigned(metrics.netShippingPnlKrw)}
            </span>
          </div>

          <div className="mt-4 grid gap-3 md:grid-cols-3">
            {/* Step 1: Revenue Breakdown */}
            <div className="rounded-lg border bg-muted/20 p-3.5">
              <div className="text-[11px] font-semibold text-muted-foreground">
                1. 매출 분해 (상품 + 유상배송비)
              </div>
              <div className="mt-2 space-y-1.5 text-xs tabular-nums">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">순수 상품매출</span>
                  <span className="font-semibold text-foreground">
                    {formatWon(metrics.pureProductSalesKrw)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">받은 유상배송비 (+)</span>
                  <span className="font-bold text-emerald-700">
                    +{formatWon(metrics.paidShippingKrw)}
                  </span>
                </div>
                <div className="flex items-center justify-between border-t pt-1.5">
                  <span className="font-medium text-foreground">총 확정매출</span>
                  <span className="font-bold text-indigo-700">
                    {formatWon(metrics.confirmedSalesKrw)}
                  </span>
                </div>
              </div>
            </div>

            {/* Step 2: Actual Logistics Cost Breakdown */}
            <div className="rounded-lg border bg-muted/20 p-3.5">
              <div className="text-[11px] font-semibold text-muted-foreground">
                2. 실지출 물류비 분해 (택배 + 박스)
              </div>
              <div className="mt-2 space-y-1.5 text-xs tabular-nums">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">실지출 택배비 (-)</span>
                  <span className="font-semibold text-rose-600">
                    -{formatWon(metrics.actualShippingCostKrw)}
                  </span>
                </div>
                <div className="text-[11px] text-muted-foreground">
                  총 택배 {krwFmt.format(metrics.parcelCount)}건 · 건당 평균{' '}
                  <span className="font-semibold text-foreground">
                    ₩{krwFmt.format(Math.round(metrics.avgShippingCostPerParcelKrw))}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">택배박스 자재비 (-)</span>
                  <span className="font-semibold text-rose-600">
                    -{formatWon(metrics.boxCostKrw)}
                  </span>
                </div>
                <div className="flex items-center justify-between border-t pt-1.5">
                  <span className="font-medium text-foreground">실지출 물류비 합계</span>
                  <span className="font-bold text-rose-700">
                    -{formatWon(metrics.totalLogisticsCostKrw)}
                  </span>
                </div>
              </div>
            </div>

            {/* Step 3: Net Shipping P&L Conclusion */}
            <div
              className={`rounded-lg border p-3.5 ${
                isSurplus
                  ? 'border-emerald-200 bg-emerald-50/70'
                  : 'border-rose-200 bg-rose-50/70'
              }`}
            >
              <div className="text-[11px] font-semibold text-muted-foreground">
                3. 순수 배송비 손익 (받은 배송비 - 물류비)
              </div>
              <div
                data-testid="shipping-net-pnl-value"
                className={`mt-1.5 text-2xl font-extrabold tracking-tight tabular-nums ${
                  isSurplus ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {formatSignedWon(metrics.netShippingPnlKrw)}
              </div>
              <div className="mt-2 space-y-1 border-t border-black/10 pt-2 text-[11px] tabular-nums">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">택배 1박스당 평균 수지</span>
                  <span
                    className={`font-bold ${isSurplus ? 'text-emerald-800' : 'text-rose-700'}`}
                  >
                    {metrics.parcelCount > 0
                      ? `${metrics.avgNetShippingPerParcelKrw >= 0 ? '+' : '-'}₩${krwFmt.format(Math.abs(Math.round(metrics.avgNetShippingPerParcelKrw)))}`
                      : '-'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">
                    {isSurplus ? '순수 상품매출 대비 배송비 기여' : '순수 상품매출 대비 잠식률'}
                  </span>
                  <span
                    className={`font-bold ${isSurplus ? 'text-emerald-800' : 'text-rose-700'}`}
                  >
                    {isSurplus
                      ? `+${formatPct(metrics.pureProductSalesKrw > 0 ? metrics.netShippingPnlKrw / metrics.pureProductSalesKrw : 0, 2)}`
                      : `-${formatPct(metrics.shippingErosionRate, 2)}`}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Margin Illusion / Erosion Side-by-Side Comparison Card */}
        <div className="flex flex-col justify-between rounded-xl border bg-card p-5 shadow-xs xl:col-span-4">
          <div>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold">이익률 착시 · 잠식 비교</h2>
              <span
                className={`rounded-md border px-2 py-0.5 text-xs font-bold tabular-nums ${
                  metrics.marginDiffPctPoints >= 0
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-rose-200 bg-rose-50 text-rose-700'
                }`}
              >
                {marginDiffSign}
                {metrics.marginDiffPctPoints.toFixed(2)}%p
              </span>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              배송비 제외 순수 상품 마진과 배송비 포함 최종 이익률 차이
            </p>

            <div className="mt-4 grid grid-cols-[1fr_auto_1fr] items-center gap-2">
              <div className="rounded-lg border bg-muted/25 p-3 text-center">
                <div className="text-[11px] font-medium text-muted-foreground">
                  순수 상품 단독 이익률
                </div>
                <div className="mt-1 text-xl font-extrabold text-foreground tabular-nums">
                  {formatPct(metrics.profitRateExclShipping, 2)}
                </div>
                <div className="mt-0.5 text-[10px] text-muted-foreground">배송비 제외 (V열)</div>
              </div>
              <ArrowRight className="size-4 text-muted-foreground" />
              <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 p-3 text-center">
                <div className="text-[11px] font-medium text-indigo-800">
                  최종 매출총이익률
                </div>
                <div className="mt-1 text-xl font-extrabold text-indigo-700 tabular-nums">
                  {formatPct(metrics.grossProfitRate, 2)}
                </div>
                <div className="mt-0.5 text-[10px] text-indigo-700/80">배송비 포함 (S열)</div>
              </div>
            </div>
          </div>

          <div className="mt-3 rounded-lg border bg-muted/30 px-3 py-2.5 text-xs leading-relaxed text-foreground">
            {metrics.marginInterpretation}
          </div>
        </div>
      </div>

      {/* Bottom Row: Free-Shipping / Center-Inbound Margin Erosion Top Alerts */}
      {alerts.length > 0 && (
        <div
          className="rounded-xl border border-amber-200 bg-gradient-to-r from-amber-50/70 via-background to-rose-50/50 p-4 shadow-xs"
          aria-label="무료배송 및 센터입고 물류비 적자 경보"
        >
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 size-5 shrink-0 text-amber-600" />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-bold text-foreground">
                    무료배송 · 센터입고 물류비 적자 Top 경보 ({alerts.length}개 채널)
                  </h3>
                  {erosionAlerts.length > 0 && (
                    <span className="rounded-full border border-rose-200 bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-700">
                      무배 잠식 ≥10% 집중주의 {erosionAlerts.length}개
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  배송비 순손익 적자 또는 순수 상품매출 대비 물류비 잠식 비중이 큰 채널을 자동
                  선별했습니다.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onToggleDeficitFilter}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                onlyDeficitActive
                  ? 'border-rose-600 bg-rose-600 text-white'
                  : 'border-amber-300 bg-background text-amber-900 hover:bg-amber-100/70'
              }`}
            >
              <AlertTriangle className="size-3.5" />
              {onlyDeficitActive
                ? '배송비 적자 채널 필터 해제'
                : `적자 채널 ${alerts.length}개만 표에서 보기`}
            </button>
          </div>

          <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {topAlerts.map((alert) => {
              const isCenter = alert.alertType === 'center_inbound'
              const isErosion = alert.alertType === 'free_shipping_erosion'
              return (
                <div
                  key={alert.channelKey}
                  className="flex flex-col justify-between rounded-lg border bg-background/95 p-3 text-xs shadow-2xs"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              alert.ownerEntity === 'belload'
                                ? 'bg-teal-100 text-teal-800'
                                : 'bg-indigo-100 text-indigo-800'
                            }`}
                          >
                            {alert.ownerEntity === 'belload' ? '벨로드' : '테이포프'}
                          </span>
                          <span className="truncate font-bold text-foreground" title={alert.siteName}>
                            {alert.siteName}
                          </span>
                        </div>
                        <div className="mt-1.5">
                          <span
                            className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                              isCenter
                                ? 'border-blue-200 bg-blue-50 text-blue-700'
                                : isErosion
                                  ? 'border-rose-200 bg-rose-50 text-rose-700'
                                  : 'border-amber-200 bg-amber-50 text-amber-800'
                            }`}
                          >
                            {isCenter ? (
                              <Package className="size-3" />
                            ) : (
                              <AlertTriangle className="size-3" />
                            )}
                            {alert.badgeLabel}
                          </span>
                        </div>
                      </div>
                      <div className="shrink-0 text-right tabular-nums">
                        <div className="text-sm font-extrabold text-rose-600">
                          {formatCompactSigned(alert.netShippingPnlKrw)}
                        </div>
                        <div className="text-[10px] text-muted-foreground">
                          {formatSignedWon(alert.netShippingPnlKrw)}
                        </div>
                      </div>
                    </div>

                    <div className="mt-2 flex items-center justify-between border-t pt-1.5 text-[11px] text-muted-foreground tabular-nums">
                      <span>상품매출 {formatCompactSigned(alert.pureProductSalesKrw).replace(/^\+/, '')}</span>
                      <span>
                        상품 {formatPct(alert.profitRateExclShipping, 1)} → 총{' '}
                        <strong className="text-foreground">
                          {formatPct(alert.grossProfitRate, 1)}
                        </strong>
                      </span>
                    </div>
                  </div>

                  {alert.actionHint && (
                    <div className="mt-2 rounded bg-muted/40 px-2 py-1 text-[10px] text-muted-foreground">
                      {alert.actionHint}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </section>
  )
}
