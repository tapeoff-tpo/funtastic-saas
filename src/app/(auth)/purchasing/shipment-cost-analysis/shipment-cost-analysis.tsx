'use client'

import { useMemo, useState } from 'react'
import type { getConfirmedShipmentCost, ShipmentCostHistoryRow } from '@/lib/purchasing/shipment-cost-store'

const cny = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 4 })
const number = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 })
const won = (value: number) => `${number.format(value)}원`
const signed = (value: number) => `${value >= 0.005 ? '+' : ''}${won(Math.abs(value) < 0.005 ? 0 : value)}`
const cbm = (value: number) => value.toFixed(4)

function difference(current: number, previous: number) {
  const delta = current - previous
  const percent = previous > 0 ? delta / previous * 100 : null
  return `${signed(delta)}${percent === null ? '' : ` (${percent >= 0.005 ? '+' : ''}${number.format(Math.abs(percent) < 0.005 ? 0 : percent)}%)`}`
}

type Channel = { id: string; label: string; registrationNumbers?: string[]; price: number | null; fee: number | null; shipping: number | null }
type Scope = 'urgent' | 'increased' | 'all'

function channelBalance(channel: Channel, cost: number) {
  if (channel.price === null) return null
  return channel.price * (1 - (channel.fee ?? 0) / 100) - (channel.shipping ?? 0) - cost
}

