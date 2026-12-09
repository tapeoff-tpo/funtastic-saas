'use client'

import Link from 'next/link'
import { CircleAlert } from 'lucide-react'
import { updateWorksCost } from './update-works-cost'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useState } from 'react'
import type { CostPoint, CostRound } from './dashboard-data'

const PRICE_STORAGE_KEY = 'funtastic-cost-analysis-sale-prices'
const won = (value: number) => Math.round(value).toLocaleString('ko-KR') + '원'
export function CostDashboard({ rounds, selected, registeredPriceSkus, worksCosts, canUpdateWorks }: { rounds: CostRound[]; selected?: string; registeredPriceSkus: string[]; worksCosts: Record<string, number>; canUpdateWorks: boolean }) {
  const [query,setQuery] = useState('')
  const [sku,setSku] = useState('')
  const [countFilter, setCountFilter] = useState('')
  const [direction, setDirection] = useState('')
  const [sort, setSort] = useState('gap')
  const [prices, setPrices] = useState<Record<string, number>>({})
  const [notice, setNotice] = useState('')
  useEffect(() => {
    try {
      const saved = localStorage.getItem(PRICE_STORAGE_KEY)
      if (saved) setPrices(JSON.parse(saved) ?? {})
    } catch {}
  }, [])
  const [priceRound, setPriceRound] = useState('')
  const [savingWorks, setSavingWorks] = useState(false)
  const router = useRouter()
  const focus = selected ?? ''
  const scoped = useMemo(()=>rounds.filter(r=>!focus || r.id===focus),[rounds,focus])
  const comparisonRounds = useMemo(() => {
    const index = rounds.findIndex(round => round.id === focus)
    return index < 0 ? rounds : rounds.slice(0, index + 1)
  }, [rounds, focus])
  const products = useMemo(()=>{
    const items = new Map<string, CostPoint & { count: number; gap: number | null; change: number | null }>()
    const inScope = new Set(scoped.flatMap(round => round.rows.filter(row => row.unitKrw != null).map(row => row.sku)))
    for (const round of comparisonRounds) {
      const seen = new Set<string>()
      for (const row of round.rows) {
        if (row.unitKrw == null || seen.has(row.sku) || !inScope.has(row.sku)) continue
        seen.add(row.sku)
        const previous = items.get(row.sku)
        items.set(row.sku, {
          ...row,
          count: (previous?.count ?? 0) + 1,
          gap: (worksCosts[row.sku] ?? row.works) == null ? null : row.unitKrw - (worksCosts[row.sku] ?? row.works ?? 0),
          change: previous?.unitKrw == null ? null : row.unitKrw - previous.unitKrw,
        })
      }
    }
    return [...items.values()]
  }, [comparisonRounds, scoped, worksCosts])
  const registeredPrices = useMemo(() => new Set(registeredPriceSkus), [registeredPriceSkus])
  const isNew = (product: { sku: string; count: number }) => product.count === 1 && !registeredPrices.has(product.sku)
  const filtered = products.filter(product =>
    [product.sku, product.name, product.option].join(' ').toLowerCase().includes(query.trim().toLowerCase()) &&
    (countFilter !== 'new' || isNew(product)) &&
    (countFilter !== 'single' || product.count === 1) &&
    (countFilter !== 'repeat' || product.count > 1) &&
    (direction !== 'up' || (product.gap ?? 0) >= 1) &&
    (direction !== 'down' || (product.gap ?? 0) <= -1) &&
    (direction !== 'rising' || (product.change ?? 0) >= 1)
  ).sort((a, b) => {
    if (sort === 'count') return b.count - a.count
    if (sort === 'fall') return (a.gap ?? Infinity) - (b.gap ?? Infinity)
    if (sort === 'recent') return (b.change ?? -Infinity) - (a.change ?? -Infinity)
    return (b.gap ?? -Infinity) - (a.gap ?? -Infinity)
  })
  const picked = filtered.find(p=>p.sku===sku) ?? filtered[0]
  const history = useMemo(()=>comparisonRounds.flatMap(r=>{
    const row=r.rows.find(p=>p.sku===picked?.sku)
    return row && row.unitKrw!=null ? [{...row,cost:row.unitKrw,date:r.date,id:r.id,label:r.label}] : []
  }),[comparisonRounds,picked?.sku])
  const last = history.at(-1)
  const editingRound = history.find(row => row.id === priceRound) ?? last
  const editingKey = editingRound ? JSON.stringify([editingRound.sku, editingRound.id]) : ''
  const currentWorks = last ? worksCosts[last.sku] ?? last.works : null
  const prior = history.at(-2)
  const freightPerUnit = (row: CostPoint) => row.qty > 0 ? row.freight / row.qty : 0
  const volumePerUnit = (row: CostPoint) => row.cbm != null && row.qty > 0 ? row.cbm / row.qty : null
  const beforeVolume = prior ? volumePerUnit(prior) : null
  const afterVolume = last ? volumePerUnit(last) : null
  const incomplete = scoped.filter(r=>!r.rows.length || r.rows.some(p=>p.unitKrw==null))
  const ceiling = Math.max(1,currentWorks ?? 0,...history.flatMap(p=>[p.cost,p.works ?? 0]))
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <select aria-label="분석 회차" className="rounded border bg-background p-2 text-sm" value={focus} onChange={e=>router.push('/purchasing/shipment-cost-analysis'+(e.target.value ? '?shipment='+encodeURIComponent(e.target.value) : ''))}>
        <option value="">전체 회차</option>{rounds.slice().reverse().map(r=><option key={r.id} value={r.id}>{r.label}</option>)}
      </select>
      <button onClick={() => setDirection('up')} className="rounded border bg-amber-50 px-3 py-2">상향 검토 {products.filter(p => (p.gap ?? 0) >= 1).length}품목</button>
      <button onClick={() => setDirection('down')} className="rounded border bg-teal-50 px-3 py-2">하향 검토 {products.filter(p => (p.gap ?? 0) <= -1).length}품목</button>
    </div>
    <div className="grid gap-4 lg:grid-cols-[minmax(240px,1fr)_2fr]">
      <section className="rounded-lg border bg-background p-4"><h2 className="font-semibold">상품별 원가</h2>
        <input aria-label="상품 검색" placeholder="상품명·옵션·품목코드 검색" value={query} onChange={e=>setQuery(e.target.value)} className="my-3 w-full rounded border p-2 text-sm"/>
        <div className="mb-3 flex flex-wrap gap-2 text-xs">
          <select aria-label="회차 수" className="rounded border bg-background p-1" value={countFilter} onChange={e => setCountFilter(e.target.value)}>
            <option value="">전체 회차 수</option><option value="new">신상품 (1회 · 판매가 없음)</option><option value="single">1회 산출</option><option value="repeat">2회 이상 산출</option>
          </select>
          <select aria-label="가격 검토 구분" className="rounded border bg-background p-1" value={direction} onChange={e => setDirection(e.target.value)}>
            <option value="">모든 상품</option><option value="up">WORKS 대비 상향 검토</option><option value="down">WORKS 대비 하향 검토</option><option value="rising">직전 회차 대비 상승</option>
          </select>
          <select aria-label="상품 정렬" className="rounded border bg-background p-1" value={sort} onChange={e => setSort(e.target.value)}>
            <option value="gap">WORKS 대비 높은 순</option><option value="fall">WORKS 대비 낮은 순</option><option value="count">회차 많은 순</option><option value="recent">직전 회차 대비 상승순</option>
          </select>
        </div>
        <div className="max-h-96 overflow-y-auto">{filtered.map(p=><button key={p.sku} onClick={() => { setSku(p.sku); setPriceRound(''); setNotice('') }} aria-pressed={p.sku===picked?.sku} className="block w-full border-b p-2 text-left text-sm aria-pressed:bg-teal-50">{p.name} {p.option}<small className="block text-muted-foreground">{p.sku} · {p.count}회차{isNew(p) && " · 신상품"}{p.gap != null && <> · WORKS 대비 {p.gap > 0 ? "+" : ""}{won(p.gap)}</>}</small></button>)}</div>
      </section>
      <section className="min-w-0 rounded-lg border bg-background p-4">{last && picked ? <>
        <h2 className="flex items-center gap-2 font-semibold">{picked.name} {picked.option}
          <span className="group relative inline-flex">
            <button type="button" aria-label="그래프 범례" aria-describedby="cost-chart-legend"><CircleAlert className="size-4 text-muted-foreground" /></button>
            <span id="cost-chart-legend" role="tooltip" className="invisible absolute left-0 top-full z-10 w-52 rounded border bg-background p-2 text-xs font-normal shadow group-hover:visible group-focus-within:visible">
              청록 · 수수료와 중국 배송비 포함 매입액<br />주황 · 배분 운임<br />검은 선 · WORKS 기준원가
            </span>
          </span>
        </h2><p className="text-sm text-muted-foreground">{picked.sku} · 전체 회차 원가 추이</p>
        <div className="my-4 flex flex-wrap gap-5 text-sm"><span>최근 개당 원가 <b>{won(last.cost)}</b></span><span>WORKS 기준 <b>{currentWorks==null?'미등록':won(currentWorks)}</b></span>{history.length>1 && <span>직전 회차 대비 <b>{won(last.cost-history[history.length-2].cost)}</b></span>}</div>
        {editingRound && <form key={editingKey} className="mb-3 flex flex-wrap items-end gap-2 text-sm" onSubmit={event => {
          event.preventDefault()
          const value = String(new FormData(event.currentTarget).get('price') ?? '').trim()
          const amount = Number(value)
          if (value && (!Number.isSafeInteger(amount) || amount < 1)) return setNotice('반영 판매가는 1원 이상 정수로 입력해 주세요.')
          const next = { ...prices }
          if (value) next[editingKey] = amount
          else delete next[editingKey]
          try {
            localStorage.setItem(PRICE_STORAGE_KEY, JSON.stringify(next))
            setPrices(next)
            setNotice(value ? `반영 판매가 ${won(amount)} 저장됨` : '반영 판매가 기록 삭제됨')
          } catch {
            setNotice('반영 판매가를 저장하지 못했습니다.')
          }
        }}>
          <label className="grid gap-1">반영 회차
            <select className="rounded border bg-background p-1.5" value={editingRound.id} onChange={e => { setPriceRound(e.target.value); setNotice('') }}>
              {history.slice().reverse().map(row => <option key={row.id} value={row.id}>{row.date} · {row.label}</option>)}
            </select>
          </label>
          <label className="grid gap-1">반영 판매가 (원)
            <input name="price" type="number" min="1" step="1" defaultValue={prices[editingKey] ?? ''} className="w-28 rounded border bg-background p-1.5 text-right" />
          </label>
          <button className="rounded border px-3 py-1.5">판매가 기록 저장</button>
          {canUpdateWorks && <button type="button" disabled={savingWorks} className="rounded border px-3 py-1.5 disabled:opacity-50" onClick={async () => {
            setSavingWorks(true)
            try {
              const result = await updateWorksCost(picked.sku, editingRound.id)
              setNotice(result.error ?? `WORKS 신규 원가 ${won(result.amount ?? 0)} 반영됨`)
            } catch {
              setNotice('WORKS 원가를 반영하지 못했습니다.')
            } finally {
              setSavingWorks(false)
            }
          }}>{savingWorks ? '원가 반영 중' : `WORKS 원가 반영 · ${won(editingRound.cost)}`}</button>}
        </form>}
        <p role="status" className="text-sm">{notice}</p>
        {prior && <div className="mb-4 rounded border bg-muted/30 p-3 text-sm">
          <h3 className="font-medium">직전 회차와 달라진 항목</h3>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            <span>매입단가 {prior.unitCny != null && last.unitCny != null ? `${prior.unitCny.toFixed(2)} → ${last.unitCny.toFixed(2)}위안` : '비교 자료 부족'}</span>
            <span>개당 부피 {beforeVolume != null && afterVolume != null ? `${beforeVolume.toFixed(5)} → ${afterVolume.toFixed(5)} CBM` : '비교 자료 부족'}</span>
            <span>개당 배분 운임 {won(freightPerUnit(prior))} → {won(freightPerUnit(last))}</span>
          </div>
          {beforeVolume != null && beforeVolume > 0 && afterVolume != null && afterVolume >= beforeVolume * 1.2 && <p className="mt-2 text-amber-800">개당 부피가 20% 이상 증가했습니다. 포장 규격과 입력값을 확인해 주세요.</p>}
        </div>}
        <div className="max-h-96 space-y-3 overflow-y-auto">{history.slice().reverse().map(p=>{
          const freight=p.qty>0?p.freight/p.qty:0
          const priceKey = JSON.stringify([p.sku, p.id])
          return <div key={priceKey} className="text-sm"><div className="flex justify-between"><span>{p.label}</span><strong>{won(p.cost)}</strong></div>
            <div className="relative my-1 flex h-4 rounded bg-slate-100"><span className="bg-teal-600" style={{width:Math.max(0,p.cost-freight)/ceiling*100+'%'}}/><span className="bg-amber-400" style={{width:freight/ceiling*100+'%'}}/>{currentWorks!=null && <span className="absolute h-full border-l-2 border-slate-900" style={{left:currentWorks/ceiling*100+'%'}}/>}</div>
            <small>매입 {won(p.cost-freight)} · 운임 {won(freight)}</small>
            {prices[priceKey] != null && <small className="ml-3 text-teal-700">반영가 {won(prices[priceKey])}</small>}</div>
        })}</div></>:<p>선택한 조건에 산출된 상품 원가가 없습니다.</p>}</section>
    </div>
    <details className="rounded-lg border bg-background p-4"><summary className="cursor-pointer font-medium">미산출 품목이 있는 회차 {incomplete.length}건</summary>{incomplete.map(r=><div key={r.id} className="border-b py-2 text-sm"><Link className="underline" href={'/purchasing/shipment-costs?shipment='+encodeURIComponent(r.id)}>{r.label}</Link> · {r.rows.length ? `미산출 ${r.rows.filter(p=>p.unitKrw==null).length}품목` : '원가 미산출'}<p className="text-muted-foreground">{r.issues.join(' · ') || '매입 단가·수량·배송비 확인 필요'}</p></div>)}</details>
  </div>
}
