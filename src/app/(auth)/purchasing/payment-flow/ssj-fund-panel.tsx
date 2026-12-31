'use client'

import { useActionState, useRef, useState } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import type { CnyKrwReferenceRate } from '@/lib/new-products/cny-cost'
import type { SsjFundData } from '@/lib/purchasing/ssj-fund'
import { calculateSsjDirectDeposit, calculateSsjUsdRemittance, splitSsjDirectDeposit } from '@/lib/purchasing/ssj-remittance'
import { deleteSsjFundEvent, recheckSsjFundDebits, saveSsjFundEvent } from './ssj-fund-actions'
import { parseRemittanceReceipts } from '@/lib/purchasing/ssj-remittance-receipts'
import { PurchaseExchangeRate } from './purchase-exchange-rate'

const yuan = (cents: number) => (cents / 100).toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' 元'
const dateTime = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Seoul' })
const koreaDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' })
const inputClass = 'block w-full rounded-md border bg-background px-2.5 py-2 text-sm'
const buttonClass = 'rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50'
const summaryCardClass = 'rounded-lg border bg-muted/20 p-4'

function pendingTotal(rows: SsjFundData['pending']) {
  return rows.some((row) => row.amountCents === null)
    ? null : rows.reduce((total, row) => total + (row.amountCents ?? 0), 0)
}

