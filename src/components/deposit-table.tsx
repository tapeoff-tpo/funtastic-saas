'use client'

import { useState } from 'react'

export type Deposit = {
  id: string
  receivedAt: string
  payer: string
  amount: number
}

const dateTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short',
})
const won = new Intl.NumberFormat('ko-KR', { style: 'currency', currency: 'KRW' })

export function DepositTable({ deposits, preview = false }: { deposits: Deposit[]; preview?: boolean }) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const rows = deposits.filter(({ payer, id }) =>
    payer.toLowerCase().includes(query) || id.toLowerCase().includes(query),
  )

  return (
    <section className="space-y-4">
      <header>
        <h1 className="text-2xl font-semibold">입금</h1>
        <p className="mt-1 text-sm text-muted-foreground">기업은행 계좌 입금 내역</p>
      </header>
      {preview && <p className="rounded-md border bg-muted/30 px-4 py-2 text-sm">로컬 미리보기 · 예시 거래</p>}
      {!preview && <p className="rounded-md border bg-muted/30 px-4 py-2 text-sm">기업은행 입금 내역 연동 준비 중</p>}
      <div className="space-y-3 rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <label className="grid gap-1 text-sm font-medium">
            입금 내역 검색
            <input type="search" value={search} onChange={(event) => setSearch(event.target.value)}
              placeholder="입금자 또는 거래번호" className="h-9 rounded-md border bg-background px-3 font-normal" />
          </label>
          <p className="text-sm text-muted-foreground">
            {rows.length}건 · 입금 합계 <strong className="text-foreground">{won.format(rows.reduce((sum, row) => sum + row.amount, 0))}</strong>
          </p>
        </div>
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="bg-muted/50 text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-2">입금일시 (한국시간)</th>
                <th scope="col" className="px-4 py-2">입금자</th>
                <th scope="col" className="px-4 py-2 text-right">입금액</th>
                <th scope="col" className="px-4 py-2">거래번호</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-t">
                  <td className="px-4 py-3">{dateTime.format(new Date(row.receivedAt))}</td>
                  <td className="px-4 py-3 font-medium">{row.payer}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{won.format(row.amount)}</td>
                  <td className="px-4 py-3 text-muted-foreground">{row.id}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr><td colSpan={4} className="border-t px-4 py-8 text-center text-muted-foreground">
                  {query ? '검색 결과가 없습니다.' : '표시할 입금 내역이 없습니다.'}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}
