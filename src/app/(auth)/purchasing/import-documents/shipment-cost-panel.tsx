'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'
import { calculateShipmentCost, SHIPMENT_PURCHASE_FEE_PERCENT, SHIPMENT_PURCHASE_RATE_KRW } from '@/lib/purchasing/shipment-cost'
import type { ShipmentCostEdit, ShipmentCostHistoryRow } from '@/lib/purchasing/shipment-cost-store'
import type { ImportDocumentDetail } from '@/lib/purchasing/china-import-document'

type Invoice = { invoiceNo: string; bl: string; date: string; charges: number; vat: number; billedCbm: number; customsRate: number | null }

const won = (amount: number) => amount.toLocaleString('ko-KR', { maximumFractionDigits: 2 })

export type ShipmentCostComparison = {
  works: Record<string, number>
  history: ShipmentCostHistoryRow[]
}

function CostDifference({ current, reference }: { current: number; reference: number }) {
  const difference = Number((current - reference).toFixed(2))
  const sign = difference > 0 ? '+' : ''
  return <span className={difference > 0 ? 'text-red-700' : difference < 0 ? 'text-blue-700' : 'text-muted-foreground'}>
    {sign}{won(difference)}원{reference > 0 && ` (${sign}${won(difference / reference * 100)}%)`}
  </span>
}

function AllocationBreakdown({ allocations }: {
  allocations: ReturnType<typeof calculateShipmentCost>['allocations']
}) {
  const total = allocations.reduce((sum, group) => ({
    base: sum.base + group.baseCbm,
    final: sum.final + group.finalCbm,
    goods: sum.goods + group.rows.reduce((value, row) => value + row.goods, 0),
  }), { base: 0, final: 0, goods: 0 })
  const formatCbm = (value: number) => (Math.abs(value) < 0.00005 ? 0 : value).toFixed(4)

  return <section className="space-y-2" aria-label="팔레트별 CBM 배분">
    <h3 className="font-semibold">팔레트별 CBM 배분</h3>
    <p className="text-sm">전체 기존 {formatCbm(total.base)} CBM · 배분 조정 {formatCbm(total.final - total.base)} CBM · 최종 {formatCbm(total.final)} CBM · 매입액(수수료 포함) {won(total.goods)}원</p>
    <p className="text-xs text-muted-foreground">4단계에 저장된 팔레트 최종 CBM과 박스 합계의 차이를 배분합니다. 0.3 CBM이 포함된 팔레트는 그 차이에 반영됩니다.</p>
    {allocations.map((group) => <details key={group.palletId ?? 'loose'} className="rounded border">
      <summary className="cursor-pointer px-3 py-2 text-sm">
        <strong>{group.palletNo === null ? '낱박스' : `팔레트 ${group.palletNo}`}</strong>
        {' · '}기존 {formatCbm(group.baseCbm)} · 배분 {formatCbm(group.finalCbm - group.baseCbm)} · 최종 {formatCbm(group.finalCbm)} CBM
      </summary>
      <div className="overflow-x-auto">
        <table className="w-full whitespace-nowrap text-left text-sm">
          <thead className="bg-muted"><tr>
            {['품목', '수량', '기존 CBM', '배분 조정 CBM', '최종 CBM', '매입액(수수료 포함)'].map((label) =>
              <th key={label} className="p-2">{label}</th>)}
          </tr></thead>
          <tbody>{group.rows.map((row) => <tr key={row.sku} className="border-t">
            <td className="p-2">{row.sku} · {row.name}</td><td className="p-2">{row.quantity}</td>
            <td className="p-2">{formatCbm(row.baseCbm)}</td>
            <td className="p-2">{formatCbm(row.finalCbm - row.baseCbm)}</td>
            <td className="p-2">{formatCbm(row.finalCbm)}</td><td className="p-2">{won(row.goods)}원</td>
          </tr>)}</tbody>
          <tfoot className="border-t bg-muted"><tr>
            <th className="p-2">합계</th><td className="p-2">{group.rows.reduce((sum, row) => sum + row.quantity, 0)}</td>
            <td className="p-2">{formatCbm(group.baseCbm)}</td><td className="p-2">{formatCbm(group.finalCbm - group.baseCbm)}</td>
            <td className="p-2">{formatCbm(group.finalCbm)}</td>
            <td className="p-2">{won(group.rows.reduce((sum, row) => sum + row.goods, 0))}원</td>
          </tr></tfoot>
        </table>
      </div>
    </details>)}
  </section>
}