function PendingPurchaseTable({ rows, showDueDate = false }: {
  rows: SsjFundData['pending']; showDueDate?: boolean
}) {
  const columns = [
    { key: 'code', label: '구입관리코드', className: 'whitespace-nowrap py-2 pr-3' },
    { key: 'name', label: '상품', className: 'pr-3' },
    { key: 'amountCents', label: '미결제금액', className: 'whitespace-nowrap pr-3 text-right' },
  ] as const
  const [sort, setSort] = useState<{ key: typeof columns[number]['key']; descending: boolean } | null>(null)
  const sortedRows = sort ? [...rows].sort((a, b) => {
    const left = a[sort.key]
    const right = b[sort.key]
    if (left === null) return right === null ? 0 : 1
    if (right === null) return -1
    const comparison = typeof left === 'number' && typeof right === 'number'
      ? left - right
      : String(left).localeCompare(String(right), 'ko-KR', { numeric: true })
    return sort.descending ? -comparison : comparison
  }) : rows

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-muted-foreground"><tr>
          {columns.map(({ key, label, className }) => (
            <th key={key} scope="col" className={className}
              aria-sort={sort?.key === key ? (sort.descending ? 'descending' : 'ascending') : undefined}>
              <button type="button" className="inline-flex items-center gap-1 rounded hover:text-foreground focus-visible:outline-2"
                onClick={() => setSort((previous) => ({ key, descending: previous?.key === key && !previous.descending }))}>
                {label}
                <span aria-hidden="true">{sort?.key === key ? (sort.descending ? '↓' : '↑') : '↕'}</span>
              </button>
            </th>
          ))}
          {showDueDate && <th scope="col" className="whitespace-nowrap">결제 예정일</th>}
        </tr></thead>
        <tbody>
          {sortedRows.map((row) => (
            <tr key={row.key} className="border-t">
              <td className="whitespace-nowrap py-2 pr-3">{row.code ?? '—'}</td>
              <td className="min-w-32 pr-3">{row.name}</td>
              <td className="whitespace-nowrap pr-3 text-right tabular-nums">{row.amountCents === null ? '원가 확인' : yuan(row.amountCents)}</td>
              {showDueDate && <td className="whitespace-nowrap">{row.due ?? '미정'}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function PendingPurchaseDetails({ label, title, amount, rows, showDueDate }: {
  label: string; title: string; amount: string; rows: SsjFundData['pending']; showDueDate?: boolean
}) {
  return (
    <Dialog.Root>
      <Dialog.Trigger className="rounded-md border bg-muted/20 p-3 text-left hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring">
        <span className="block text-sm text-muted-foreground">{label}</span>
        <span className="mt-1 block font-medium tabular-nums">{amount}</span>
        <span className="mt-1 block text-xs text-muted-foreground">목록 보기 · {rows.length}건</span>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-[60] bg-black/40" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-[60] max-h-[85dvh] w-[calc(100%-2rem)] max-w-2xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border bg-background p-5 shadow-xl">
          <div className="flex items-center justify-between gap-3">
            <Dialog.Title className="text-lg font-semibold">{title}</Dialog.Title>
            <Dialog.Close className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted">닫기</Dialog.Close>
          </div>
          <Dialog.Description className="my-3 text-sm tabular-nums text-muted-foreground">
            {rows.length}건 · 합계 {amount}
          </Dialog.Description>
          {rows.length === 0
            ? <p className="text-sm text-muted-foreground">{title}에 표시할 건이 없어요.</p>
            : <PendingPurchaseTable rows={rows} showDueDate={showDueDate} />}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function UnpaidBalance({ pending, unpaid }: {
  pending: SsjFundData['pending']; unpaid: number | null
}) {
  const bulk = pending.filter((row) => row.bulk)
  const regular = pending.filter((row) => !row.bulk)
  const regularCents = pendingTotal(regular)
  const bulkCents = pendingTotal(bulk)
  const regularAmount = regularCents === null ? '원가 확인 필요' : yuan(regularCents)
  const bulkAmount = bulkCents === null ? '원가 확인 필요' : yuan(bulkCents)
  return (
    <Dialog.Root>
      <Dialog.Trigger className={`${summaryCardClass} order-2 text-left hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring`}>
        <span className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
          <span>발주 미결제 잔액</span>
          <span className="text-xs font-medium text-foreground">상세 보기 →</span>
        </span>
        <span className="mt-1 block text-2xl font-semibold tabular-nums">{unpaid === null ? '확인 필요' : yuan(unpaid)}</span>
        <span className="mt-3 grid gap-1 border-t pt-2 text-xs">
          <span className="flex flex-wrap justify-between gap-x-2">
            <span className="text-muted-foreground">일반 발주 미결제</span>
            <span className="tabular-nums">{regularAmount}</span>
          </span>
          <span className="flex flex-wrap justify-between gap-x-2">
            <span className="text-muted-foreground">대량결제대기</span>
            <span className="tabular-nums">{bulkAmount}</span>
          </span>
        </span>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 max-h-[85dvh] w-[calc(100%-2rem)] max-w-2xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border bg-background p-5 shadow-xl">
          <div className="flex items-center justify-between gap-3">
            <Dialog.Title className="text-lg font-semibold">발주 미결제 잔액 상세</Dialog.Title>
            <Dialog.Close className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted">닫기</Dialog.Close>
          </div>
          <div className="my-4 grid grid-cols-2 gap-3">
            <PendingPurchaseDetails label="일반 발주 미결제" title="일반 발주 미결제 목록" amount={regularAmount} rows={regular} />
            <PendingPurchaseDetails label="대량결제대기 합계" title="대량결제대기 목록" amount={bulkAmount} rows={bulk} showDueDate />
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

type SsjEvent = SsjFundData['events'][number]

const formatRate = (value: number, decimals: number) => value.toLocaleString('ko-KR', {
  minimumFractionDigits: decimals, maximumFractionDigits: 4,
})

function CompanyRemittanceDetails({ event }: { event: SsjEvent }) {
  const stored = event.remittanceConversion
  const conversion = stored && 'amountKrw' in stored ? stored : null
  const usdConversion = conversion && 'usdCents' in conversion ? conversion : null
  const legacyConversion = conversion && 'rateKrwPerYuan' in conversion ? conversion : null
  const rows = [
    ['등록 일시', dateTime.format(new Date(event.occurredAt))],
    ...(conversion ? [['원화 송금 원금', conversion.amountKrw.toLocaleString('ko-KR') + '원']] : []),
    ...(usdConversion ? [
      ['송금 원금 (USD)', (usdConversion.usdCents / 100).toLocaleString('ko-KR', { minimumFractionDigits: 2 })],
      ['한국 송금환율 (원/USD)', formatRate(usdConversion.krwPerUsd, 2)],
      ['중국 적용 환율 (元/USD)', formatRate(usdConversion.cnyPerUsd, 4)],
      ['위안화 환전액', yuan(usdConversion.convertedCents)],
      ['중국 측 수수료', yuan(usdConversion.chinaFeeCents)],
    ] : []),
    ...(legacyConversion ? [['당시 적용 환율 (원/元)', formatRate(legacyConversion.rateKrwPerYuan, 2)]] : []),
    ...(conversion ? [
      ['업체 수수료 차감 전', yuan(conversion.grossCents)],
      ['업체 수수료율', conversion.feePercent + '%'],
      ['업체 수수료', yuan(conversion.feeCents)],
    ] : []),
    ...(conversion ? [['수수료 차감 후', yuan(conversion.netCents)]] : []),
    ['선충전금 상환액', yuan(event.debtCents)],
    ['계정 입금액', yuan(event.accountCents)],
    ...(event.memo ? [['메모', event.memo]] : []),
  ]

  return (
    <Dialog.Root>
      <Dialog.Trigger className="rounded text-left font-medium underline underline-offset-4 hover:text-primary focus-visible:outline-2">
        우리 회사 입금
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 max-h-[85dvh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border bg-background p-5 shadow-xl">
          <div className="flex items-center justify-between gap-3">
            <Dialog.Title className="text-lg font-semibold">우리 회사 입금 상세</Dialog.Title>
            <Dialog.Close className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted">닫기</Dialog.Close>
          </div>
          {!conversion && <Dialog.Description className="mt-3 text-sm text-muted-foreground">이 거래에는 환율과 수수료 정보가 저장되어 있지 않습니다.</Dialog.Description>}
          <dl className="mt-3 divide-y text-sm">
            {rows.map(([label, value]) => (
              <div key={label} className="flex items-start justify-between gap-4 py-2">
                <dt className="shrink-0 text-muted-foreground">{label}</dt>
                <dd className="min-w-0 break-words text-right tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}


function EventForm({ opening = false, unavailable = false, onPreviewSave, outstandingAdvanceCents = 0 }: {
  opening?: boolean; unavailable?: boolean; onPreviewSave?: (event: SsjEvent) => void; outstandingAdvanceCents?: number
}) {
  const [kind, setKind] = useState('advance')
  const [remittanceAmount, setRemittanceAmount] = useState('')
  const [feePercent, setFeePercent] = useState('')
  const [koreanPhoto, setKoreanPhoto] = useState<File>()
  const [chinesePhoto, setChinesePhoto] = useState<File>()
  const [readingReceipts, setReadingReceipts] = useState(false)
  const [receiptMessage, setReceiptMessage] = useState('')
  const [receiptNeedsReview, setReceiptNeedsReview] = useState(false)
  const [receipt, setReceipt] = useState({ usd: '', cnyAfterBankFee: '', chinaFeeCny: '' })
  const eventId = useRef<HTMLInputElement>(null)
  const isDirectDeposit = !opening && kind === 'direct_deposit'
  const isOther = !opening && kind === 'other'
  const isRemittance = !opening && (kind === 'remittance' || isDirectDeposit)
  const usd = Number(receipt.usd)
  const rates = usd > 0 && receipt.cnyAfterBankFee !== '' && receipt.chinaFeeCny !== ''
    ? {
      krwPerUsd: Number(remittanceAmount) / usd,
      cnyPerUsd: (Number(receipt.cnyAfterBankFee) + Number(receipt.chinaFeeCny)) / usd,
      chinaFeeCny: Number(receipt.chinaFeeCny),
    }
    : null
  const conversion = isRemittance && remittanceAmount !== '' && feePercent !== ''
    ? isDirectDeposit ? calculateSsjDirectDeposit(Number(remittanceAmount), Number(feePercent))
      : rates ? calculateSsjUsdRemittance(Number(remittanceAmount), rates, Number(feePercent)) : null
    : null
  const repayment = conversion ? splitSsjDirectDeposit(conversion.netCents, outstandingAdvanceCents) : null
  const [state, action, pending] = useActionState<Awaited<ReturnType<typeof saveSsjFundEvent>>, FormData>(async (previous, form) => {
    if (onPreviewSave) {
      if (form.get('kind') !== 'remittance' || !conversion || !('usdCents' in conversion) || conversion.netCents <= 0 || !repayment) {
        return { error: '미리보기에서 우리 회사 입금 금액을 확인해 주세요.' }
      }
      const id = crypto.randomUUID()
      onPreviewSave({
        id, kind: 'remittance', accountCents: repayment.accountCents, debtCents: repayment.repaidCents,
        occurredAt: new Date().toISOString(), memo: String(form.get('memo') ?? '').trim() || null,
        remittanceConversion: conversion,
      })
      return { saved: id }
    }
    const result = await saveSsjFundEvent(previous, form)
    if (result.saved && !result.error && form.get('kind') !== 'advance') setRemittanceAmount('')
    return result
  }, {})
  async function readReceiptPhotos() {
    if (!koreanPhoto || !chinesePhoto || readingReceipts) return
    setReadingReceipts(true)
    setReceiptMessage('')
    try {
      const { createWorker, PSM } = await import('tesseract.js')
      async function recognize(image: File | HTMLCanvasElement, languages: string[]) {
        const worker = await createWorker(languages)
        try {
          await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK })
          return await worker.recognize(image)
        } finally {
          await worker.terminate()
        }
      }
      const koreanImage = await createImageBitmap(koreanPhoto)
      const canvas = document.createElement('canvas')
      try {
        const scale = Math.max(1, Math.min(3, 1800 / koreanImage.width))
        canvas.width = Math.round(koreanImage.width * scale)
        canvas.height = Math.round(koreanImage.height * scale)
        const context = canvas.getContext('2d')
        if (!context) throw new Error('사진을 열 수 없습니다.')
        context.drawImage(koreanImage, 0, 0, canvas.width, canvas.height)
      } finally {
        koreanImage.close()
      }
      const korean = await recognize(canvas, ['eng', 'kor'])
      const chinese = await recognize(chinesePhoto, ['chi_sim', 'eng'])
      const parsed = parseRemittanceReceipts(korean.data.text, chinese.data.text)
      setRemittanceAmount(String(parsed.amountKrw))
      setReceipt({ usd: String(parsed.usd), cnyAfterBankFee: String(parsed.cnyAfterBankFee), chinaFeeCny: String(parsed.chinaFeeCny) })
      if (!feePercent) setFeePercent('3')
      setReceiptNeedsReview(true)
      const koreanMessage = parsed.amountsAgree
        ? '사진에서 읽은 값입니다. 송금증과 계산 결과를 확인해 주세요.'
        : '송금증의 원화 금액 글자가 불명확해 USD × 송금환율로 채웠습니다. 원화 금액을 확인해 주세요.'
      setReceiptMessage(parsed.chinaAmountRounded
        ? `중국 정산표의 위안 단위 금액을 그대로 읽었습니다. ${koreanMessage}`
        : koreanMessage)
    } catch (error) {
      setReceiptMessage(error instanceof Error ? error.message : '사진을 읽지 못했습니다. 금액을 직접 입력해 주세요.')
    } finally {
      setReadingReceipts(false)
    }
  }

  return (
    <form action={action} onSubmit={() => {
      if (onPreviewSave) return
      const field = eventId.current
      if (field && (!field.value || state.saved === field.value)) field.value = crypto.randomUUID()
    }} className="space-y-3">
      <input ref={eventId} type="hidden" name="eventId" defaultValue="" />
      <fieldset disabled={unavailable || pending} className="space-y-3">
        {!opening ? (
          <label className="block text-sm">거래 유형
            <select className={inputClass} name="kind" value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="advance">SSJ 선충전</option>
              <option value="direct_deposit">SSJ 정상입금</option>
              <option value="remittance">우리 회사 입금</option>
              <option value="other">기타</option>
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
        {isOther ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm">계정 잔액 반영
              <select name="direction" className={inputClass} defaultValue="credit">
                <option value="credit">입금</option>
                <option value="debit">차감</option>
              </select>
            </label>
            <label className="block text-sm">금액 (元)
              <input type="number" name="amount" min="0.01" max="1000000000" step="0.01" className={inputClass} required />
            </label>
          </div>
        ) : isRemittance ? (
          <>
            {!isDirectDeposit && (
              <div className="space-y-2 rounded-md border p-3">
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="block text-sm">한국 송금증 사진
                    <input type="file" accept="image/*" className={inputClass} disabled={readingReceipts}
                      onChange={(event) => setKoreanPhoto(event.target.files?.[0])} />
                  </label>
                  <label className="block text-sm">중국 입금 내역 사진
                    <input type="file" accept="image/*" className={inputClass} disabled={readingReceipts}
                      onChange={(event) => setChinesePhoto(event.target.files?.[0])} />
                  </label>
                </div>
                <button type="button" className={buttonClass} disabled={!koreanPhoto || !chinesePhoto || readingReceipts}
                  onClick={() => void readReceiptPhotos()}>
                  {readingReceipts ? '사진 읽는 중…' : '사진에서 금액 읽기'}
                </button>
                {receiptMessage && <p role="status" className="text-sm">{receiptMessage}</p>}
                {receiptNeedsReview && (
                  <button type="button" className={inputClass} onClick={() => setReceiptNeedsReview(false)}>
                    사진과 입력한 금액을 확인했어요
                  </button>
                )}
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-sm">{isDirectDeposit ? 'SSJ 입금액 (元)' : '원화 송금 원금 (원)'}
                <input type="number" name="amount" min={isDirectDeposit ? '0.01' : '1'} max="1000000000" step={isDirectDeposit ? '0.01' : '1'} className={inputClass}
                  required value={remittanceAmount} onChange={(event) => setRemittanceAmount(event.target.value)} />
              </label>
              <label className="block text-sm">{isDirectDeposit ? 'SSJ 수수료율 (%)' : '업체 수수료율 (%)'}
                <input type="number" name="feePercent" min="0" max="100" step="0.01" className={inputClass}
                  required value={feePercent} onChange={(event) => setFeePercent(event.target.value)} />
              </label>
            </div>
            {!isDirectDeposit && (
              <>
                <p className="text-xs text-muted-foreground">송금 USD 전액이 중국에 도착한 거래에 사용하세요. 위안화 금액은 중국 측 수수료 차감 후, 업체 수수료 차감 전 금액을 입력하세요.</p>
                {onPreviewSave && (
                  <button type="button" className={inputClass} onClick={() => {
                    setRemittanceAmount('26904000')
                    setReceipt({ usd: '20000', cnyAfterBankFee: '133514', chinaFeeCny: '200' })
                    setFeePercent('3')
                  }}>이번 송금 예시 채우기</button>
                )}
                <div className="grid gap-3 sm:grid-cols-3">
                  {([
                    ['usd', '송금 원금 (USD)', '0.01'],
                    ['cnyAfterBankFee', '중국 환전 입금액 (元)', '0.01'],
                    ['chinaFeeCny', '중국 측 수수료 (元)', '0'],
                  ] as const).map(([key, label, min]) => (
                    <label key={key} className="block text-sm">{label}
                      <input type="number" min={min} step="0.01" className={inputClass} required value={receipt[key]}
                        onChange={(event) => setReceipt((current) => ({ ...current, [key]: event.target.value }))} />
                    </label>
                  ))}
                </div>
                <input type="hidden" name="krwPerUsd" value={rates?.krwPerUsd ?? ''} />
                <input type="hidden" name="cnyPerUsd" value={rates?.cnyPerUsd ?? ''} />
                <input type="hidden" name="chinaFeeCny" value={rates?.chinaFeeCny ?? ''} />
              </>
            )}
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-md bg-muted/40 p-3 text-sm tabular-nums" aria-live="polite">
              {conversion && 'usdCents' in conversion && (
                <>
                  <dt>한국 송금환율 (원/USD)</dt><dd className="text-right">{conversion.krwPerUsd.toLocaleString('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}</dd>
                  <dt>중국 적용 환율 (元/USD)</dt><dd className="text-right">{conversion.cnyPerUsd.toLocaleString('ko-KR', { minimumFractionDigits: 4, maximumFractionDigits: 4 })}</dd>
                  <dt>위안화 환전액</dt><dd className="text-right">{yuan(conversion.convertedCents)}</dd>
                  <dt>중국 측 수수료</dt><dd className="text-right">{yuan(conversion.chinaFeeCents)}</dd>
                </>
              )}
              <dt>수수료 차감 전</dt><dd className="text-right">{conversion ? yuan(conversion.grossCents) : '—'}</dd>
              <dt>수수료</dt><dd className="text-right">{conversion ? yuan(conversion.feeCents) : '—'}</dd>
              <dt>선충전금 상환액</dt><dd className="text-right">{repayment ? yuan(repayment.repaidCents) : '—'}</dd>
              <dt className="font-semibold">계정 입금액</dt><dd className="text-right font-semibold">
                {conversion ? yuan(repayment?.accountCents ?? conversion.netCents) : '—'}
              </dd>
            </dl>
          </>
        ) : (
          <label className="block text-sm">
            {opening ? '기초 1688 계정 잔액 (元)' : '선충전금액 (元)'}
            <input type="number" name="amount" min={opening ? '0' : '0.01'} step="0.01" className={inputClass} required />
          </label>
        )}
        <label className="block text-sm">{isOther ? '메모' : '메모 (선택)'}
          <textarea name="memo" required={isOther} rows={2} maxLength={500} className={inputClass} />
        </label>
        {state.error && <p role="alert" className="text-sm text-destructive">{state.error}</p>}
        {state.saved && !state.error && <p role="status" className="text-sm text-muted-foreground">{onPreviewSave ? '테스트 거래내역에 추가했어요.' : '거래를 등록했어요.'}</p>}
        <button className={buttonClass} disabled={(kind === 'remittance' && (readingReceipts || receiptNeedsReview)) || (Boolean(onPreviewSave) && kind !== 'remittance') || (isRemittance && (!conversion || conversion.netCents <= 0))}>
          {opening ? '기초값 저장' : '거래 등록'}
        </button>
      </fieldset>
    </form>
  )
}

export function SsjFundPanel({ data, rate, canManage, preview = false }: {
  data: Omit<SsjFundData, 'calculationBasis' | 'monthlyPayments'> & Partial<Pick<SsjFundData, 'calculationBasis' | 'monthlyPayments'>>
  rate: CnyKrwReferenceRate
  canManage: boolean
  preview?: boolean
}) {
  const [recheckResult, recheckAction, isRechecking] = useActionState(recheckSsjFundDebits, {})
  const [selectedMonth, setSelectedMonth] = useState('')
  const [previewEvents, setPreviewEvents] = useState<SsjEvent[]>([])
  const [showAllFundingMonths, setShowAllFundingMonths] = useState(false)
  const [showAllPaymentMonths, setShowAllPaymentMonths] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const [deleteResult, deleteAction, isDeleting] = useActionState<{ eventId: string; error?: string; saved?: string }, FormData>(
    async (previous, form) => {
      const result = await deleteSsjFundEvent(previous, form)
      if (result.saved) setDeleteTarget(null)
      return { ...result, eventId: String(form.get('eventId') ?? '') }
    },
    { eventId: '' },
  )
  const month = selectedMonth || data.asOf.slice(0, 7)
  const datedEvents = [...previewEvents, ...data.events].map((event) => ({
    event,
    month: koreaDate.format(new Date(event.occurredAt)).slice(0, 7),
  }))
  const visibleEvents = datedEvents.filter((entry) => entry.month === month)
  const months = [...new Set([
    month,
    data.asOf.slice(0, 7),
    ...data.monthlyFunding.map((funding) => funding.month),
    ...(data.monthlyPayments ?? []).map((payment) => payment.month),
    ...datedEvents.map((entry) => entry.month),
  ])].sort().reverse()
  const visibleFunding = showAllFundingMonths
    ? [...data.monthlyFunding].sort((a, b) => b.month.localeCompare(a.month))
    : [data.monthlyFunding.find((funding) => funding.month === month)
      ?? { month, remittanceKrw: 0, unknownRemittanceKrw: 0, advanceCents: 0, directGrossCents: 0, directFeeCents: 0 }]
  const unknownRemittances = visibleFunding.reduce((total, funding) => total + funding.unknownRemittanceKrw, 0)
  const monthlyPayments = data.monthlyPayments ?? []
  const visiblePayments = showAllPaymentMonths ? monthlyPayments : monthlyPayments.filter((payment) => payment.month === month)
  const unpaid = pendingTotal(data.pending)
  const balanceCents = data.balanceCents === null ? null
    : previewEvents.reduce((balance, event) => balance + event.accountCents, data.balanceCents)
  const debtCents = data.debtCents === null ? null
    : previewEvents.reduce((debt, event) => debt - event.debtCents, data.debtCents)
  const remittance = unpaid !== null && balanceCents !== null && debtCents !== null
    ? debtCents + Math.max(0, unpaid - balanceCents) : null
  const cards = [
    {
      label: '현재 계정 잔액', value: balanceCents, detail: data.calculationBasis === 'ecount' ? 'Ecount 로우데이터 · SSJ 등록 거래' : '1688 계정 기준',
      canRecheck: data.calculationBasis !== 'ecount' && data.unknownDebits > 0,
      provisional: data.unknownDebits > 0,
    },
    { label: 'SSJ 선충전금', value: debtCents, detail: '미상환 금액' },
    { label: '송금 필요 금액', value: remittance, detail: 'SSJ 상환액 + 전체 미결제 부족분', provisional: data.unknownDebits > 0 },
  ]
  return (
    <section aria-label="SSJ 정산" className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map(({ label, value, detail, canRecheck, provisional }, index) => (
          <div key={label} className={`${summaryCardClass} ${['order-1', 'order-4', 'order-3'][index]}`}>
            <p className="text-sm text-muted-foreground">{label}</p>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <p className={`text-2xl tabular-nums ${index === 1 ? 'font-medium' : 'font-semibold'} ${index === 2 && value !== null && value > 0 ? 'text-amber-700 dark:text-amber-400' : ''}`}>{value === null ? '확인 필요' : yuan(value)}</p>
              {canRecheck && (
                <form action={recheckAction}>
                  <button type="submit" disabled={isRechecking} className="rounded-md border px-2 py-1 text-xs hover:bg-muted disabled:opacity-50">
                    {isRechecking ? '확인 중…' : '재확인'}
                  </button>
                </form>
              )}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {detail}{value !== null && provisional && ' · 잠정 금액'}
            </p>
          </div>
        ))}
        <UnpaidBalance pending={data.pending} unpaid={unpaid} />
      </div>
      {recheckResult.error && <p role="alert" className="text-sm text-destructive">{recheckResult.error}</p>}
      {recheckResult.checked && <p role="status" className="text-sm text-muted-foreground">
        {data.unknownDebits > 0 ? '재확인했어요. 아래 건은 차감액 확인이 더 필요해요.' : '구매 차감액을 반영했어요.'}
      </p>}
      {data.unknownDebits > 0 && <p role="status" className="text-sm">
        금액을 확인할 수 없는 구매 차감 {data.unknownDebits}건은 잔액과 송금 필요 금액 계산에서 제외했어요.
      </p>}
      <PurchaseExchangeRate reference={rate} />
      <section aria-label="월별 집계" className="space-y-3">
          <label className="flex flex-wrap items-center gap-2 text-sm">조회 월
            <select className={`${inputClass} w-auto`} value={month} onChange={(event) => setSelectedMonth(event.target.value)}>
              {months.map((option) => <option value={option} key={option}>{option}</option>)}
            </select>
          </label>
        <div className="grid items-stretch gap-4 lg:grid-cols-2">
        <section className="min-w-0 space-y-3 rounded-lg border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-medium">월별 송금·SSJ 입금·선충전</h2>
            <button
              type="button"
              aria-pressed={showAllFundingMonths}
              onClick={() => setShowAllFundingMonths((showAll) => !showAll)}
              className="rounded-md border px-3 py-1.5 text-xs font-medium hover:bg-muted aria-pressed:bg-muted"
            >
              전체 월 보기
            </button>
          </div>
          <div className="max-h-72 overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-background text-muted-foreground">
                <tr>
                  <th scope="col" className="py-2 text-left">거래 월</th>
                  <th scope="col" className="px-2 text-right">우리 회사 송금액 (원)</th>
                  <th scope="col" className="px-2 text-right">SSJ 입금액 (元)</th>
                  <th scope="col" className="px-2 text-right">SSJ 수수료 (元)</th>
                  <th scope="col" className="text-right">SSJ 선충전액 (元)</th>
                </tr>
              </thead>
              <tbody>
                {visibleFunding.length > 0 ? visibleFunding.map((funding) => (
                  <tr key={funding.month} className="border-t tabular-nums">
                    <th scope="row" className="whitespace-nowrap py-2 text-left font-normal">{funding.month}</th>
                    <td className="whitespace-nowrap px-2 text-right">
                      {funding.unknownRemittanceKrw && !funding.remittanceKrw
                        ? '확인 필요' : `${(funding.remittanceKrw ?? 0).toLocaleString('ko-KR')}원`}
                    </td>
                    <td className="whitespace-nowrap px-2 text-right">{yuan(funding.directGrossCents ?? 0)}</td>
                    <td className="whitespace-nowrap px-2 text-right">{yuan(funding.directFeeCents ?? 0)}</td>
                    <td className="whitespace-nowrap text-right">{yuan(funding.advanceCents ?? 0)}</td>
                  </tr>
                )) : <tr><td colSpan={5} className="border-t py-2 text-muted-foreground">등록된 송금·입금·선충전 내역이 없어요.</td></tr>}
              </tbody>
            </table>
          </div>
          {unknownRemittances > 0 && (
            <p className="text-xs text-muted-foreground">원화 원본이 없는 기존 송금 {unknownRemittances}건은 합계에서 제외했어요.</p>
          )}
        </section>
        {data.calculationBasis === 'ecount' && (
          <section className="min-w-0 space-y-3 rounded-lg border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-medium">월별 결제 금액</h2>
              <button
                type="button"
                aria-pressed={showAllPaymentMonths}
                onClick={() => setShowAllPaymentMonths((showAll) => !showAll)}
                className="rounded-md border px-3 py-1.5 text-xs font-medium hover:bg-muted aria-pressed:bg-muted"
              >
                전체 월 보기
              </button>
            </div>
            <div className="max-h-64 overflow-auto">
              <table className="w-full whitespace-nowrap text-sm">
                <thead className="sticky top-0 bg-background text-muted-foreground">
                  <tr>
                    <th scope="col" className="py-2 text-left">결제 월</th>
                    <th scope="col" className="px-2 text-right">차감 건수</th>
                    <th scope="col" className="text-right">계정 차감액</th>
                  </tr>
                </thead>
                <tbody>
                  {visiblePayments.length > 0 ? visiblePayments.map((payment) => (
                    <tr key={payment.month} className="border-t tabular-nums">
                      <th scope="row" className="py-2 text-left font-normal">{payment.month}</th>
                      <td className="px-2 text-right">{payment.count - payment.unknown}건{payment.unknown > 0 && <span className="ml-2 text-amber-700 dark:text-amber-400">확인 필요 {payment.unknown}건</span>}</td>
                      <td className="text-right">{yuan(payment.amountCents)}</td>
                    </tr>
                  )) : <tr><td colSpan={3} className="border-t py-2 text-muted-foreground">집계된 결제 내역이 없어요.</td></tr>}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground">이카운트는 구매일, 등록한 대량결제는 결제완료일 기준</p>
          </section>
        )}
        </div>
      </section>
      <section className="min-w-0 space-y-3 rounded-lg border p-4">
        <div className="grid grid-cols-[1fr_auto] items-start gap-3">
          <h2 className="py-2 text-base font-medium">거래내역</h2>
        <details className="justify-self-end max-w-md">
          <summary className="ml-auto w-fit cursor-pointer rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted">거래 내용 입력</summary>
          <div className="mt-3 rounded-md border p-3">
            <EventForm unavailable={!data.openingAt} outstandingAdvanceCents={debtCents ?? 0}
              onPreviewSave={preview ? (event) => {
                setPreviewEvents((events) => [event, ...events])
                setSelectedMonth(koreaDate.format(new Date(event.occurredAt)).slice(0, 7))
              } : undefined} />
            {!data.openingAt && <p className="mt-2 text-xs text-muted-foreground">
              마감 잔액 설정을 마치면 거래를 등록할 수 있어요.
            </p>}
          </div>
        </details>
        </div>
          {deleteResult.saved && !deleteTarget && <p role="status" className="text-sm text-muted-foreground">거래를 삭제했어요.</p>}
          <div className="max-h-72 overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-muted-foreground"><tr><th>거래일</th><th>유형</th><th className="whitespace-nowrap px-3 text-right">한국 송금 환율<span className="block text-xs font-normal">원/USD</span></th><th className="whitespace-nowrap px-3 text-right">중국 적용 환율<span className="block text-xs font-normal">元/USD</span></th><th className="px-3 text-right">계정 반영액</th><th className="px-3 text-right">선충전금 변동</th><th className="pl-3">메모</th>{canManage && <th>관리</th>}</tr></thead>
              <tbody>
                {visibleEvents.length === 0 && <tr><td colSpan={canManage ? 8 : 7} className="py-2">선택한 월에 등록된 거래가 없어요.</td></tr>}
                {visibleEvents.map(({ event }) => (
                  <tr className="border-t" key={event.id}>
                    <td className="py-2">{dateTime.format(new Date(event.occurredAt))}</td>
                    <td>{event.kind === 'remittance'
                      ? event.remittanceConversion && 'currency' in event.remittanceConversion
                        ? 'SSJ 정상입금'
                        : <CompanyRemittanceDetails event={event} />
                      : ({ opening: '기초 정산', advance: 'SSJ 선충전', other: '기타' })[event.kind]}</td>
                    <td className="whitespace-nowrap px-3 text-right tabular-nums">
                      {event.remittanceConversion && 'krwPerUsd' in event.remittanceConversion
                        ? formatRate(event.remittanceConversion.krwPerUsd, 2) : '—'}
                    </td>
                    <td className="whitespace-nowrap px-3 text-right tabular-nums">
                      {event.remittanceConversion && 'cnyPerUsd' in event.remittanceConversion
                        ? formatRate(event.remittanceConversion.cnyPerUsd, 4) : '—'}
                    </td>
                    <td className="whitespace-nowrap px-3 text-right tabular-nums">
                      {yuan(event.accountCents)}
                      {event.remittanceConversion && <span className="block text-xs text-muted-foreground">
                        {'currency' in event.remittanceConversion ? yuan(event.remittanceConversion.grossCents)
                          : `${event.remittanceConversion.amountKrw.toLocaleString('ko-KR')}원`} · 수수료 {event.remittanceConversion.feePercent}% ({yuan(event.remittanceConversion.feeCents)})
                      </span>}
                    </td>
                    <td className="whitespace-nowrap px-3 text-right tabular-nums">{yuan(event.kind === 'remittance' && event.debtCents > 0 ? -event.debtCents : event.debtCents)}</td>
                    <td className="pl-3">{event.memo ?? '—'}</td>
                    {canManage && <td className="py-2">
                      {event.kind !== 'opening' && (deleteTarget === event.id ? (
                        <form action={deleteAction} className="space-y-1">
                          <input type="hidden" name="eventId" value={event.id} />
                          <p>이 거래를 삭제할까요?</p>
                          <div className="flex gap-2">
                            <button className="text-destructive disabled:opacity-50" disabled={isDeleting}>삭제 확인</button>
                            <button type="button" disabled={isDeleting} onClick={() => setDeleteTarget(null)}>취소</button>
                          </div>
                          {deleteResult.eventId === event.id && deleteResult.error && (
                            <p role="alert" className="text-destructive">{deleteResult.error}</p>
                          )}
                        </form>
                      ) : (
                        <button type="button" className="text-destructive disabled:opacity-50" disabled={isDeleting}
                          onClick={() => setDeleteTarget(event.id)}>삭제</button>
                      ))}
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
      </section>
      {!data.openingAt && canManage && (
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
