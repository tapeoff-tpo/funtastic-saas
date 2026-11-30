'use client'

import { useActionState, useRef, useState } from 'react'
import type { CnyKrwReferenceRate } from '@/lib/new-products/cny-cost'
import { calculateAppliedPurchaseExchangeRateKrw } from '@/lib/purchasing/purchase-costs'
import type { SsjFundData } from '@/lib/purchasing/ssj-fund'
import { saveSsjFundEvent } from './ssj-fund-actions'

const yuan = (cents: number) => (cents / 100).toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' 元'
const dateTime = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul' })
const inputClass = 'block w-full rounded-md border bg-background px-2.5 py-2 text-sm'
const buttonClass = 'rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50'

function EventForm({ opening = false, unavailable = false }: { opening?: boolean; unavailable?: boolean }) {
  const [state, action, pending] = useActionState<Awaited<ReturnType<typeof saveSsjFundEvent>>, FormData>(saveSsjFundEvent, {})
  const [kind, setKind] = useState('advance')
  const eventId = useRef<HTMLInputElement>(null)
  return (
    <form action={action} onSubmit={() => {
      const field = eventId.current
      if (field && (!field.value || state.saved === field.value)) field.value = crypto.randomUUID()
    }} className="space-y-3">
      <input ref={eventId} type="hidden" name="eventId" defaultValue="" />
      <fieldset disabled={unavailable || pending} className="space-y-3">
        {!opening ? (
          <label className="block text-sm">거래 유형
            <select className={inputClass} name="kind" value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="advance">SSJ 선충전</option>
              <option value="remittance">우리 회사 송금</option>
            </select>
          </label>
        ) : (
          <>
            <input type="hidden" name="kind" value="opening" />
            <label className="block text-sm">마감 시각 (한국시간)
              <input type="datetime-local" name="openingAt" className={inputClass} required />
            </label>
            <label className="block text-sm">기초 미상환 선충전금 (元)
              <input type="number" name="openingDebt" min="0" step="0.01" className={inputClass} required />
            </label>
          </>
        )}
        <label className="block text-sm">
          {opening ? '기초 1688 계정 잔액 (元)' : kind === 'advance' ? '선충전금액 (元)' : '입금 금액 (元)'}
          <input type="number" name="amount" min={opening ? '0' : '0.01'} step="0.01" className={inputClass} required />
        </label>
        <label className="block text-sm">메모 (선택)
          <textarea name="memo" rows={2} maxLength={500} className={inputClass} />
        </label>
        {state.error && <p role="alert" className="text-sm text-destructive">{state.error}</p>}
        {state.saved && !state.error && <p role="status" className="text-sm text-muted-foreground">거래를 등록했어요.</p>}
        <button className={buttonClass}>{opening ? '기초값 저장' : '거래 등록'}</button>
      </fieldset>
    </form>
  )
}

