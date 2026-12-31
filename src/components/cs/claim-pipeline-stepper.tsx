'use client'

import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  MinusCircle,
} from 'lucide-react'

export type PipelineStepState = 'pending' | 'in_progress' | 'completed' | 'hold' | 'not_applicable'

export interface ClaimPipelineStep {
  key: 'received' | 'warehouse' | 'mall' | 'sabangnet' | 'restock'
  numberLabel: string
  label: string
  state: PipelineStepState
  stateText: string
  timestamp?: string | null
}

export type LogisticsBadgeState = 'pending' | 'normal' | 'issue' | 'not_applicable'
export type MallBadgeState = 'pending' | 'auto_processing' | 'completed' | 'hold_issue' | 'failed'
export type SabangnetBadgeState = 'pending' | 'in_progress' | 'completed' | 'failed' | 'not_applicable'

function formatKstCompact(iso: string | null | undefined): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d)
}

export function TripleStageBadges({
  logistics,
  mall,
  sabangnet,
  compact = false,
}: {
  logistics: LogisticsBadgeState
  mall: MallBadgeState
  sabangnet: SabangnetBadgeState
  compact?: boolean
}) {
  const pad = compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[11px]'

  const logisticsCfg =
    logistics === 'normal'
      ? { text: '정상', cls: 'border-emerald-200 bg-emerald-50 text-emerald-800' }
      : logistics === 'issue'
        ? { text: '⚠️문제', cls: 'border-red-300 bg-red-50 text-red-800 font-extrabold' }
        : logistics === 'not_applicable'
          ? { text: '생략', cls: 'border-slate-200 bg-slate-50 text-slate-500' }
          : { text: '대기', cls: 'border-amber-200 bg-amber-50 text-amber-800' }

  const mallCfg =
    mall === 'completed'
      ? { text: '완료', cls: 'border-emerald-200 bg-emerald-50 text-emerald-800' }
      : mall === 'auto_processing'
        ? { text: '자동처리중', cls: 'border-sky-200 bg-sky-50 text-sky-800' }
        : mall === 'hold_issue'
          ? { text: '🚨보류', cls: 'border-red-500 bg-red-600 text-white font-extrabold' }
          : mall === 'failed'
            ? { text: '실패', cls: 'border-rose-300 bg-rose-50 text-rose-800' }
            : { text: '대기', cls: 'border-slate-200 bg-slate-50 text-slate-700' }

  const sabangCfg =
    sabangnet === 'completed'
      ? { text: '완료', cls: 'border-emerald-200 bg-emerald-50 text-emerald-800' }
      : sabangnet === 'in_progress'
        ? { text: '진행중', cls: 'border-sky-200 bg-sky-50 text-sky-800' }
        : sabangnet === 'failed'
          ? { text: '실패', cls: 'border-rose-300 bg-rose-50 text-rose-800' }
          : sabangnet === 'not_applicable'
            ? { text: '-', cls: 'border-slate-200 bg-slate-50 text-slate-400' }
            : { text: '대기', cls: 'border-slate-200 bg-slate-50 text-slate-700' }

  return (
    <div className="flex flex-wrap items-center gap-1" data-testid="triple-stage-badges">
      <span className={`inline-flex items-center gap-1 rounded border font-semibold whitespace-nowrap ${pad} ${logisticsCfg.cls}`}>
        <span className="opacity-75">물류검수:</span>
        <span>{logisticsCfg.text}</span>
      </span>
      <span className={`inline-flex items-center gap-1 rounded border font-semibold whitespace-nowrap ${pad} ${mallCfg.cls}`}>
        <span className="opacity-75">쇼핑몰:</span>
        <span>{mallCfg.text}</span>
      </span>
      <span className={`inline-flex items-center gap-1 rounded border font-semibold whitespace-nowrap ${pad} ${sabangCfg.cls}`}>
        <span className="opacity-75">사방넷:</span>
        <span>{sabangCfg.text}</span>
      </span>
    </div>
  )
}

export function ClaimPipelineStepper({
  steps,
  title = '5단계 후속 연동 파이프라인',
}: {
  steps: readonly ClaimPipelineStep[]
  title?: string
}) {
  return (
    <section
      aria-label={title}
      data-testid="claim-pipeline-stepper"
      className="rounded-xl border border-slate-200 bg-slate-50/80 p-3"
    >
      <div className="mb-2.5 flex items-center justify-between">
        <h3 className="text-xs font-extrabold text-slate-800">{title}</h3>
        <span className="text-[10px] font-medium text-slate-500">
          클레임 접수 → 물류 실물검수 → 쇼핑몰 처리 → 사방넷 동기화 → 양품 재고 반영
        </span>
      </div>

      <ol className="grid grid-cols-1 gap-2 sm:grid-cols-5">
        {steps.map((step) => {
          const ts = formatKstCompact(step.timestamp)
          const cardCls =
            step.state === 'completed'
              ? 'border-emerald-200 bg-emerald-50/90 text-emerald-950'
              : step.state === 'in_progress'
                ? 'border-sky-300 bg-sky-50/90 text-sky-950 ring-1 ring-sky-200'
                : step.state === 'hold'
                  ? 'border-red-300 bg-red-50/90 text-red-950 ring-1 ring-red-200'
                  : step.state === 'not_applicable'
                    ? 'border-slate-200 bg-slate-100/70 text-slate-500'
                    : 'border-slate-200 bg-white text-slate-700'

          const pillCls =
            step.state === 'completed'
              ? 'bg-emerald-600 text-white'
              : step.state === 'in_progress'
                ? 'bg-sky-600 text-white'
                : step.state === 'hold'
                  ? 'bg-red-600 text-white'
                  : step.state === 'not_applicable'
                    ? 'bg-slate-300 text-slate-700'
                    : 'bg-slate-200 text-slate-700'

          return (
            <li
              key={step.key}
              className={`flex flex-col justify-between rounded-lg border p-2.5 ${cardCls}`}
            >
              <div className="flex items-start justify-between gap-1">
                <span className="text-[11px] font-extrabold leading-tight">
                  {step.numberLabel} {step.label}
                </span>
                {step.state === 'completed' ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                ) : step.state === 'in_progress' ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 text-sky-600" />
                ) : step.state === 'hold' ? (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-600" />
                ) : step.state === 'not_applicable' ? (
                  <MinusCircle className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                ) : (
                  <Clock className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                )}
              </div>

              <div className="mt-2 flex items-center justify-between gap-1">
                <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${pillCls}`}>
                  {step.stateText}
                </span>
                <span className="text-[10px] tabular-nums opacity-75">
                  {ts ?? '-'}
                </span>
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
