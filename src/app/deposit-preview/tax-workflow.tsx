'use client'

import Link from 'next/link'
import type { DepositOrderLookup } from '@/lib/purchasing/deposit-order-candidates'
import { DepositOrderCheck } from './deposit-order-check'
import { defaultDepositPeriod, isDepositPeriod, type DepositPeriod } from '@/lib/purchasing/deposit-period'
import { useMemo, useSyncExternalStore, useState } from 'react'

export type TaxCustomer = { id: string; name: string; businessNo: string; contact?: string; dormant?: boolean; b2bPin?: string | null }


type Deposit = { id: string; day: string; payer: string; amount: number; salesMonth?: string }
type Match = { customer: string; mode: '수동' | '자동'; reviewed: boolean; orderNo?: string }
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
const koreaTime = new Intl.DateTimeFormat('ko-KR', {
  dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Seoul',
})
const companyNameKey = (name: string) => name.normalize('NFC').replace(/\s+/g, '').toLocaleLowerCase()

type DepositSnapshot = { deposits: Deposit[]; checkedAt: string; period: DepositPeriod }

type Source = { status: 'idle' | 'unconfigured' | 'unavailable' | 'invalid-period' | 'ready'; deposits: Deposit[] }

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

function readDepositSnapshot(raw: string): DepositSnapshot | null {
  try {
    const cached = raw ? JSON.parse(raw) : null
    return isDepositPeriod(cached?.period) ? cached : null
  } catch { return null }
}

function save(key: string, state: State) {
  localStorage.setItem(key, JSON.stringify(state))
  window.dispatchEvent(new Event(localEvent))
}

