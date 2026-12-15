'use client'

import Link from 'next/link'
import { useSyncExternalStore, useState } from 'react'

export type TaxCustomer = { id: string; name: string; businessNo: string; contact?: string }


type Deposit = { id: string; day: string; payer: string; amount: number; salesMonth?: string }
type Match = { customer: string; mode: '수동' | '자동'; reviewed: boolean }
type State = { deposits: Deposit[]; rules: Record<string, string>; matches: Record<string, Match> }

const initial: State = {
  deposits: [
    { id: 'D-103', day: '2026-12-14', payer: '가온김대표', amount: 330000, salesMonth: '2026-12' },
    { id: 'D-102', day: '2026-12-12', payer: '새봄상사', amount: 220000, salesMonth: '2026-12' },
    { id: 'D-101', day: '2026-12-11', payer: '가온김대표', amount: 110000, salesMonth: '2026-12' },
    { id: 'D-100', day: '2026-12-10', payer: '가온김대표', amount: 55000 },
  ],
  rules: {},
  matches: {},
}
const storageKey = 'funtastic-tax-workflow-preview-v1'
const localEvent = 'funtastic-tax-preview-change'
const money = new Intl.NumberFormat('ko-KR', { style: 'currency', currency: 'KRW' })
const control = 'rounded-md border bg-background px-3 py-2 text-sm'
const action = 'rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50'
const payerKey = (payer: string) => 'IBK:' + payer.trim().normalize('NFC')

function subscribe(callback: () => void) {
  window.addEventListener(localEvent, callback)
  window.addEventListener('storage', callback)
  return () => {
    window.removeEventListener(localEvent, callback)
    window.removeEventListener('storage', callback)
  }
}

function readState(raw: string): State {
  try { return raw ? JSON.parse(raw) : initial } catch { return initial }
}

function save(key: string, state: State) {
  localStorage.setItem(key, JSON.stringify(state))
  window.dispatchEvent(new Event(localEvent))
}

