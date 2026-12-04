'use client'

import { useRef, useState } from 'react'
import { calculateShipmentCost } from '@/lib/purchasing/shipment-cost'
import type { ImportDocumentDetail } from '@/lib/purchasing/china-import-document'

type Invoice = { invoiceNo: string; bl: string; date: string; charges: number; vat: number; billedCbm: number; customsRate: number | null }

const won = (amount: number) => amount.toLocaleString('ko-KR', { maximumFractionDigits: 2 })

export function ShipmentCostPanel({ packing, prices, url, snapshot }: {
  url: string
  snapshot: string
  packing: ImportDocumentDetail
  prices: Record<string, string>
}) {
  const costForm = useRef<HTMLFormElement>(null)
  const [invoice, setInvoice] = useState<Invoice | null>(null)
  const [bl, setBl] = useState('')
  const [date, setDate] = useState('')
  const [rateDate, setRateDate] = useState(packing.shipment.plannedOutboundDate ?? '')
  const [loadingRate, setLoadingRate] = useState(false)
  const [rateNotice, setRateNotice] = useState('')
  const [uploading, setUploading] = useState(false)
  const [preview, setPreview] = useState<{ result: ReturnType<typeof calculateShipmentCost>; inputs: Parameters<typeof calculateShipmentCost>[1]; prices: string; billedCbm: number | null }>()
  const priceSnapshot = JSON.stringify(prices)
  const result = preview?.prices === priceSnapshot ? preview.result : undefined
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  function calculate(formElement: HTMLFormElement) {
    setError('')
    setPreview(undefined)
    const form = new FormData(formElement)
    try {
      const inputs = {
        charges: Number(form.get('charges')), vat: Number(form.get('vat')), exchangeRate: Number(form.get('rate')),
        prices: Object.fromEntries(Object.entries(prices).filter(([, amount]) => amount.trim()).map(([id, amount]) => [id, Number(amount)])),
      }
      const result = calculateShipmentCost(packing, inputs)
      const billedCbm = Number(form.get('billedCbm')) || null
      setPreview({ result, inputs, prices: priceSnapshot, billedCbm })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '원가를 계산하지 못했습니다.')
    }
  }

  async function loadPurchaseFundRate() {
    setLoadingRate(true)
    setRateNotice('')
    setError('')
    try {
      const response = await fetch(`/api/purchasing/payment-flow/fund-entries?rateDate=${encodeURIComponent(rateDate)}`)
      const body = await response.json()
      if (!response.ok) throw new Error(body.error ?? '발주금액 환율을 불러오지 못했습니다.')
      if (!body.result) throw new Error('해당 날짜의 잔액 환율을 계산할 수 없습니다. 입금 내역을 확인하거나 직접 입력해주세요.')
      const form = costForm.current
      const field = form?.elements.namedItem('rate')
      if (field instanceof HTMLInputElement) {
        field.value = String(Math.round(body.result.rate * 1_000_000) / 1_000_000)
        setPreview(undefined)
        setRateNotice(`${rateDate} 기준 · 발주 잔액 ${won(body.result.balanceCny)}위안 · 가중평균 ${won(body.result.rate)}원/위안`)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '발주금액 환율을 불러오지 못했습니다.')
    } finally {
      setLoadingRate(false)
    }
  }

  async function uploadInvoice(file: File) {
    if (uploading || saving) return
    setUploading(true)
    setError('')
    try {
      const form = new FormData()
      form.set('forwardingInvoice', file)
      const response = await fetch(url, { method: 'POST', body: form })
      const body = await response.json().catch(() => null)
      if (!response.ok || !body?.invoice) throw new Error(body?.error ?? '포워딩 청구서를 읽지 못했습니다.')
      const nextInvoice = body.invoice as Invoice
      const fields = costForm.current
      if (!fields) return
      for (const [name, value] of Object.entries({
        charges: nextInvoice.charges, vat: nextInvoice.vat, billedCbm: nextInvoice.billedCbm,
      })) {
        const input = fields.elements.namedItem(name)
        if (input instanceof HTMLInputElement) input.value = String(value)
      }
      setBl((value) => !value || value === invoice?.bl ? nextInvoice.bl : value)
      setDate((value) => !value || value === invoice?.date ? nextInvoice.date : value)
      setInvoice(nextInvoice)
      setSaved(false)
      calculate(fields)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '포워딩 청구서를 읽지 못했습니다.')
    } finally {
      setUploading(false)
    }
  }

  return <section className="space-y-3 rounded-lg border bg-background p-4">
    <h2 className="font-semibold">회차 원가 계산</h2>
    <div className="grid gap-3 sm:grid-cols-3">
    <label className="inline-flex flex-wrap items-center gap-2 text-sm font-medium">
      남화해운 청구서 PDF
      <input type="file" accept="application/pdf,.pdf" disabled={uploading || saving}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (file) void uploadInvoice(file)
        }} />
    </label>
      <label className="grid gap-1 text-sm">B/L 번호
        <input value={bl} onChange={(event) => setBl(event.target.value)} maxLength={500}
          required form="confirm-shipment-cost" className="rounded border bg-background p-2" />
      </label>
      <label className="grid gap-1 text-sm">원가 기준일
        <input value={date} onChange={(event) => setDate(event.target.value)} type="date"
          required form="confirm-shipment-cost" className="rounded border bg-background p-2" />
      </label>
    </div>
    {uploading && <p role="status" className="text-sm">청구서를 읽는 중…</p>}
    {invoice && <p className="text-sm text-muted-foreground">
      청구서 {invoice.invoiceNo} · B/L {invoice.bl}
      {invoice.customsRate != null && ` · 신고 환율 ${invoice.customsRate}원/CNY`}
    </p>}
    <div className="flex flex-wrap items-end gap-2">
      <label className="grid gap-1 text-sm">매입 기준일
        <input type="date" value={rateDate} disabled={loadingRate} onChange={(event) => {
          setRateDate(event.target.value)
          setRateNotice('')
        }} className="rounded border bg-background px-2 py-1.5" />
      </label>
      <button type="button" disabled={!rateDate || loadingRate || saving} onClick={() => void loadPurchaseFundRate()}
        className="rounded border px-3 py-1.5 text-sm disabled:opacity-50">
        {loadingRate ? '불러오는 중…' : '발주금액 환율 적용'}
      </button>
      {rateNotice && <p role="status" className="text-sm text-muted-foreground">{rateNotice}</p>}
    </div>
    <form ref={costForm} className="space-y-3" onChange={(event) => {
      setPreview(undefined)
      if (event.target instanceof HTMLInputElement && event.target.name === 'rate') setRateNotice('')
    }} onSubmit={(event) => {
      event.preventDefault()
      calculate(event.currentTarget)
    }}>
      <div className="grid gap-3 sm:grid-cols-4">
        {([['charges', '운송사 총 청구액 (원)', '1'], ['vat', '공제 부가세 (원)', '1'], ['rate', '상품 매입 환율 (원/CNY)', 'any'], ['billedCbm', '인보이스 청구 CBM', 'any']] as const).map(([name, label, step]) =>
          <label key={name} className="grid gap-1 text-sm">{label}
            <input name={name} type="number" required={name !== 'billedCbm'} min={name === 'rate' || name === 'billedCbm' ? '0.0001' : '0'} step={step} className="rounded border bg-background px-2 py-1.5" />
          </label>
        )}
      </div>
      <button type="submit" className="rounded bg-primary px-3 py-2 text-sm text-primary-foreground">원가 미리 계산</button>
    </form>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {result && <>
      <p className="text-sm">패킹리스트 {result.cbm.toFixed(4)} CBM · 배분 비용 {won(result.distributable)}원</p>
      {preview?.billedCbm != null && (
        <p className="text-sm">인보이스 {preview.billedCbm.toFixed(4)} CBM · 차이 {(result.cbm - preview.billedCbm).toFixed(4)} CBM</p>
      )}
      <div className="overflow-auto"><table className="w-full whitespace-nowrap text-left text-sm">
        <thead className="bg-muted"><tr>{['품목', '수량', '배분 CBM', '상품 매입액', '배분 부대비용', '단위원가'].map((label) => <th key={label} className="p-2">{label}</th>)}</tr></thead>
        <tbody>{result.rows.map((row) => <tr key={row.sku} className="border-t">
          <td className="p-2">{row.sku} · {row.name}</td><td className="p-2">{row.quantity}</td><td className="p-2">{row.cbm.toFixed(4)}</td>
          <td className="p-2">{won(row.goods)}원</td><td className="p-2">{won(row.allocated)}원</td><td className="p-2">{won(row.unitCost)}원</td>
        </tr>)}</tbody>
      </table></div>
      {saved ? <p role="status" className="text-sm">회차 원가를 확정했습니다. 품목리스트에서 확인할 수 있습니다.</p> :
        <form id="confirm-shipment-cost" className="flex flex-wrap items-end gap-2" onSubmit={async (event) => {
          event.preventDefault()
          if (!preview || saving || uploading) return
          setSaving(true)
          setError('')
          try {
            const response = await fetch(url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ intent: 'confirm-cost', snapshot, bl, date, inputs: preview.inputs }),
            })
            if (!response.ok) throw new Error((await response.json()).error || '회차 원가를 저장하지 못했습니다.')
            setSaved(true)
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : '회차 원가를 저장하지 못했습니다.')
          } finally {
            setSaving(false)
          }
        }}>
          <button type="submit" disabled={saving || uploading} className="rounded bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50">회차 원가 확정</button>
        </form>}

    </>}
  </section>
}