export function ShipmentCostAnalysis({ confirmed, history, works, masterPrices, sellingPrices, channels }: {
  confirmed: NonNullable<Awaited<ReturnType<typeof getConfirmedShipmentCost>>>
  history: readonly ShipmentCostHistoryRow[]
  works: ReadonlyMap<string, number>
  sellingPrices?: ReadonlyMap<string, { b2b: number | null; b2c: number | null }>
  masterPrices: ReadonlyMap<string, { unitPriceCny: number | null }>
  channels?: ReadonlyMap<string, readonly Channel[]>
}) {
  const [excludedMalls, setExcludedMalls] = useState<ReadonlySet<string>>(new Set())
  const malls = useMemo(() => {
    const byId = new Map<string, string>()
    for (const offers of channels?.values() ?? []) {
      for (const { id, label } of offers) byId.set(id, label)
    }
    return [...byId].sort(([, a], [, b]) => a.localeCompare(b, 'ko'))
  }, [channels])
  const items = useMemo(() => {
    const previousBySku = new Map<string, ShipmentCostHistoryRow>()
    for (const entry of history) {
      const sku = entry.sku.trim()
      if (!previousBySku.has(sku)) previousBySku.set(sku, entry)
    }
    return confirmed.result.rows.map((row) => {
      const sku = row.sku.trim()
      const selling = sellingPrices?.get(sku)
      const offers = (channels?.get(sku) ?? []).filter(({ id }) => !excludedMalls.has(id)).map((offer) => ({ ...offer, balance: channelBalance(offer, row.unitCost) }))
        .sort((a, b) => (a.balance ?? Infinity) - (b.balance ?? Infinity))
      const basePrices = [{ label: 'B2B', price: selling?.b2b }, { label: 'B2C', price: selling?.b2c }]
      const shortfalls = basePrices.flatMap(({ label, price }) => price != null && price <= row.unitCost ? [{ label, price }] : [])
      const minimum = Math.min(0, ...offers.map(({ balance }) => balance ?? 0), ...shortfalls.map(({ price }) => price - row.unitCost))
      const previous = previousBySku.get(sku)
      const reference = works.get(sku) ?? previous?.unitCost
      const increase = reference != null && reference > 0 ? row.unitCost / reference - 1 : 0
      return { row, sku, previous, offers, basePrices, shortfalls, minimum, increase,
        urgent: shortfalls.length > 0 || offers.some(({ balance }) => balance !== null && balance <= 0) }
    }).sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.minimum - b.minimum || b.increase - a.increase)
  }, [confirmed.result.rows, history, works, sellingPrices, channels, excludedMalls])

  const urgentCount = items.filter(({ urgent }) => urgent).length
  const increasedCount = items.filter(({ increase }) => increase >= 0.05).length
  const [scope, setScope] = useState<Scope>(urgentCount ? 'urgent' : increasedCount ? 'increased' : 'all')
  const [query, setQuery] = useState('')
  const [selectedSku, setSelectedSku] = useState<string>()
  const keyword = query.trim().toLowerCase()
  const filtered = items.filter((item) => (scope === 'all' || (scope === 'urgent' ? item.urgent : item.increase >= 0.05))
    && (!keyword || `${item.sku} ${item.row.name}`.toLowerCase().includes(keyword)))
  const selected = filtered.find(({ sku }) => sku === selectedSku) ?? filtered[0]
  const billed = confirmed.inputs.billedCbm
  const tabs: Array<{ id: Scope; label: string; count: number }> = [
    { id: 'urgent', label: '판매가 우선 검토', count: urgentCount },
    { id: 'increased', label: '원가 5% 이상 상승', count: increasedCount },
    { id: 'all', label: '전체', count: items.length },
  ]

  return <section className="space-y-4" aria-label="확정 원가 분석">
    <div className="flex items-center justify-between gap-3 rounded-lg border bg-background px-4 py-2 text-sm">
      <div className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-1">
        <span>{confirmed.date} · B/L {confirmed.bl}</span>
        <span>환율 <strong>{won(confirmed.inputs.exchangeRate)}/위안</strong></span>
        <span>배분 부대비용 <strong>{won(confirmed.result.distributable)}</strong></span>
        <span>청구 CBM <strong>{billed == null ? '미기록' : cbm(billed)}</strong></span>
        <span>배분 CBM <strong>{cbm(confirmed.result.cbm)}</strong></span>
        {billed != null && <span className="text-amber-800">차이 <strong>{cbm(confirmed.result.cbm - billed)} CBM</strong></span>}
      </div>
      {malls.length > 0 && <details className="relative ml-auto shrink-0">
        <summary className="cursor-pointer whitespace-nowrap rounded-md border bg-background px-3 py-1.5 text-sm hover:bg-muted">
          몰 제외 {excludedMalls.size > 0 && <span className="font-semibold">· {excludedMalls.size}개</span>}
        </summary>
        <div className="absolute right-0 z-10 mt-1 w-[min(24rem,85vw)] rounded-md border bg-background p-3 shadow-lg">
          <div className="mb-2 flex items-center justify-between gap-3 text-sm">
            <p>체크한 몰을 비교에서 제외합니다.</p>
            <button type="button" className="shrink-0 rounded border px-2 py-1 text-xs"
              disabled={!excludedMalls.size} onClick={() => setExcludedMalls(new Set())}>선택 해제</button>
          </div>
          <div className="grid max-h-56 grid-cols-2 gap-2 overflow-y-auto text-sm">
            {malls.map(([id, label]) => <label key={id} className="flex items-center gap-2">
              <input type="checkbox" checked={excludedMalls.has(id)} onChange={(event) => {
                const checked = event.currentTarget.checked
                setExcludedMalls((current) => {
                  const next = new Set(current)
                  if (checked) next.add(id)
                  else next.delete(id)
                  return next
                })
              }} />
              {label}
            </label>)}
          </div>
        </div>
      </details>}
    </div>
    <div className="grid min-w-0 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-start gap-2 md:grid-cols-[minmax(240px,2fr)_minmax(0,3fr)] md:gap-4">
      <section className="min-w-0 overflow-hidden rounded-lg border bg-background" aria-label="분석 품목 목록">
        <div className="flex flex-wrap gap-1 border-b p-2">
          {tabs.map((tab) => <button type="button" key={tab.id} aria-pressed={scope === tab.id} onClick={() => setScope(tab.id)}
            className={`rounded-md px-2.5 py-1.5 text-sm ${scope === tab.id ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}>
            {tab.label} <span className="tabular-nums">{tab.count}</span>
          </button>)}
        </div>
        <div className="border-b p-2">
          <input aria-label="품목 검색" placeholder="상품명 또는 품목코드 검색" value={query}
            onChange={(event) => setQuery(event.target.value)} className="w-full rounded-md border bg-background px-3 py-2 text-sm" />
        </div>
        <ul className="max-h-[max(12rem,calc(100dvh-22rem))] divide-y overflow-y-auto">
          {filtered.map((item) => <li key={item.sku}>
            <button type="button" aria-pressed={item === selected} onClick={() => setSelectedSku(item.sku)}
              className={`flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-sm ${item === selected ? 'bg-sky-50 text-sky-950' : 'hover:bg-muted'}`}>
              <span className="min-w-0"><strong className="block truncate font-medium">{item.row.name}</strong>
                <span className="text-xs text-muted-foreground">{item.sku}</span></span>
              <span className="shrink-0 text-right tabular-nums">{won(item.row.unitCost)}
                {item.urgent ? <span className="block text-xs text-red-700">가격 검토</span>
                  : item.increase >= 0.05 && <span className="block text-xs text-amber-800">원가 +{number.format(item.increase * 100)}%</span>}
              </span>
            </button>
          </li>)}
          {!filtered.length && <li className="p-4 text-sm text-muted-foreground">해당하는 품목이 없습니다.</li>}
        </ul>
      </section>
      {selected && <ItemDetail key={selected.sku} item={selected}
        worksCost={works.get(selected.sku)}
        masterCny={masterPrices.get(selected.sku)?.unitPriceCny}
        confirmed={confirmed} />}
    </div>
  </section>
}

type ConfirmedCost = NonNullable<Awaited<ReturnType<typeof getConfirmedShipmentCost>>>

function ItemDetail({ item, worksCost, masterCny, confirmed }: {
  item: {
    sku: string
    row: ConfirmedCost['result']['rows'][number]
    previous?: ShipmentCostHistoryRow
    offers: Array<Channel & { balance: number | null }>
    basePrices: Array<{ label: string; price: number | null | undefined }>
    shortfalls: Array<{ label: string; price: number }>
  }
  worksCost?: number
  masterCny?: number | null
  confirmed: ConfirmedCost
}) {
  const [tab, setTab] = useState<'sales' | 'changes' | 'packing'>('sales')
  const detailTabs = [
    ['sales', '판매가와 예상 마진'],
    ['changes', '원가 변동'],
    ['packing', '팔레트 배분'],
  ] as const
  const { row, sku, previous, offers, basePrices, shortfalls } = item
  const currentCny = confirmed.purchasePricesCny[sku]
  const deltaCny = masterCny != null && currentCny != null ? Number((currentCny - masterCny).toFixed(4)) : null
  const goodsDelta = previous?.quantity && previous.goods != null ? row.goods / row.quantity - previous.goods / previous.quantity : null
  const feeDelta = previous?.quantity && previous.allocated != null ? row.allocated / row.quantity - previous.allocated / previous.quantity : null
  const allocations = (confirmed.result.allocations ?? []).flatMap((group) => group.rows
    .filter((line) => line.sku.trim() === sku).map((line) => ({ ...line, palletId: group.palletId, palletNo: group.palletNo })))

  return <section className="min-w-0 space-y-3 rounded-lg border bg-background p-3 md:p-4" aria-label="선택 품목 원가 상세">
    <header>
      <h2 className="text-lg font-semibold">{row.name}</h2>
      <p className="text-sm text-muted-foreground">{sku} · {number.format(row.quantity)}개</p>
    </header>
    <dl className="grid grid-cols-3 gap-1 text-xs md:gap-2 md:text-sm">
      <div className="rounded-md bg-sky-50 p-2"><dt>이번 개당 원가</dt><dd className="font-semibold">{won(row.unitCost)}</dd></div>
      <div className="rounded-md border p-2"><dt>웍스 기준 원가</dt><dd>{worksCost == null ? '미입력' : won(worksCost)}</dd>
        {worksCost != null && <dd className="text-xs text-muted-foreground">{difference(row.unitCost, worksCost)}</dd>}</div>
      <div className="rounded-md border p-2"><dt>직전 확정 회차</dt><dd>{previous ? won(previous.unitCost) : '확정 이력 없음'}</dd>
        {previous && <dd className="text-xs text-muted-foreground">{previous.date} · {difference(row.unitCost, previous.unitCost)}</dd>}</div>
    </dl>
    <div className="flex flex-wrap gap-1 border-b pb-2" aria-label="품목 상세 화면 선택">
      {detailTabs.map(([id, label]) => <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}
        className={`rounded-md px-2 py-1.5 text-xs md:text-sm ${tab === id ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}>
        {label}
      </button>)}
    </div>
    {tab === 'sales' && <section className="space-y-2" aria-label="판매가와 예상 마진">
      <div className="flex flex-wrap gap-x-4 text-sm">{basePrices.map(({ label, price }) =>
        <span key={label}>{label} 기준가 <strong>{price == null ? '미입력' : won(price)}</strong></span>)}</div>
      {shortfalls.map(({ label, price }) => <p key={label} className="text-sm text-red-700">
        {label} {won(price)} · {price < row.unitCost ? `원가보다 ${won(row.unitCost - price)} 낮음` : '원가와 동일'}
      </p>)}
      {offers.length ? <div className="max-h-[max(9rem,calc(100dvh-30rem))] overflow-auto rounded border">
        <table className="w-full whitespace-nowrap text-left text-sm">
          <thead className="sticky top-0 bg-muted"><tr>
            {['몰명', '등록번호', '판매가', '배송비', '수수료', '개당 예상 마진'].map((label) => <th key={label} className="p-2">{label}</th>)}
          </tr></thead>
          <tbody>{offers.map((offer) => <tr key={offer.id} className="border-t">
            <td className="p-2">{offer.label}</td>
            <td className="p-2">{offer.registrationNumbers?.length ? offer.registrationNumbers.map((registration) => <div key={registration} className="whitespace-pre-line">{registration}</div>) : '—'}</td>
            <td className="p-2">{offer.price === null ? '미입력' : won(offer.price)}</td>
            <td className="p-2">{offer.shipping === null ? '미입력' : won(offer.shipping)}</td>
            <td className="p-2">{offer.fee === null ? '미입력' : `${number.format(offer.fee)}%`}</td>
            <td className={`p-2 ${offer.balance !== null && offer.balance <= 0 ? 'text-red-700' : ''}`}>
              {offer.balance === null ? '판매가 확인 필요'
                : offer.fee !== null && offer.shipping !== null ? signed(offer.balance)
                : offer.balance <= 0 ? `최대 ${signed(offer.balance)}` : '비용 확인 필요'}
            </td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="text-sm text-muted-foreground">표시할 등록 몰이 없습니다.</p>}
    </section>}
    {tab === 'changes' && <section className="space-y-2 text-sm" aria-label="원가 변동 내역">
      <h3 className="font-semibold">원가 변동 내역</h3>
      <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-3 gap-y-1.5">
        <dt>위안화 매입단가</dt><dd>{currentCny == null ? '확정 단가 없음' : `${cny.format(currentCny)} 위안`}
          {masterCny != null && deltaCny !== null && ` · 웍스 ${cny.format(masterCny)} 위안 · 웍스 대비 ${deltaCny > 0 ? '+' : ''}${cny.format(deltaCny)} 위안`}
        </dd>
        <dt>적용 환율</dt><dd>{previous?.exchangeRate != null ? `${won(previous.exchangeRate)} → ` : ''}{won(confirmed.inputs.exchangeRate)}/위안</dd>
        <dt>개당 매입액</dt><dd>{won(row.goods / row.quantity)} <span className="text-muted-foreground">수수료 포함</span></dd>
        <dt>개당 부대비용</dt><dd>{won(row.allocated / row.quantity)}</dd>
        <dt>개당 배분 CBM</dt><dd>{previous?.cbm != null && previous.quantity > 0 ? `${cbm(previous.cbm / previous.quantity)} → ` : ''}{cbm(row.cbm / row.quantity)}</dd>
      </dl>
      <p className="text-muted-foreground">{goodsDelta !== null && feeDelta !== null
        ? `직전 대비 개당 매입액 ${signed(goodsDelta)} · 개당 부대비용 ${signed(feeDelta)}`
        : '직전 회차의 매입액·부대비용 상세가 없습니다.'}</p>
    </section>}
    {tab === 'packing' && <section className="text-sm" aria-label="팔레트·낱박스 배분 근거">
      {allocations.length ? <ul className="mt-2 divide-y">
        {allocations.map((line) => <li key={line.palletId ?? 'loose'} className="py-1.5">
          {line.palletNo === null ? '낱박스' : `팔레트 ${line.palletNo}`} · {line.quantity}개 · {cbm(line.baseCbm)} → {cbm(line.finalCbm)} CBM
        </li>)}
      </ul> : <p className="mt-2 text-muted-foreground">저장된 품목별 배분 내역이 없습니다.</p>}
    </section>}
  </section>
}