export function TaxWorkflow({ customers, workspaceId }: { customers: TaxCustomer[]; workspaceId?: string }) {
  const key = workspaceId ? storageKey + ':' + workspaceId : storageKey
  const saveWorkflow = (next: State) => save(key, next)
  const state = readState(useSyncExternalStore(subscribe, () => localStorage.getItem(key) ?? '', () => ''))
  const [tab, setTab] = useState<'match' | 'monthly'>('match')
  const [month, setMonth] = useState('2026-12')
  const [message, setMessage] = useState('')
  const [selected, setSelected] = useState<Record<string, string>>({})

  function assign(deposit: Deposit) {
    const customer = selected[deposit.id]
    if (!customer) return
    saveWorkflow({
      ...state,
      rules: { ...state.rules, [payerKey(deposit.payer)]: customer },
      matches: { ...state.matches, [deposit.id]: { customer, mode: '수동', reviewed: false } },
    })
    setMessage(deposit.payer + '의 매칭 규칙을 저장했습니다.')
  }

  function autoMatch(deposits = state.deposits) {
    const matches = { ...state.matches }
    let count = 0
    for (const deposit of deposits) {
      const customer = state.rules[payerKey(deposit.payer)]
      if (matches[deposit.id] || !customers.some((entry) => entry.id === customer)) continue
      matches[deposit.id] = { customer, mode: '자동', reviewed: false }
      count++
    }
    saveWorkflow({ ...state, deposits, matches })
    setMessage('자동 매칭 ' + count + '건을 반영했습니다.')
  }

  function receive() {
    const deposit = {
      id: 'D-' + crypto.randomUUID().slice(0, 8),
      day: '2026-12-14', payer: '가온김대표', amount: 165000, salesMonth: '2026-12',
    }
    autoMatch([deposit, ...state.deposits])
  }

  const summary = customers.map((customer) => {
    const matches = state.deposits.filter((row) => state.matches[row.id]?.customer === customer.id)
    const received = matches.filter((row) => row.day.startsWith(month))
    const eligible = matches.filter((row) => row.salesMonth === month && state.matches[row.id].reviewed)
    const gross = eligible.reduce((sum, row) => sum + row.amount, 0)
    const supply = Math.round(gross / 1.1)
    return { ...customer, count: received.length, received: received.reduce((sum, row) => sum + row.amount, 0), gross, supply, vat: gross - supply }
  })

  function exportDraft() {
    const rows = summary.filter((row) => row.gross > 0)
    const csv = [
      ['귀속월', '거래처', '사업자등록번호', '공급가액', '부가세', '합계'],
      ...rows.map((row) => [month, row.name, row.businessNo, row.supply, row.vat, row.gross]),
    ].map((row) => row.join(',')).join('\r\n')
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = month + '-세금계산서-검토용.csv'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    setMessage('검토용 발행 자료를 내려받았습니다.')
  }

  return (
    <section className="space-y-4">
      <header>
        <h1 className="text-2xl font-semibold">입금 · 세금계산서</h1>
        <p className="mt-1 text-sm text-muted-foreground">로컬 시안 · 예시 입금 사용 · 저장 내용은 이 브라우저에 보관</p>
      </header>
      <p className="text-sm text-muted-foreground">매칭 대상은 <Link href="/operations/clients" className="font-medium text-foreground underline underline-offset-2">설정 → 거래처 정보</Link>의 등록 거래처입니다. {workspaceId ? null : "로그인 없는 미리보기에는 예시 거래처를 표시합니다."}</p>
      <nav className="flex gap-2 border-b pb-2" aria-label="세금계산서 작업">
        <button aria-pressed={tab === 'match'} className={tab === 'match' ? action : control} onClick={() => setTab('match')}>입금 조회·매칭</button>
        <button aria-pressed={tab === 'monthly'} className={tab === 'monthly' ? action : control} onClick={() => setTab('monthly')}>월별 세금계산서</button>
      </nav>
      {message && <p role="status" className="text-sm">{message}</p>}
      {tab === 'match' ? (
        <>
          {!customers.length && <p className="text-sm text-muted-foreground">등록된 거래처가 없습니다.</p>}
          <div className="flex flex-wrap gap-2">
            <button className={action} onClick={() => autoMatch()}>미매칭 자동 매칭</button>
            <button className={control} onClick={receive}>같은 입금자로 예시 입금 추가</button>
          </div>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full whitespace-nowrap text-left text-sm [&_td]:p-3 [&_th]:p-3">
              <thead className="bg-muted/50"><tr><th>입금일</th><th>입금자</th><th>입금액</th><th>거래처 매칭</th><th>매출 확인</th></tr></thead>
              <tbody>{state.deposits.map((deposit) => {
                const match = state.matches[deposit.id]
                return (
                  <tr key={deposit.id} className="border-t">
                    <td>{deposit.day}</td><td>{deposit.payer}</td><td>{money.format(deposit.amount)}</td>
                    <td>
                      {match && <div className="mb-1 font-medium">{customers.find((c) => c.id === match.customer)?.name} · {match.mode}</div>}
                      <div className="flex gap-2">
                        <select aria-label={'거래처 선택 ' + deposit.id} className={control} value={selected[deposit.id] ?? ''} onChange={(e) => setSelected({ ...selected, [deposit.id]: e.target.value })}>
                          <option value="">등록 거래처 선택</option>
                          {customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name}{customer.contact ? ' · ' + customer.contact : ''}{customer.businessNo ? ' · ' + customer.businessNo : ''}</option>)}
                        </select>
                        <button className={control + ' disabled:opacity-50'} disabled={!selected[deposit.id]} onClick={() => assign(deposit)}>매칭·규칙 저장</button>
                      </div>
                    </td>
                    <td>{deposit.salesMonth ? <label className="flex items-center gap-2">
                      <input type="checkbox" disabled={!match} checked={match?.reviewed ?? false}
                        onChange={(e) => saveWorkflow({ ...state, matches: { ...state.matches, [deposit.id]: { ...match, reviewed: e.target.checked } } })} />
                      {deposit.salesMonth} 매출 확인
                    </label> : '공급 정보 미확인'}</td>
                  </tr>
                )
              })}</tbody>
            </table>
          </div>
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <label className="grid gap-1 text-sm">조회 월<input type="month" className={control} value={month} onChange={(e) => setMonth(e.target.value)} /></label>
            <button className={action} disabled={!summary.some((row) => row.gross > 0)} onClick={exportDraft}>검토용 CSV 내려받기</button>
          </div>
          <p className="text-sm text-muted-foreground">발행 후보에는 매출 확인을 마친 예시 건만 포함됩니다. 예시 금액은 부가세 10% 포함으로 계산합니다.</p>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full whitespace-nowrap text-left text-sm [&_td]:p-3 [&_th]:p-3">
              <thead className="bg-muted/50"><tr><th>거래처</th><th>사업자등록번호</th><th>입금 건수</th><th>입금 합계</th><th>발행 후보 합계</th><th>공급가액</th><th>부가세</th></tr></thead>
              <tbody>{summary.map((row) => <tr className="border-t" key={row.id}>
                <td>{row.name}</td><td>{row.businessNo}</td><td>{row.count}건</td>
                <td>{money.format(row.received)}</td><td>{money.format(row.gross)}</td>
                <td>{money.format(row.supply)}</td><td>{money.format(row.vat)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}
