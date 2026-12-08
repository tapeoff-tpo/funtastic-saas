'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useMemo, useState } from 'react'
import type { CostRound } from './dashboard-data'

const won = (value: number) => Math.round(value).toLocaleString('ko-KR') + '원'
export function CostDashboard({ rounds, selected }: { rounds: CostRound[]; selected?: string }) {
  const [query,setQuery] = useState('')
  const [sku,setSku] = useState('')
  const router = useRouter()
  const focus = selected ?? ''
  const scoped = useMemo(()=>rounds.filter(r=>!focus || r.id===focus),[rounds,focus])
  const products = useMemo(()=>{
    const items = new Map<string,{sku:string;name:string;option?:string;count:number;gap:number|null}>()
    for(const round of scoped) for(const row of round.rows) {
      if(row.unitKrw == null) continue
      items.set(row.sku,{...row,count:(items.get(row.sku)?.count ?? 0)+1,gap:row.works == null ? null : row.unitKrw-row.works})
    }
    return [...items.values()].sort((a,b)=>(b.gap ?? -Infinity)-(a.gap ?? -Infinity) || b.count-a.count || a.sku.localeCompare(b.sku))
  },[scoped])
  const filtered = products.filter(p=>[p.sku,p.name,p.option].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const picked = filtered.find(p=>p.sku===sku) ?? filtered[0]
  const history = useMemo(()=>rounds.flatMap(r=>{
    const row=r.rows.find(p=>p.sku===picked?.sku)
    return row && row.unitKrw!=null ? [{...row,cost:row.unitKrw,date:r.date,id:r.id,label:r.label}] : []
  }),[rounds,picked?.sku])
  const last = history.at(-1)
  const computed = scoped.filter(r=>r.rows.some(p=>p.unitKrw!=null))
  const incomplete = scoped.filter(r=>!r.rows.length || r.rows.some(p=>p.unitKrw==null))
  const ceiling = Math.max(1,...history.flatMap(p=>[p.cost,p.works ?? 0]))
  return <div className="space-y-4">
    <select aria-label="분석 회차" className="rounded border bg-background p-2 text-sm" value={focus} onChange={e=>router.push('/purchasing/shipment-cost-analysis'+(e.target.value ? '?shipment='+encodeURIComponent(e.target.value) : ''))}>
      <option value="">전체 회차</option>{rounds.slice().reverse().map(r=><option key={r.id} value={r.id}>{r.label}</option>)}
    </select>
    <div className="grid grid-cols-3 gap-3">{[['분석 대상 회차',scoped.length],['원가 산출 회차',computed.length],['원가 산출 품목',products.length]].map(([label,value])=><div key={label} className="rounded-lg border bg-background p-4"><div className="text-sm text-muted-foreground">{label}</div><strong className="text-2xl">{value.toLocaleString()}</strong></div>)}</div>
    <div className="grid gap-4 lg:grid-cols-[minmax(240px,1fr)_2fr]">
      <section className="rounded-lg border bg-background p-4"><h2 className="font-semibold">상품별 원가</h2>
        <input aria-label="상품 검색" placeholder="상품명·옵션·품목코드 검색" value={query} onChange={e=>setQuery(e.target.value)} className="my-3 w-full rounded border p-2 text-sm"/>
        <p className="mb-2 text-xs text-muted-foreground">최근 원가가 WORKS 기준보다 많이 오른 순</p>
        <div className="max-h-96 overflow-y-auto">{filtered.map(p=><button key={p.sku} onClick={()=>setSku(p.sku)} aria-pressed={p.sku===picked?.sku} className="block w-full border-b p-2 text-left text-sm aria-pressed:bg-teal-50">{p.name} {p.option}<small className="block text-muted-foreground">{p.sku} · {p.count}회차</small></button>)}</div>
      </section>
      <section className="min-w-0 rounded-lg border bg-background p-4">{last && picked ? <>
        <h2 className="font-semibold">{picked.name} {picked.option}</h2><p className="text-sm text-muted-foreground">{picked.sku} · 전체 회차 원가 추이</p>
        <div className="my-4 flex flex-wrap gap-5 text-sm"><span>최근 개당 원가 <b>{won(last.cost)}</b></span><span>WORKS 기준 <b>{last.works==null?'미등록':won(last.works)}</b></span>{history.length>1 && <span>직전 회차 대비 <b>{won(last.cost-history[history.length-2].cost)}</b></span>}</div>
        <p className="mb-2 text-xs text-muted-foreground">청록은 수수료·중국 배송비 포함 매입액, 주황은 배분 운임, 검은 선은 WORKS 기준원가입니다.</p>
        <div className="max-h-96 space-y-3 overflow-y-auto">{history.slice().reverse().map(p=>{
          const freight=p.qty>0?p.freight/p.qty:0
          return <div key={p.id} className="text-sm"><div className="flex justify-between"><span>{p.label}</span><strong>{won(p.cost)}</strong></div>
            <div className="relative my-1 flex h-4 rounded bg-slate-100"><span className="bg-teal-600" style={{width:Math.max(0,p.cost-freight)/ceiling*100+'%'}}/><span className="bg-amber-400" style={{width:freight/ceiling*100+'%'}}/>{p.works!=null && <span className="absolute h-full border-l-2 border-slate-900" style={{left:p.works/ceiling*100+'%'}}/>}</div>
            <small>매입 {won(p.cost-freight)} · 운임 {won(freight)}</small></div>
        })}</div></>:<p>선택한 조건에 산출된 상품 원가가 없습니다.</p>}</section>
    </div>
    <details className="rounded-lg border bg-background p-4"><summary className="cursor-pointer font-medium">미산출 품목이 있는 회차 {incomplete.length}건</summary>{incomplete.map(r=><div key={r.id} className="border-b py-2 text-sm"><Link className="underline" href={'/purchasing/shipment-costs?shipment='+encodeURIComponent(r.id)}>{r.label}</Link> · {r.rows.length ? `미산출 ${r.rows.filter(p=>p.unitKrw==null).length}품목` : '원가 미산출'}<p className="text-muted-foreground">{r.issues.join(' · ') || '매입 단가·수량·배송비 확인 필요'}</p></div>)}</details>
  </div>
}