export function TaxWorkflow({ customers, workspaceId, snapshotOwnerId, refreshDepositsAction, lookupOrdersAction, reactivateCustomerAction }: { customers: TaxCustomer[]; workspaceId?: string; snapshotOwnerId?: string; refreshDepositsAction?: (period: DepositPeriod) => Promise<Source>; lookupOrdersAction?: (id: string) => Promise<DepositOrderLookup>; reactivateCustomerAction?: (id: string) => Promise<boolean> }) {
  const [requestSource, setSource] = useState<Source | undefined>(() => refreshDepositsAction ? { status: 'idle', deposits: [] } : undefined)
  const [refreshing, setRefreshing] = useState(false)
  const key = refreshDepositsAction ? storageKey + ':b2b:' + (workspaceId ?? 'preview') : workspaceId ? storageKey + ':' + workspaceId : storageKey
  const snapshotKey = refreshDepositsAction ? key + ':deposits:' + (snapshotOwnerId ?? 'preview') : null
  const savedSnapshotRaw = useSyncExternalStore(subscribe, () => {
    try { return snapshotKey ? sessionStorage.getItem(snapshotKey) ?? '' : '' } catch { return '' }
  }, () => '')
  const storedSnapshot = useMemo(() => readDepositSnapshot(savedSnapshotRaw), [savedSnapshotRaw])
  const [draftPeriod, setDraftPeriod] = useState<DepositPeriod | null>(null)
  const [currentSnapshot, setCurrentSnapshot] = useState<DepositSnapshot | null>(null)
  const depositSnapshot = currentSnapshot ?? storedSnapshot
  const period = draftPeriod ?? depositSnapshot?.period ?? defaultDepositPeriod()
  const source: Source | undefined = depositSnapshot && refreshDepositsAction
    ? { status: 'ready', deposits: depositSnapshot.deposits }
    : requestSource
  const [snapshot, setSnapshot] = useState<State | null>(null)
  const [paste, setPaste] = useState('')
  const saveWorkflow = (next: State) => snapshot ? setSnapshot(next) : save(key, source ? { ...next, deposits: [] } : next)
  const saved = readState(useSyncExternalStore(subscribe, () => localStorage.getItem(key) ?? '', () => ''))
  const state = snapshot ?? (source ? { ...saved, deposits: source.deposits } : saved)
  const activeCustomers = useMemo(() => customers.filter((customer) => !customer.dormant), [customers])
  const activeIds = useMemo(() => new Set(activeCustomers.map((customer) => customer.id)), [activeCustomers])
  const { customersByName, customersByPin } = useMemo(() => {
    const customersByName = new Map<string, Set<string>>()
    const customersByPin = new Map<string, Set<string>>()
    for (const customer of activeCustomers) {
      const name = companyNameKey(customer.name)
      if (name) {
        const ids = customersByName.get(name) ?? new Set<string>()
        ids.add(customer.id)
        customersByName.set(name, ids)
      }
      if (customer.b2bPin && /^\d{5}$/.test(customer.b2bPin)) {
        const ids = customersByPin.get(customer.b2bPin) ?? new Set<string>()
        ids.add(customer.id)
        customersByPin.set(customer.b2bPin, ids)
      }
    }
    return { customersByName, customersByPin }
  }, [activeCustomers])
  const customerNames = useMemo(() => new Map(customers.map((customer) => [customer.id, customer.name])), [customers])
  const lastRefresh = depositSnapshot ? new Date(depositSnapshot.checkedAt) : null
  const [tab, setTab] = useState<'match' | 'monthly'>('match')
  const [selectedMonth, setMonth] = useState('')
  const [voucherDateByMonth, setVoucherDateByMonth] = useState<Record<string, string>>({})
  const [message, setMessage] = useState('')
  const [matchMessage, setMatchMessage] = useState('')
  const [customerSearch, setCustomerSearch] = useState<{ depositId: string; query: string } | null>(null)
  const [page, setPage] = useState(0)
  const [depositQuery, setDepositQuery] = useState('')
  const [appliedQuery, setAppliedQuery] = useState('')
  const [matchFilter, setMatchFilter] = useState<'all' | 'matched' | 'unmatched' | 'candidates'>('all')
  const orderedDeposits = useMemo(() => [...state.deposits].sort((a, b) => b.day.localeCompare(a.day)), [state.deposits])
  const month = selectedMonth || orderedDeposits[0]?.day.slice(0, 7) || '2026-12'
  const [voucherYear, voucherMonth] = month.split('-').map(Number)
  const lastVoucherDay = new Date(Date.UTC(voucherYear, voucherMonth, 0)).getUTCDate()
  const voucherDate = voucherDateByMonth[month] ?? month + '-' + (lastVoucherDay - 1)
  const amountQuery = appliedQuery.replace(/[^0-9]/g, '')
  const searchedDeposits = appliedQuery ? orderedDeposits.filter((deposit) =>
    deposit.payer.toLocaleLowerCase().includes(appliedQuery) ||
    (/^[\d,\s₩원]+$/.test(appliedQuery) && amountQuery !== '' && String(deposit.amount) === amountQuery),
  ) : orderedDeposits
  const candidatesByDeposit = new Map<string, string[]>()
  for (const deposit of searchedDeposits) {
    if (state.matches[deposit.id]) continue
    const { customer, candidates } = matchingCandidates(deposit.payer)
    if (!customer && candidates.length > 1) candidatesByDeposit.set(deposit.id, candidates)
  }
  const matchedCount = searchedDeposits.filter((deposit) => Boolean(state.matches[deposit.id])).length
  const matchFilters = [
    { value: 'all', label: '전체', count: searchedDeposits.length },
    { value: 'matched', label: '매칭 완료', count: matchedCount },
    { value: 'unmatched', label: '미매칭', count: searchedDeposits.length - matchedCount },
    { value: 'candidates', label: '후보', count: candidatesByDeposit.size },
  ] as const
  const filteredDeposits = matchFilter === 'all' ? searchedDeposits : searchedDeposits.filter((deposit) =>
    matchFilter === 'candidates' ? candidatesByDeposit.has(deposit.id)
      : Boolean(state.matches[deposit.id]) === (matchFilter === 'matched'),
  )
  const lastPage = Math.max(0, Math.ceil(filteredDeposits.length / 25) - 1)
  const currentPage = Math.min(page, lastPage)
  const visibleDeposits = filteredDeposits.slice(currentPage * 25, (currentPage + 1) * 25)
  const customerQuery = customerSearch?.query.trim().toLocaleLowerCase() ?? ''
  const businessQuery = /^[\d\s-]+$/.test(customerQuery) ? customerQuery.replace(/\D/g, '') : ''
  const pinMatches = /^\d{5}$/.test(customerQuery)
    ? activeCustomers.filter((customer) => customer.b2bPin === customerQuery) : []
  const choices = pinMatches.length ? pinMatches.slice(0, 10) : customerQuery ? activeCustomers.filter((customer) =>
    [customer.name, customer.contact, customer.businessNo].some((value) => value?.toLocaleLowerCase().includes(customerQuery)) ||
    (businessQuery && customer.businessNo.replace(/\D/g, '').includes(businessQuery)),
  ).slice(0, 10) : []
  function matchingCandidates(payer: string) {
    const pins = new Set<string>()
    const payerName = payer.replace(/[0-9]+/g, (digits) => {
      const ids = customersByPin.get(digits)
      if (!ids) return digits
      for (const id of ids) pins.add(id)
      return ''
    }).trim().replace(/[()[\]·:_-]+$/, '')
    const names = new Set(customersByName.get(companyNameKey(payer)))
    for (const id of customersByName.get(companyNameKey(payerName)) ?? []) names.add(id)
    const [pin] = pins
    const [name] = names
    const customer = pins.size === 1 && (!names.size || names.has(pin))
      ? pin : pins.size === 0 && names.size === 1 ? name : undefined
    return { customer, candidates: [...new Set([...pins, ...names])] }
  }

  const [selected, setSelected] = useState<Record<string, string>>({})

  async function refreshDeposits() {
    if (!refreshDepositsAction || refreshing) return
    if (!isDepositPeriod(period)) {
      setMessage('시작일과 종료일을 확인해 주세요.')
      return
    }
    setRefreshing(true)
    setMessage('')
    setMatchMessage('')
    try {
      const next = await refreshDepositsAction(period)
      if (next.status === 'ready') {
        const samePeriod = depositSnapshot?.period.from === period.from && depositSnapshot.period.to === period.to
        const merged = new Map((samePeriod ? depositSnapshot.deposits : []).map((deposit) => [deposit.id, deposit]))
        for (const deposit of next.deposits) merged.set(deposit.id, deposit)
        const refreshed = { deposits: [...merged.values()], checkedAt: new Date().toISOString(), period }
        setSource(next)
        setCurrentSnapshot(refreshed)
        try {
          if (snapshotKey) sessionStorage.setItem(snapshotKey, JSON.stringify(refreshed))
        } catch {
          // Keep the list available in the mounted page if browser storage is unavailable.
        }
        setPage(0)
        setMonth('')
        setCustomerSearch(null)
        setMessage('입금 내역 ' + next.deposits.length + '건을 불러왔습니다.')
      } else if (source?.status === 'ready') {
        setMessage('새 입금 내역을 조회하지 못했습니다. 이전 조회 결과를 표시합니다.')
      } else {
        setSource(next)
      }
    } catch {
      setMessage('입금 내역을 조회하지 못했습니다.')
    } finally {
      setRefreshing(false)
    }
  }

  function searchDeposits() {
    if (refreshDepositsAction && !isDepositPeriod(period)) {
      setMessage('시작일과 종료일을 확인해 주세요.')
      return
    }
    setAppliedQuery(depositQuery.trim().toLocaleLowerCase())
    setPage(0)
    setCustomerSearch(null)
    if (refreshDepositsAction &&
        (period.from !== depositSnapshot?.period.from || period.to !== depositSnapshot.period.to)) {
      void refreshDeposits()
    }
  }

  function importSnapshot() {
    const deposits = paste.trim().split(/\r?\n/).map((line, index) => {
      const [day = '', payer = '', raw = ''] = line.split('\t')
      const amount = Number(raw.trim().replace(/,/g, '').replace(/원$/, ''))
      return { id: 'B2B-' + (index + 1), day: day.trim(), payer: payer.trim(), amount }
    })
    if (deposits.some((row) => !/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(row.day) ||
      !row.payer || !Number.isSafeInteger(row.amount) || row.amount <= 0)) {
      setMessage('입금일시, 입금자명, 양수 입금액을 탭으로 구분해 입력해 주세요.')
      return
    }
    setSnapshot({ deposits, rules: {}, matches: {} })
    setSelected({})
    setCustomerSearch(null)
    setPage(0)
    setMonth(deposits[0].day.slice(0, 7))
    setPaste('')
    setMessage('실제 입금 ' + deposits.length + '건을 현재 탭에 불러왔습니다.')
  }

  function assign(deposit: Deposit, customer = selected[deposit.id], orderNo?: string) {
    if (!activeIds.has(customer)) return
    saveWorkflow({
      ...state,
      matches: { ...state.matches, [deposit.id]: { customer, mode: '수동', reviewed: false, orderNo } },
    })
    setSelected((current) => ({ ...current, [deposit.id]: '' }))
    setCustomerSearch(null)
    setMatchMessage('')
    setMessage(deposit.payer + '의 매칭을 저장했습니다.')
  }

  function autoMatch() {
    if (!state.deposits.length) {
      setMatchMessage('입금 내역을 먼저 불러와 주세요.')
      return
    }
    const unmatched = state.deposits.filter((deposit) => !state.matches[deposit.id])
    if (!unmatched.length) {
      setMatchMessage('조회한 입금이 모두 매칭되어 있습니다.')
      return
    }
    const matches = { ...state.matches }
    let count = 0
    let ambiguous = 0
    for (const deposit of unmatched) {
      if (!deposit.payer) continue
      const { customer, candidates } = matchingCandidates(deposit.payer)
      if (!customer) {
        if (candidates.length > 1) ambiguous++
        continue
      }
      matches[deposit.id] = { customer, mode: '자동', reviewed: false }
      count++
    }
    if (count) saveWorkflow({ ...state, matches })
    setMatchMessage((count
      ? '자동 매칭 ' + count + '건을 반영했습니다.'
      : '입금자명이나 PIN이 일치하는 거래처를 확정하지 못했습니다.')
      + (ambiguous ? ' 후보가 겹치는 ' + ambiguous + '건은 미매칭으로 남겼습니다.' : ''))
  }

  function receive() {
    const deposit = {
      id: 'D-' + crypto.randomUUID().slice(0, 8),
      day: '2026-12-14 15:30:00', payer: '가온김대표', amount: 165000, salesMonth: '2026-12',
    }
    saveWorkflow({ ...state, deposits: [deposit, ...state.deposits] })
    setMessage('예시 입금을 추가했습니다.')
  }

  const monthlyTotals = new Map<string, { count: number; received: number }>()
  if (tab === 'monthly') {
    for (const deposit of state.deposits) {
      const match = state.matches[deposit.id]
      if (!match || !deposit.day.startsWith(month)) continue
      const total = monthlyTotals.get(match.customer) ?? { count: 0, received: 0 }
      total.count++
      total.received += deposit.amount
      monthlyTotals.set(match.customer, total)
    }
  }
  const summary = tab === 'monthly' ? customers.flatMap((customer) => {
    const total = monthlyTotals.get(customer.id)
    if (!total) return []
    const supply = Math.round(total.received / 11 * 10)
    return [{ ...customer, ...total, supply, vat: total.received - supply }]
  }) : []

  async function exportDraft() {
    const rows = summary.filter((row) => row.received > 0)
    if (!rows.length || !voucherDate.startsWith(month + '-')) return
    try {
      const { utils, writeFile } = await import('xlsx')
      const sheet = utils.aoa_to_sheet([
        ['전표일자', '부가세유형', '거래처코드', '거래처명', '공급가액', '외화금액', '환율', '부가세', '적요', '매출계정코드', '입금계좌', '수수료', '결과'],
        ...rows.map((row) => [
          voucherDate.replaceAll('-', ''), null, row.businessNo.replaceAll('-', '').trim(), row.name,
          row.supply, null, null, row.vat, null, '4019', '001', null, null,
        ]),
      ])
      sheet['!cols'] = [9.25, 11.25, 11, 9, 13.625, 13.625, 13.625, 13.625, 5.25, 13.25, 9.25, 13.625, 9]
        .map((wch) => ({ wch }))
      const workbook = utils.book_new()
      utils.book_append_sheet(workbook, sheet, '1_매출전표 I')
      writeFile(workbook, month + '-매출전표.xlsx')
      setMessage('매출전표 엑셀을 내려받았습니다.')
    } catch {
      setMessage('매출전표 엑셀을 만들지 못했습니다.')
    }
  }

  return (
    <section className="space-y-4">
      <header>
        <h1 className="text-2xl font-semibold">입금 · 세금계산서</h1>
        <p className="mt-1 text-sm text-muted-foreground">{source ? (workspaceId ? 'B2B RTPay 입금 내역' : '로컬 시안 · 예시 입금') : snapshot ? 'B2B 실제 입금 스냅샷 · 현재 탭에서만 사용' : '로컬 시안 · 예시 입금 사용 · 저장 내용은 이 브라우저에 보관'}</p>
      </header>
      <p className="text-sm text-muted-foreground">매칭 대상은 <Link href="/operations/clients" className="font-medium text-foreground underline underline-offset-2">설정 → 거래처 정보</Link>의 등록 거래처입니다. {workspaceId ? null : "로그인 없는 미리보기에는 예시 거래처를 표시합니다."}</p>
      <nav className="flex gap-2 border-b pb-2" aria-label="세금계산서 작업">
        <button aria-pressed={tab === 'match'} className={tab === 'match' ? action : control} onClick={() => setTab('match')}>입금 조회·매칭</button>
        <button aria-pressed={tab === 'monthly'} className={tab === 'monthly' ? action : control} onClick={() => setTab('monthly')}>월별 세금계산서</button>
      </nav>
      {source?.status === 'idle' && <p className="text-sm text-muted-foreground">버튼을 누르면 B2B 입금 내역을 한 번 조회합니다.</p>}
      {source?.status === 'unconfigured' && <p className="text-sm text-muted-foreground">B2B 입금 연동 설정이 필요합니다.</p>}
      {source?.status === 'unavailable' && <p role="alert" className="text-sm">B2B 입금 내역을 불러오지 못했습니다. 잠시 후 입금 내역 새로고침을 다시 눌러 주세요.</p>}
      {message && <p role="status" className="text-sm">{message}</p>}
      {tab === 'match' ? (
        <>
          {!customers.length && <p className="text-sm text-muted-foreground">등록된 거래처가 없습니다.</p>}
          <div className="flex flex-wrap items-end gap-2">
            {refreshDepositsAction && (
              <>
                <label className="grid gap-1 text-sm">시작일
                  <input type="date" className={control} value={period.from} disabled={refreshing}
                    onChange={(event) => setDraftPeriod({ ...period, from: event.target.value })} />
                </label>
                <label className="grid gap-1 text-sm">종료일
                  <input type="date" className={control} value={period.to} disabled={refreshing}
                    onChange={(event) => setDraftPeriod({ ...period, to: event.target.value })} />
                </label>
                <button type="button" className={control} disabled={refreshing} onClick={() => setDraftPeriod(defaultDepositPeriod())}>최근 7일</button>
              </>
            )}
            {refreshDepositsAction && (
              <button type="button" className={action} disabled={refreshing} onClick={refreshDeposits}>
                {refreshing ? '조회 중…' : '입금 내역 새로고침'}
              </button>
            )}
            <form className="flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); searchDeposits() }}>
              <label className="grid gap-1 text-sm">입금 검색
                <input type="search" className={control} value={depositQuery} placeholder="입금자명 또는 입금액"
                  onChange={(event) => setDepositQuery(event.target.value)} />
              </label>
              <button type="submit" className={action} disabled={refreshing}>검색</button>
            </form>
            <button type="button" className={control} disabled={refreshing} onClick={autoMatch}>자동 매칭</button>
            {!source && !snapshot && <button className={control} onClick={receive}>같은 입금자로 예시 입금 추가</button>}
          </div>
          {matchMessage && <p role="status" className="text-sm">{matchMessage}</p>}
          {lastRefresh && depositSnapshot && <p className="text-xs text-muted-foreground">
            표시 기간 {depositSnapshot.period.from} ~ {depositSnapshot.period.to} · 마지막 조회 {koreaTime.format(lastRefresh)} (한국시간)
          </p>}
          {!source && <details className="rounded-md border p-3">
            <summary className="cursor-pointer text-sm">실제 입금 임시 가져오기</summary>
            <label className="mt-2 grid gap-1 text-sm">
              입금일시, 입금자명, 입금액 (탭으로 구분)
              <textarea rows={4} className={control} value={paste} onChange={(e) => setPaste(e.target.value)} />
            </label>
            <button className={action + ' mt-2'} disabled={!paste.trim()} onClick={importSnapshot}>현재 탭에 가져오기</button>
          </details>}
          <div role="group" aria-label="매칭 상태" className="flex flex-wrap gap-2">
            {matchFilters.map(({ value, label, count }) => (
              <button key={value} type="button" aria-pressed={matchFilter === value}
                className={matchFilter === value ? action : control}
                onClick={() => { setMatchFilter(value); setPage(0) }}>
                {label} {count}건
              </button>
            ))}
          </div>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full whitespace-nowrap text-left text-sm [&_td]:p-3 [&_th]:p-3">
              <thead className="bg-muted/50"><tr><th scope="col" aria-sort="descending">입금일시 (최신순)</th><th>입금자</th><th>입금액</th><th>거래처 매칭</th></tr></thead>
              <tbody>{(source?.status === 'ready' || appliedQuery || matchFilter !== 'all') && !visibleDeposits.length && (
                <tr><td colSpan={4} className="text-center text-muted-foreground">{appliedQuery || matchFilter !== 'all' ? '조회 조건에 맞는 입금 내역이 없습니다.' : '조회 기간에 입금 내역이 없습니다.'}</td></tr>
              )}{visibleDeposits.map((deposit) => {
                const match = state.matches[deposit.id]
                const candidates = candidatesByDeposit.get(deposit.id)
                return (
                  <tr key={deposit.id} className="border-t">
                    <td>{deposit.day}</td><td>{deposit.payer || "미기재"}</td><td>{money.format(deposit.amount)}</td>
                    <td>
                      {match && <div className="mb-1 font-medium">{customerNames.get(match.customer) ?? '거래처 확인 필요'} · {match.mode}</div>}
                      {match?.orderNo && <p className="mb-1 text-xs text-muted-foreground">확인한 주문 {match.orderNo}</p>}
                      {candidates && (
                        <div className="mb-2 rounded-md border bg-muted/40 p-2">
                          <p className="text-xs font-medium">매칭 후보 {candidates.length}곳 · 직접 확인</p>
                          <ul className="mt-1 space-y-1">
                            {candidates.map((id) => {
                              const candidate = customers.find((customer) => customer.id === id)
                              if (!candidate) return null
                              const details = [candidate.businessNo, candidate.contact, candidate.b2bPin && 'PIN ' + candidate.b2bPin].filter(Boolean)
                              return (
                                <li key={id}>
                                  <button type="button" className={control} aria-pressed={selected[deposit.id] === id}
                                    onClick={() => {
                                      setSelected((current) => ({ ...current, [deposit.id]: id }))
                                      setCustomerSearch(null)
                                    }}>
                                    {candidate.name}{details.length > 0 && ' · ' + details.join(' · ')}
                                  </button>
                                </li>
                              )
                            })}
                          </ul>
                        </div>
                      )}
                      <div className="flex flex-wrap items-start gap-2">
                        <div className="min-w-56">
                          <input
                            className={control + ' w-full'}
                            type="search"
                            aria-label={'거래처 검색 ' + deposit.id}
                            placeholder="거래처명, 담당자, 사업자번호, PIN"
                            value={customerSearch?.depositId === deposit.id ? customerSearch.query : customerNames.get(selected[deposit.id]) ?? ''}
                            onChange={(event) => {
                              setCustomerSearch({ depositId: deposit.id, query: event.target.value })
                              setSelected((current) => ({ ...current, [deposit.id]: '' }))
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'Escape') setCustomerSearch(null)
                            }}
                          />
                          {customerSearch?.depositId === deposit.id && customerQuery && (
                            choices.length ? (
                              <ul aria-label="거래처 검색 결과" className="mt-1 max-h-48 overflow-y-auto whitespace-normal rounded-md border bg-background">
                                {choices.map((customer) => (
                                  <li key={customer.id}>
                                    <button type="button" className="block w-full px-3 py-2 text-left text-sm hover:bg-muted focus-visible:bg-muted"
                                      onClick={() => {
                                        setSelected((current) => ({ ...current, [deposit.id]: customer.id }))
                                        setCustomerSearch(null)
                                      }}>
                                      {customer.name}
                                      {[customer.contact, customer.businessNo, customer.b2bPin].filter(Boolean).length > 0 && (
                                        <span className="block text-xs text-muted-foreground">
                                          {[customer.contact, customer.businessNo, customer.b2bPin && 'PIN ' + customer.b2bPin].filter(Boolean).join(' · ')}
                                        </span>
                                      )}
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            ) : <p className="mt-1 text-xs text-muted-foreground">일치하는 활성 거래처가 없습니다.</p>
                          )}
                        </div>
                        <button type="button" className={control + ' disabled:opacity-50'} disabled={!selected[deposit.id]} onClick={() => assign(deposit)}>매칭 저장</button>
                      </div>
                      {lookupOrdersAction && (
                        <DepositOrderCheck depositId={deposit.id} lookup={lookupOrdersAction} customers={customers}
                          onReactivate={reactivateCustomerAction}
                          onConfirm={match ? undefined : (customer, orderNo) => assign(deposit, customer, orderNo)} />
                      )}
                    </td>
                  </tr>
                )
              })}</tbody>
            </table>
          </div>
          {filteredDeposits.length > 25 && <nav aria-label="입금 목록 페이지" className="flex items-center gap-2 text-sm"><button className={control} disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>이전</button><span>{currentPage + 1} / {Math.ceil(filteredDeposits.length / 25)}</span><button className={control} disabled={(currentPage + 1) * 25 >= filteredDeposits.length} onClick={() => setPage(currentPage + 1)}>다음</button></nav>}
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <label className="grid gap-1 text-sm">조회 월<input type="month" className={control} value={month} onChange={(e) => setMonth(e.target.value)} /></label>
            <label className="grid gap-1 text-sm">전표일자
              <input type="date" className={control} value={voucherDate} min={month + '-01'}
                max={month + '-' + lastVoucherDay}
                onChange={(event) => setVoucherDateByMonth((dates) => ({ ...dates, [month]: event.target.value }))} />
            </label>
            <button className={action} disabled={!voucherDate.startsWith(month + '-') || !summary.some((row) => row.received > 0)}
              onClick={exportDraft}>매출전표 엑셀 내려받기</button>
          </div>
          <p className="text-sm text-muted-foreground">엑셀은 조회 월에 거래처별로 매칭된 입금 합계를 기준으로 합니다. 공급가액은 입금액 ÷ 11 × 10을 원 단위로 반올림하고, 부가세는 입금액에서 공급가액을 뺀 금액입니다.</p>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full whitespace-nowrap text-left text-sm [&_td]:p-3 [&_th]:p-3">
              <thead className="bg-muted/50"><tr><th scope="col">사업자명</th><th scope="col">사업자등록번호</th><th>입금 건수</th><th>입금 합계</th><th>공급가액</th><th>부가세</th></tr></thead>
              <tbody>{summary.map((row) => <tr className="border-t" key={row.id}>
                <td>{row.name}</td><td>{row.businessNo}</td><td>{row.count}건</td>
                <td>{money.format(row.received)}</td>
                <td>{money.format(row.supply)}</td><td>{money.format(row.vat)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}