export function SsjFundPanel({ data, rate, canOpen, rawRankings }: {
  data: SsjFundData
  rate: CnyKrwReferenceRate
  canOpen: boolean
  rawRankings: { months: SsjFundData['rankings']; updatedAt: string } | null
}) {
  const [asOf, setAsOf] = useState(data.asOf)
  const [month, setMonth] = useState('')
  const rankings = rawRankings?.months.length ? rawRankings.months : data.rankings
  const ranked = rankings.find((entry) => entry.month === month) ?? rankings[0]
  const applied = calculateAppliedPurchaseExchangeRateKrw(rate.rate)
  const due = data.pending.filter((row) => !row.bulk || (row.due !== null && row.due <= asOf))
  const sum = (items: SsjFundData['pending']) => items.some((row) => row.amountCents === null)
    ? null : items.reduce((total, row) => total + (row.amountCents ?? 0), 0)
  const dueAmount = sum(due)
  const remittance = asOf >= data.asOf && dueAmount !== null && data.balanceCents !== null && data.debtCents !== null
    ? data.debtCents + Math.max(0, dueAmount - data.balanceCents) : null
  const cards = [
    { label: '발주 미결제 잔액', value: sum(data.pending), detail: '대량결제대기 포함' },
    { label: '현재 계정 잔액', value: data.balanceCents, detail: '1688 계정 기준' },
    { label: '선충전금', value: data.debtCents, detail: 'SSJ 미상환금' },
    { label: '송금 필요 금액', value: remittance, detail: 'SSJ 상환액 + 기준일까지 결제 부족분' },
  ]
  const bulk = data.pending.filter((row) => row.bulk)
  return (
    <section aria-label="SSJ 정산" className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map(({ label, value, detail }) => (
          <div key={label} className="rounded-lg border bg-muted/20 p-4">
            <p className="text-sm text-muted-foreground">{label}</p>
            <p className="mt-1 text-xl font-normal tabular-nums">{value === null ? '확인 필요' : yuan(value)}</p>
            {value !== null && applied !== null && (
              <p className="text-xs tabular-nums text-muted-foreground">약 {Math.round(value / 100 * applied).toLocaleString('ko-KR')}원</p>
            )}
            <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2 rounded-lg border p-3 text-sm text-muted-foreground">
        <span>기준환율 {rate.rate.toLocaleString('ko-KR')}원/元 {rate.date ? '· ' + rate.date : '· 임시값'}</span>
        <span>원화 환산 {applied?.toLocaleString('ko-KR')}원/元 · 기준환율 × 1.05</span>
        <span>원화는 예산용 환산액이에요.</span>
      </div>
      {data.unknownDebits > 0 && <p role="status" className="text-sm">원가 확인이 필요한 구매 차감 {data.unknownDebits}건이 있어요.</p>}
      <section className="space-y-3 rounded-lg border p-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 className="text-base font-medium">대량결제대기</h2>
          <label className="text-sm">송금 계산 기준일
            <input className={inputClass} type="date" required min={data.asOf} value={asOf} onChange={(event) => setAsOf(event.target.value)} />
          </label>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-muted-foreground"><tr><th>구입관리코드</th><th>상품</th><th>미결제금액</th><th>결제 예정일</th></tr></thead>
            <tbody>
              {bulk.length === 0 && <tr><td colSpan={4} className="py-2">대량결제대기 건이 없어요.</td></tr>}
              {bulk.map((row) => (
                <tr key={row.key} className="border-t">
                  <td className="py-2">{row.code ?? '—'}</td><td>{row.name}</td>
                  <td>{row.amountCents === null ? '원가 확인' : yuan(row.amountCents)}</td><td>{row.due ?? '미정'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="space-y-3 rounded-lg border p-4">
          <h2 className="text-base font-medium">SSJ 선충전·송금 기록</h2>
          <EventForm unavailable={!data.openingAt} />
          {!data.openingAt && <p className="text-xs text-muted-foreground">
            마감 잔액 설정을 마치면 거래를 등록할 수 있어요.
          </p>}
        </section>
        <section className="space-y-3 rounded-lg border p-4">
          <h2 className="text-base font-medium">월별 상품 발주 순위</h2>
          <p className="text-xs text-muted-foreground">{rawRankings?.months.length
            ? '구매현황 최종 반영 ' + dateTime.format(new Date(rawRankings.updatedAt)) : '구매 차감 장부의 수량 기준'}</p>
          {ranked ? (
            <>
              <label className="text-sm">발주 월
                <select className={inputClass} value={ranked.month} onChange={(event) => setMonth(event.target.value)}>
                  {rankings.map(({ month }) => <option key={month}>{month}</option>)}
                </select>
              </label>
              <ol className="max-h-72 divide-y overflow-auto text-sm">
                {ranked.products.map(([name, quantity], index) => (
                  <li key={name} className="flex items-baseline justify-between gap-3 py-2">
                    <span>{index + 1}. {name}</span><span className="shrink-0 tabular-nums">{quantity.toLocaleString('ko-KR')}개</span>
                  </li>
                ))}
              </ol>
            </>
          ) : <p className="text-sm text-muted-foreground">집계할 구매 내역이 없어요.</p>}
        </section>
      </div>
      <section className="space-y-3 rounded-lg border p-4">
        <h2 className="text-base font-medium">거래내역</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-muted-foreground"><tr><th>거래일</th><th>유형</th><th>계정 반영액</th><th>선충전금 변동</th><th>메모</th></tr></thead>
            <tbody>
              {data.events.length === 0 && <tr><td colSpan={5} className="py-2">등록된 거래가 없어요.</td></tr>}
              {data.events.map((event) => (
                <tr className="border-t" key={event.id}>
                  <td className="py-2">{dateTime.format(new Date(event.occurredAt))}</td>
                  <td>{({ opening: '기초 정산', advance: 'SSJ 선충전', remittance: '우리 회사 송금' })[event.kind]}</td>
                  <td>{yuan(event.accountCents)}</td>
                  <td>{yuan(event.kind === 'remittance' ? -event.debtCents : event.debtCents)}</td>
                  <td>{event.memo ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {!data.openingAt && canOpen && (
        <details className="rounded-lg border p-4">
          <summary className="cursor-pointer text-sm font-medium">마감 잔액 설정</summary>
          <div className="mt-3 max-w-xl">
            <EventForm opening />
          </div>
        </details>
      )}
    </section>
  )
}