export function ShipmentCostPanel({ packing, prices, url, snapshot, comparison, shipmentId, costEdit }: {
  url: string
  shipmentId: string
  snapshot: string
  packing: ImportDocumentDetail
  prices: Record<string, string>
  comparison?: ShipmentCostComparison
  costEdit?: ShipmentCostEdit
}) {
  const router = useRouter()
  const costForm = useRef<HTMLFormElement>(null)
  const [invoice, setInvoice] = useState<Invoice | null>(null)
  const [bl, setBl] = useState(costEdit?.bl ?? '')
  const [date, setDate] = useState(costEdit?.date ?? '')
  const [uploading, setUploading] = useState(false)
  const [preview, setPreview] = useState<{ result: ReturnType<typeof calculateShipmentCost>; inputs: Parameters<typeof calculateShipmentCost>[1]; prices: string; billedCbm: number | null }>()
  const priceSnapshot = JSON.stringify(prices)
  const result = preview?.prices === priceSnapshot ? preview.result : undefined
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const historyBySku = new Map<string, ShipmentCostHistoryRow[]>()
  const comparisonDate = date || packing.shipment.plannedOutboundDate
  for (const entry of comparison?.history ?? []) {
    if (comparisonDate && entry.date > comparisonDate) continue
    const history = historyBySku.get(entry.sku) ?? []
    history.push(entry)
    historyBySku.set(entry.sku, history)
  }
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
    <form ref={costForm} className="space-y-3" onChange={() => setPreview(undefined)} onSubmit={(event) => {
      event.preventDefault()
      calculate(event.currentTarget)
    }}>
      <div className="grid gap-3 sm:grid-cols-4">
        {([['charges', '운송사 총 청구액 (원)', '1'], ['vat', '공제 부가세 (원)', '1'], ['billedCbm', '인보이스 청구 CBM', 'any']] as const).map(([name, label, step]) =>
          <label key={name} className="grid gap-1 text-sm">{label}
            <input name={name} type="number" required={name !== 'billedCbm'} min={name === 'billedCbm' ? '0.0001' : '0'} step={step} defaultValue={costEdit?.inputs[name] ?? undefined} className="rounded border bg-background px-2 py-1.5" />
          </label>
        )}
        <label className="grid gap-1 text-sm">상품 매입 고정환율 (원/CNY)
          <input name="rate" type="number" min="0.000001" step="any" required defaultValue={costEdit?.inputs.exchangeRate ?? SHIPMENT_PURCHASE_RATE_KRW}
            className="rounded border bg-background px-2 py-1.5" />
        </label>
      </div>
      <p className="text-sm text-muted-foreground">개당 원가 = 상품 매입단가(위안) × 입력 환율 × 1.{String(SHIPMENT_PURCHASE_FEE_PERCENT).padStart(2, '0')} + 개당 배분 부대비용</p>
      <button type="submit" className="rounded bg-primary px-3 py-2 text-sm text-primary-foreground">원가 미리 계산</button>
    </form>
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    {result && <>
      <AllocationBreakdown allocations={result.allocations} />
      <p className="text-sm">패킹리스트 {result.cbm.toFixed(4)} CBM · 배분 비용 {won(result.distributable)}원</p>
      {preview?.billedCbm != null && (
        <p className="text-sm">인보이스 {preview.billedCbm.toFixed(4)} CBM · 차이 {(result.cbm - preview.billedCbm).toFixed(4)} CBM</p>
      )}
      <div className="overflow-auto"><table className="w-full whitespace-nowrap text-left text-sm">
        <thead className="bg-muted"><tr>{['품목', '수량', '배분 CBM', '상품 매입액 (수수료 포함)', '배분 부대비용', '이번 단위원가', '웍스 기준 원가', '과거 입고 회차'].map((label) => <th key={label} className="p-2">{label}</th>)}</tr></thead>
        <tbody>{result.rows.map((row) => {
          const sku = row.sku.trim()
          const works = comparison?.works[sku]
          const history = historyBySku.get(sku) ?? []
          const latest = history[0]
          return <tr key={row.sku} className="border-t align-top">
            <td className="p-2">{row.sku} · {row.name}</td><td className="p-2">{row.quantity}</td><td className="p-2">{row.cbm.toFixed(4)}</td>
            <td className="p-2">{won(row.goods)}원</td><td className="p-2">{won(row.allocated)}원</td><td className="p-2 font-semibold">{won(row.unitCost)}원</td>
            <td className="p-2">
              {works === undefined ? <span className="text-muted-foreground">미입력</span> : <>
                <div>{won(works)}원</div>
                <CostDifference current={row.unitCost} reference={works} />
              </>}
            </td>
            <td className="p-2">
              {latest ? <details>
                <summary className="cursor-pointer">
                  {latest.date} · {won(latest.unitCost)}원 <CostDifference current={row.unitCost} reference={latest.unitCost} />
                </summary>
                <div className="mt-2 max-h-48 space-y-1 overflow-y-auto">
                  {history.map((entry, index) => <div key={index} className="flex flex-wrap gap-x-2 border-t pt-1">
                    <span>{entry.date} · {entry.bl} · {won(entry.quantity)}개</span>
                    <span>{won(entry.unitCost)}원</span>
                    <CostDifference current={row.unitCost} reference={entry.unitCost} />
                  </div>)}
                </div>
              </details> : <span className="text-muted-foreground">확정 이력 없음</span>}
            </td>
          </tr>
        })}</tbody>
      </table></div>
      {saved ? <p role="status" className="text-sm">회차 원가를 확정했습니다. 분석 화면을 여는 중입니다.</p> :
        <form id="confirm-shipment-cost" className="flex flex-wrap items-end gap-2" onSubmit={async (event) => {
          event.preventDefault()
          if (!preview || saving || uploading) return
          setSaving(true)
          setError('')
          try {
            const response = await fetch(url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                intent: 'confirm-cost', snapshot, bl, date,
                expectedConfirmedAt: costEdit?.confirmedAt,
                inputs: { ...preview.inputs, billedCbm: preview.billedCbm },
              }),
            })
            if (!response.ok) throw new Error((await response.json()).error || '회차 원가를 저장하지 못했습니다.')
            setSaved(true)
            router.replace(`/purchasing/shipment-costs?shipment=${encodeURIComponent(shipmentId)}&view=analysis`)
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : '회차 원가를 저장하지 못했습니다.')
          } finally {
            setSaving(false)
          }
        }}>
          <button type="submit" disabled={saving || uploading} className="rounded bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50">{costEdit ? '수정한 원가 다시 확정' : '회차 원가 확정'}</button>
        </form>}

    </>}
  </section>
}
