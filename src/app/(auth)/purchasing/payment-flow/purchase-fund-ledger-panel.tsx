'use client'

import { useState, useTransition, type FormEvent } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { Loader2, Plus, Trash2, WalletCards } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { CnyKrwReferenceRate } from '@/lib/new-products/cny-cost'
import { calculatePurchaseFundDeposit } from '@/lib/purchasing/purchase-fund-rate'
import { calculateAppliedPurchaseExchangeRateKrw } from '@/lib/purchasing/purchase-costs'
import type {
  PurchaseFundLedgerData,
  PurchaseFundManualEntryType,
} from '@/lib/purchasing/purchase-fund-ledger'
import { MonthlyFundDashboard } from './monthly-fund-dashboard'
import { ChinaFundStatementPanel } from './china-fund-statement-panel'
import { cancelUnpurchasedDebit } from './ssj-fund-actions'

export function PurchaseFundLedgerPanel({
  data,
  exchangeRateReference,
  previewOnly = false,
  agencyOnly = false,
  canCancelUnpurchased = false,
}: {
  data: PurchaseFundLedgerData
  exchangeRateReference: CnyKrwReferenceRate
  previewOnly?: boolean
  agencyOnly?: boolean
  canCancelUnpurchased?: boolean
}) {
  const router = useRouter()
  const [isCancellingDebit, startCancelDebit] = useTransition()
  const [open, setOpen] = useState(false)
  const [entryType, setEntryType] = useState<PurchaseFundManualEntryType>('deposit')
  const [occurredOn, setOccurredOn] = useState(todayKst())
  const [amountKrw, setAmountKrw] = useState('')
  const [amountCny, setAmountCny] = useState('')
  const [netCny, setNetCny] = useState('')
  const [personalCny, setPersonalCny] = useState('')
  const remittance = agencyOnly ? calculatePurchaseFundDeposit(
    parseFormattedNumber(amountCny), 0, parseFormattedNumber(personalCny),
    netCny ? parseFormattedNumber(netCny) : undefined,
  ) : null
  const [memo, setMemo] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()
  const summary = data.summary
  const appliedExchangeRate = calculateAppliedPurchaseExchangeRateKrw(exchangeRateReference.rate)

  function resetForm() {
    setEntryType('deposit')
    setOccurredOn(todayKst())
    setAmountKrw('')
    setAmountCny('')
    setNetCny('')
    setPersonalCny('')
    setMemo('')
    setError(null)
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const parsedKrw = amountKrw.trim() ? parseFormattedNumber(amountKrw) : 0
    const parsedCny = remittance?.creditedCny ?? parseFormattedNumber(amountCny)
    if (!Number.isFinite(parsedKrw) || parsedKrw < (remittance ? 1 : 0)) {
      setError('입금액(원화)을 올바르게 입력해주세요.')
      return
    }
    if (remittance && remittance.feeCny < 0) {
      setError('수수료 차감 후 입금액은 수수료 차감 전 금액 이하여야 합니다.')
      return
    }
    if (!Number.isFinite(parsedCny) || parsedCny <= 0) {
      setError('입금액(위안화)을 올바르게 입력해주세요.')
      return
    }

    setError(null)
    startTransition(async () => {
      const response = await fetch('/api/purchasing/payment-flow/fund-entries', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entryType,
          occurredOn,
          amountKrw: parsedKrw,
          amountCny: parsedCny,
          ...(remittance && { remittance: {
            receivedCny: remittance.receivedCny,
            feePercent: remittance.feePercent,
            personalCny: remittance.personalCny,
            netCny: netCny ? remittance.netCny : undefined,
          } }),
          memo: memo.trim() || null,
        }),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        setError(body.error ?? '입금 내역을 저장하지 못했습니다.')
        return
      }

      setOpen(false)
      resetForm()
      toast.success(agencyOnly ? '송금 내역을 저장했습니다.' : entryType === 'opening_balance' ? '기초잔액을 저장했습니다.' : '입금 내역을 저장했습니다.')
      router.refresh()
    })
  }

  function voidEntry(id: string) {
    if (!window.confirm(agencyOnly ? '이 송금 내역을 취소할까요?' : '이 입금 내역을 취소할까요? 잔액에서도 제외됩니다.')) return
    startTransition(async () => {
      const response = await fetch(`/api/purchasing/payment-flow/fund-entries/${id}`, {
        method: 'DELETE',
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        toast.error(body.error ?? '입금 내역을 취소하지 못했습니다.')
        return
      }
      toast.success(agencyOnly ? '송금 내역을 취소했습니다.' : '입금 내역을 취소했습니다.')
      router.refresh()
    })
  }

  const creditDialog = (
        <Dialog.Root
          open={open}
          onOpenChange={(nextOpen) => {
            setOpen(nextOpen)
            if (nextOpen) resetForm()
          }}
        >
          <Dialog.Trigger
            render={(props) => (
              <Button {...props} type="button" size="sm" disabled={previewOnly}>
                <Plus />
                {agencyOnly ? '송금내역 추가' : '입금내역 추가'}
              </Button>
            )}
          />
          <Dialog.Portal>
            <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40" />
            <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[min(480px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-lg border bg-background p-5 shadow-xl">
              <Dialog.Title className="text-base font-semibold">{agencyOnly ? '구매대행 송금 등록' : '입금내역 추가'}</Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-muted-foreground">
                {agencyOnly
                  ? '구매대행 수수료와 개인 제외액을 뺀 현지 계좌 입금액을 기록합니다.'
                  : '실제 입금액을 기록합니다. 기초잔액을 등록하면 해당 잔액부터 새로 시작합니다.'}
              </Dialog.Description>
              <form onSubmit={submit} className="mt-4 space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  {!agencyOnly && <div className="space-y-1.5">
                    <Label htmlFor="purchase-fund-entry-type">구분</Label>
                    <select
                      id="purchase-fund-entry-type"
                      value={entryType}
                      onChange={(event) => setEntryType(event.target.value as PurchaseFundManualEntryType)}
                      className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
                      disabled={isPending}
                    >
                      <option value="deposit">입금</option>
                      <option value="opening_balance">기초잔액</option>
                    </select>
                  </div>}
                  <div className="space-y-1.5">
                    <Label htmlFor="purchase-fund-date">입금일</Label>
                    <Input
                      id="purchase-fund-date"
                      type="date"
                      value={occurredOn}
                      onChange={(event) => setOccurredOn(event.target.value)}
                      required
                      disabled={isPending}
                    />
                  </div>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="purchase-fund-krw">{remittance ? '보낸 원화 *' : '입금액 (원화, 선택)'}</Label>
                    <div className="relative">
                      <Input
                        id="purchase-fund-krw"
                        inputMode="numeric"
                        value={amountKrw}
                        onChange={(event) => setAmountKrw(formatIntegerInput(event.target.value))}
                        className="pr-8 text-right tabular-nums"
                        placeholder="0"
                        disabled={isPending}
                      />
                      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">원</span>
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="purchase-fund-cny">{remittance ? '받은 위안화 (수수료 차감 전) *' : '입금액 (위안화) *'}</Label>
                    <div className="relative">
                      <Input
                        id="purchase-fund-cny"
                        inputMode="decimal"
                        value={amountCny}
                        onChange={(event) => setAmountCny(formatDecimalInput(event.target.value))}
                        className="pr-8 text-right tabular-nums"
                        placeholder="0"
                        required
                        disabled={isPending}
                      />
                      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">元</span>
                    </div>
                  </div>
                </div>
                {remittance && <div className="grid grid-cols-2 gap-3">
                  <label className="grid gap-1.5 text-sm">개인 제외액 (위안)
                    <Input inputMode="decimal" value={personalCny} placeholder="0"
                      onChange={(event) => setPersonalCny(formatDecimalInput(event.target.value))} disabled={isPending} />
                  </label>
                  <label className="grid gap-1.5 text-sm">수수료 차감 후 실제 입금액 (위안) *
                    <Input inputMode="decimal" value={netCny} placeholder="0" required
                      onChange={(event) => setNetCny(formatDecimalInput(event.target.value))} disabled={isPending} />
                  </label>
                  <p className="col-span-2 text-sm text-muted-foreground">
                    {netCny && <>수수료 {formatCny(remittance.feeCny)} 元 · 개인 제외 후 입금액 <strong>{formatCny(remittance.creditedCny)} 元</strong></>}
                  </p>
                </div>}
                <div className="space-y-1.5">
                  <Label htmlFor="purchase-fund-memo">메모</Label>
                  <Input
                    id="purchase-fund-memo"
                    value={memo}
                    onChange={(event) => setMemo(event.target.value)}
                    maxLength={500}
                    placeholder="예: 9월 1차 구매대금 입금"
                    disabled={isPending}
                  />
                </div>
                {error ? <p className="text-sm text-destructive">{error}</p> : null}
                <div className="flex justify-end gap-2">
                  <Dialog.Close
                    render={(props) => (
                      <Button {...props} type="button" variant="outline" disabled={isPending}>취소</Button>
                    )}
                  />
                  <Button type="submit" disabled={isPending}>
                    {isPending ? <Loader2 className="animate-spin" /> : null}
                    저장
                  </Button>
                </div>
              </form>
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
  )

  if (agencyOnly) {
    const entries = data.agencyRemittances ?? []
    return <section className="space-y-4 rounded-lg border bg-background p-4" aria-label="구매대행 송금 기록">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">구매대행 송금 기록</h2>
        {creditDialog}
      </div>
      {entries.length ? <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap text-sm">
          <thead className="bg-muted text-left"><tr>
            {['입금일', '보낸 원화', '받은 위안화', '구매대행 수수료', '수수료 차감 후 입금액', '개인 제외액', '개인 제외 후 입금액', '메모', '관리'].map((label) =>
              <th key={label} className="px-3 py-2 font-medium">{label}</th>)}
          </tr></thead>
          <tbody>{entries.map((entry) => <tr key={entry.id} className="border-b last:border-0">
            <td className="px-3 py-2">{entry.occurredOn}</td>
            <td className="px-3 py-2">{entry.amountKrw.toLocaleString('ko-KR')}원</td>
            <td className="px-3 py-2">{formatCny(entry.receivedCny)} 元</td>
            <td className="px-3 py-2">{formatCny(entry.feeCny)} 元 ({entry.feePercent}%)</td>
            <td className="px-3 py-2">{formatCny(entry.receivedCny - entry.feeCny)} 元</td>
            <td className="px-3 py-2">{formatCny(entry.personalCny)} 元</td>
            <td className="px-3 py-2 font-medium">{entry.creditedCny === null ? '—' : formatCny(entry.creditedCny) + ' 元'}</td>
            <td className="px-3 py-2">{entry.memo}</td>
            <td className="px-3 py-2"><Button type="button" size="icon-sm" variant="ghost" disabled={isPending || previewOnly}
              onClick={() => voidEntry(entry.id)} aria-label="송금 내역 취소"><Trash2 /></Button></td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="text-sm text-muted-foreground">등록된 송금 내역이 없습니다.</p>}
    </section>
  }

  return (
    <section className="space-y-4 rounded-lg border bg-background p-4" aria-label="발주금액 및 입금 잔액 현황">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <WalletCards className="size-4" />
            발주금액 · 입금/잔액 현황
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            입금은 직접 기록하며, 2026년 11월 1일 이후 발주 중 구매완료된 건부터 자동 차감됩니다. 발주요청 단계에서는 차감하지 않습니다.
          </p>
          <p className="mt-1 text-xs text-muted-foreground">이전 출고완료 내역은 발주 정보로 추정하며, 연결 정보가 없는 경우 금액이 중복될 수 있습니다.</p>
        </div>
        {creditDialog}
      </div>

      <div className="rounded-md border bg-muted/30 px-3 py-2.5 text-xs" aria-label="발주금액 계산 환율">
        <div className="flex flex-wrap gap-x-6 gap-y-1">
          <p>
            <span className="text-muted-foreground">현재 조회 기준환율 </span>
            <span className="font-semibold tabular-nums">{formatRate(exchangeRateReference.rate)}원/元</span>
            <span className="ml-1 text-muted-foreground">
              {exchangeRateReference.source === 'fallback'
                ? '(환율 조회 실패 · 임시값)'
                : exchangeRateReference.date ? `(고시일 ${exchangeRateReference.date})` : ''}
            </span>
          </p>
          <p>
            <span className="text-muted-foreground">원화 계산 적용환율 </span>
            <span className="font-semibold tabular-nums">{appliedExchangeRate === null ? '-' : formatRate(appliedExchangeRate)}원/元</span>
            <span className="ml-1 text-muted-foreground">(기준환율 × 1.05)</span>
          </p>
        </div>
        <p className="mt-1 text-muted-foreground">기존 발주에 저장된 환율이 있으면 해당 환율을 우선 적용합니다.</p>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <FundSummaryCard
          label="누적 입금 (위안화 기준)"
          amountKrw={summary.totalDepositedKrw}
          amountCny={summary.totalDepositedCny}
          partialCny={summary.knownDepositedCny}
          unknownReason={summary.missingCnyDepositCount > 0
            ? `위안화 금액 누락 입금 ${summary.missingCnyDepositCount.toLocaleString('ko-KR')}건`
            : null}
          tone="credit"
        />
        <FundSummaryCard
          label="발주 차감 (위안화 기준)"
          amountKrw={summary.totalDebitedKrw}
          amountCny={summary.totalDebitedCny}
          partialCny={summary.knownDebitedCny}
          unknownReason={summary.missingCostOrderCount > 0
            ? `원가 또는 중복·기초잔액 확인 필요 ${summary.missingCostOrderCount.toLocaleString('ko-KR')}건`
            : null}
          tone="debit"
        />
        <FundSummaryCard
          label="현재 잔액 (위안화 기준)"
          amountKrw={summary.balanceKrw}
          amountCny={summary.balanceCny}
          partialCny={summary.knownBalanceCny}
          showKrw={summary.totalDepositedKrw !== 0 || summary.totalDepositedCny === 0}
          unknownReason={[
            summary.missingCnyDepositCount > 0
              ? `위안화 누락 입금 ${summary.missingCnyDepositCount.toLocaleString('ko-KR')}건`
              : null,
            summary.missingCostOrderCount > 0
              ? `원가 또는 중복·기초잔액 확인 필요 ${summary.missingCostOrderCount.toLocaleString('ko-KR')}건`
              : null,
          ].filter(Boolean).join(' · ') || null}
          tone={summary.balanceCny !== null && summary.balanceCny < 0 ? 'debit' : 'balance'}
        />
      </div>

      <MonthlyFundDashboard monthly={data.monthly} />

      <details className="rounded-lg border p-3">
        <summary className="cursor-pointer text-sm font-semibold">입금 기록 · 중국 입금표</summary>
        <div className="mt-4 space-y-4">
          <details>
            <summary className="cursor-pointer text-sm font-semibold">입금 기록 관리</summary>
            <div className="mt-2 divide-y rounded-md border">
              {data.entries.filter((entry) => entry.isManualCredit).map((entry) => (
                <div key={entry.id} className="flex items-center justify-between gap-3 p-3 text-sm">
                  <div><span>{entry.occurredOn} · {entryTypeLabel(entry.entryType)}</span><span className="ml-2 text-muted-foreground">{entry.detail}</span></div>
                  <div className="flex items-center gap-2"><LedgerAmount amountCny={entry.amountCny} amountKrw={entry.amountKrw} /><Button type="button" size="icon-sm" variant="ghost" onClick={() => voidEntry(entry.id)} disabled={isPending} aria-label="입금 내역 취소"><Trash2 /></Button></div>
                </div>
              ))}
            </div>
          </details>
          {previewOnly ? <p className="text-sm text-muted-foreground">미리보기에서는 입금 내역을 변경할 수 없습니다.</p> : <ChinaFundStatementPanel purchaseDeductionCny={summary.totalDebitedCny} />}
        </div>
      </details>

      {(
        (summary.totalDepositedCny === 0 && summary.totalDebitedCny !== null && summary.totalDebitedCny > 0)
        || summary.missingCnyDepositCount > 0
        || summary.missingCostOrderCount > 0
      ) ? (
        <aside aria-label="정산 참고" className="border-t pt-3">
          <div className="space-y-1.5 text-[11px] leading-4">
            {summary.totalDepositedCny === 0 && summary.totalDebitedCny !== null && summary.totalDebitedCny > 0 ? (
              <p className="rounded-sm border border-blue-100 bg-blue-50/50 px-2 py-1.5 text-blue-800">
                기존 발주 차감만 먼저 불러왔습니다. 실제 잔액부터 관리하려면 `입금내역 추가`에서 `기초잔액`을 한 번 등록해주세요.
              </p>
            ) : null}
            {summary.missingCnyDepositCount > 0 || summary.missingCostOrderCount > 0 ? (
              <p className="rounded-sm border border-amber-100 bg-amber-50/50 px-2 py-1.5 text-amber-800">
                {summary.missingCnyDepositCount > 0
                  ? `위안화 금액 누락 입금 ${summary.missingCnyDepositCount.toLocaleString('ko-KR')}건이 있어 누적 입금액과 잔액을 확정할 수 없습니다. `
                  : null}
                {summary.missingCostOrderCount > 0
                  ? `확인 필요 발주 ${summary.missingCostOrderCount.toLocaleString('ko-KR')}건은 표시된 차감액과 잔액에서 제외되어 있습니다. 확인된 금액만 반영한 잠정 금액이며 실제 잔액과 다를 수 있습니다.`
                  : null}
              </p>
            ) : null}
            {data.missingDebitItems?.length ? (
              <div className="rounded-sm border border-amber-200 bg-amber-50/30 px-3 py-2" aria-label="차감에서 제외된 발주 내역">
                <p className="font-semibold">차감에서 제외된 발주</p>
                <ul className="mt-2 space-y-2">
                  {data.missingDebitItems.map((item) => (
                    <li key={item.id} className="border-t border-amber-200 pt-2 first:border-0 first:pt-0">
                      <p className="text-muted-foreground">{item.occurredOn}{item.supplierOrderNumber ? ` · 주문번호 ${item.supplierOrderNumber}` : ''}</p>
                      {item.products.map((product, index) => (
                        <p key={`${product.sku}-${index}`} className="font-medium">
                          {product.productName}{product.optionName ? ` · ${product.optionName}` : ''}{product.sku ? ` (${product.sku})` : ''}
                        </p>
                      ))}
                      <p className="text-amber-800">{item.reason}</p>
                      {canCancelUnpurchased && item.canVoid && !previewOnly && (
                        <Button type="button" size="sm" variant="outline" disabled={isCancellingDebit}
                          aria-label={`미구매로 취소 ${item.products[0]?.sku ?? ''}`}
                          onClick={() => {
                            if (!window.confirm(`${item.products[0]?.sku ?? ''} 차감 기록을 미구매로 취소할까요?`)) return
                            startCancelDebit(async () => {
                              const result = await cancelUnpurchasedDebit(item.id)
                              if (result.error) toast.error(result.error)
                              else toast.success('미구매 차감 기록을 취소했어요.')
                            })
                          }}>
                          미구매로 취소
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {data.requestReviewItems?.length ? (
              <details className="rounded-sm border px-2 py-1.5">
                <summary className="cursor-pointer font-medium">중복·기초잔액 확인이 필요한 발주 {data.requestReviewItems.length.toLocaleString('ko-KR')}건</summary>
                <ul className="mt-1 max-h-64 space-y-1 overflow-y-auto">{data.requestReviewItems.map((item) => <li key={item.id}>{item.occurredOn} · {item.productName} ({item.sku}) · {item.reason}</li>)}</ul>
              </details>
            ) : null}
          </div>
        </aside>
      ) : null}
    </section>
  )
}

function FundSummaryCard({
  label,
  amountKrw,
  amountCny,
  partialCny,
  showKrw = true,
  unknownReason,
  tone,
}: {
  label: string
  amountKrw: number
  amountCny: number | null
  partialCny: number
  showKrw?: boolean
  unknownReason: string | null
  tone: 'credit' | 'debit' | 'balance'
}) {
  const color = tone === 'credit'
    ? 'text-emerald-700'
    : tone === 'debit'
      ? 'text-red-700'
      : 'text-foreground'
  return (
    <div className="rounded-md border bg-muted/20 p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`mt-1 text-xl font-semibold tabular-nums ${color}`}>
        {`${formatCny(amountCny ?? partialCny)} 元`}
      </p>
      {amountCny === null ? <p className="mt-1 text-xs font-medium text-amber-700">확인된 내역만 반영한 잠정 금액</p> : null}
      {showKrw ? <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">{formatKrw(amountKrw)}</p> : <p className="mt-0.5 text-xs text-muted-foreground">원화 입금액 미입력</p>}
      {amountCny === null && unknownReason ? (
        <p className="mt-1 text-[11px] leading-4 text-amber-700">{unknownReason}</p>
      ) : null}
    </div>
  )
}

function LedgerAmount({
  amountCny,
  amountKrw,
  className = '',
}: {
  amountCny: number | null
  amountKrw: number
  className?: string
}) {
  return (
    <span className={className}>
      <span className="block font-medium">
        {amountCny === null ? '위안화 금액 확인 필요' : `${formatCny(amountCny)} 元`}
      </span>
      <span className="mt-0.5 block text-[11px] font-normal text-muted-foreground">{formatKrw(amountKrw)}</span>
    </span>
  )
}

function entryTypeLabel(value: PurchaseFundLedgerData['entries'][number]['entryType']) {
  if (value === 'deposit') return '입금'
  if (value === 'opening_balance') return '기초잔액'
  return '발주 차감'
}

function parseFormattedNumber(value: string) {
  return Number(value.replace(/,/g, '').trim())
}

function formatIntegerInput(value: string) {
  const digits = value.replace(/[^0-9]/g, '')
  return digits ? Number(digits).toLocaleString('ko-KR') : ''
}

function formatDecimalInput(value: string) {
  const normalized = value.replace(/[^0-9.]/g, '')
  const [integer = '', ...decimalParts] = normalized.split('.')
  const formattedInteger = integer ? Number(integer).toLocaleString('ko-KR') : ''
  if (decimalParts.length === 0) return formattedInteger
  return `${formattedInteger}.${decimalParts.join('').slice(0, 2)}`
}

function formatKrw(value: number) {
  return `${Math.round(value).toLocaleString('ko-KR')}원`
}

function formatCny(value: number) {
  return value.toLocaleString('ko-KR', { maximumFractionDigits: 2 })
}

function formatRate(value: number) {
  return value.toLocaleString('ko-KR', { maximumFractionDigits: 2 })
}

function todayKst() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}


