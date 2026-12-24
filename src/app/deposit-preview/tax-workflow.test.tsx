import { useState } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { TaxWorkflow } from './tax-workflow'
import { defaultDepositPeriod } from '@/lib/purchasing/deposit-period'

const { writeVoucher } = vi.hoisted(() => ({ writeVoucher: vi.fn() }))
vi.mock('xlsx', async (importOriginal) => ({
  ...await importOriginal<typeof import('xlsx')>(),
  writeFile: writeVoucher,
}))

it('lists newest deposits on refresh and ignores previously saved payer-name rules', async () => {
  const workspaceId = 'refresh-test'
  const customers = [{ id: 'customer-1', name: '가온유통', businessNo: '' }]
  const refreshDepositsAction = vi.fn().mockResolvedValue({
    status: 'ready',
    deposits: [
      { id: 'old', day: '2026-12-15 09:12:00', payer: '가온김대표', amount: 10000 },
      { id: 'new', day: '2026-12-15 11:42:00', payer: '가온김대표', amount: 20000 },
    ],
  })
  const storageKey = 'funtastic-tax-workflow-preview-v1:b2b:' + workspaceId
  localStorage.setItem(storageKey, JSON.stringify({
    deposits: [], rules: { 'IBK:가온김대표': 'customer-1' }, matches: {},
  }))
  try {
    render(<TaxWorkflow customers={customers} workspaceId={workspaceId} refreshDepositsAction={refreshDepositsAction} />)
    expect(refreshDepositsAction).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '입금 내역 새로고침' }))
    await screen.findByText('입금 내역 2건을 불러왔습니다.')
    expect(refreshDepositsAction).toHaveBeenCalledTimes(1)
    expect(refreshDepositsAction).toHaveBeenCalledWith(defaultDepositPeriod())
    const rows = within(screen.getByRole('table')).getAllByRole('row')
    expect(rows[1]).toHaveTextContent('2026-12-15 11:42:00')
    expect(rows[2]).toHaveTextContent('2026-12-15 09:12:00')
    expect(screen.queryAllByText('가온유통 · 자동')).toHaveLength(0)
    expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}').matches).toEqual({})
    fireEvent.click(screen.getByRole('button', { name: '자동 매칭' }))
    expect(await screen.findByText(/거래처를 확정하지 못했습니다/)).toBeVisible()
    expect(refreshDepositsAction).toHaveBeenCalledTimes(1)
    expect(refreshDepositsAction).toHaveBeenCalledWith(defaultDepositPeriod())
    expect(screen.queryAllByText('가온유통 · 자동')).toHaveLength(0)
  } finally {
    localStorage.removeItem(storageKey)
  }
})

it('searches within the deposit row and saves only the chosen active customer', async () => {
  const workspaceId = 'search-test'
  const key = 'funtastic-tax-workflow-preview-v1:b2b:' + workspaceId
  const refreshDepositsAction = vi.fn().mockResolvedValue({
    status: 'ready',
    deposits: [{ id: 'search-row', day: '2026-12-15 11:42:00', payer: '가온김대표', amount: 20000 }],
  })
  try {
    render(<TaxWorkflow workspaceId={workspaceId} refreshDepositsAction={refreshDepositsAction} customers={[
      { id: 'active', name: '가온유통', businessNo: '123-45-67890', b2bPin: '01234' },
      { id: 'dormant', name: '가온상사', businessNo: '123-45-67890', b2bPin: '01234', dormant: true },
    ]} />)
    fireEvent.click(screen.getByRole('button', { name: '입금 내역 새로고침' }))
    const search = await screen.findByRole('searchbox', { name: '거래처 검색 search-row' })
    fireEvent.change(search, { target: { value: '1234567890' } })
    expect(screen.queryByRole('button', { name: /가온상사/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /가온유통/ })).toBeVisible()
    fireEvent.change(search, { target: { value: '01234' } })
    expect(screen.queryByRole('button', { name: /가온상사/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /가온유통.*PIN 01234/ }))
    expect(localStorage.getItem(key)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '매칭 저장' }))
    expect(await screen.findByText('가온유통 · 수동')).toBeVisible()
    expect(JSON.parse(localStorage.getItem(key) ?? '{}').matches['search-row'].customer).toBe('active')
  } finally {
    localStorage.removeItem(key)
  }
})

it('retains the last list on browser reload, merges refreshed transactions, and keeps rows on failure', async () => {
  const workspaceId = 'retention-test'
  const snapshotOwnerId = 'operator'
  const cacheKey = 'funtastic-tax-workflow-preview-v1:b2b:' + workspaceId + ':deposits:' + snapshotOwnerId
  const old = { id: 'old', day: '2026-12-15 09:12:00', payer: '이전 입금', amount: 10000 }
  const latest = { id: 'latest', day: '2026-12-15 11:42:00', payer: '최근 입금', amount: 20000 }
  const refreshDepositsAction = vi.fn()
    .mockResolvedValueOnce({ status: 'ready', deposits: [old] })
    .mockResolvedValueOnce({ status: 'ready', deposits: [latest, latest] })
    .mockResolvedValueOnce({ status: 'unavailable', deposits: [] })
  const view = () => <TaxWorkflow workspaceId={workspaceId} snapshotOwnerId={snapshotOwnerId} customers={[]} refreshDepositsAction={refreshDepositsAction} />
  try {
    const page = render(view())
    fireEvent.click(screen.getByRole('button', { name: '입금 내역 새로고침' }))
    expect(await screen.findByText('이전 입금')).toBeVisible()
    page.unmount()

    render(view())
    expect(screen.getByText('이전 입금')).toBeVisible()
    expect(screen.getByText(/마지막 조회/)).toBeVisible()
    expect(refreshDepositsAction).toHaveBeenCalledTimes(1)
    expect(refreshDepositsAction).toHaveBeenCalledWith(defaultDepositPeriod())
    fireEvent.click(screen.getByRole('button', { name: '입금 내역 새로고침' }))
    expect(await screen.findByText('최근 입금')).toBeVisible()
    expect(screen.getAllByText('최근 입금')).toHaveLength(1)
    expect(screen.getByText('이전 입금')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '입금 내역 새로고침' }))
    expect(await screen.findByText(/이전 조회 결과를 표시합니다/)).toBeVisible()
    expect(screen.getByText('이전 입금')).toBeVisible()
    expect(screen.getByText('최근 입금')).toBeVisible()
  } finally {
    sessionStorage.removeItem(cacheKey)
  }
})

it('requests a selected historical date range and shows that range independently of the previous one', async () => {
  const refresh = vi.fn()
    .mockResolvedValueOnce({ status: 'ready', deposits: [{ id: 'recent', day: '2026-12-15 09:12:00', payer: '최근 입금', amount: 10000 }] })
    .mockResolvedValueOnce({ status: 'ready', deposits: [{ id: 'older', day: '2026-11-24 09:12:00', payer: '과거 입금', amount: 20000 }] })
  const cacheKey = 'funtastic-tax-workflow-preview-v1:b2b:period-test:deposits:preview'
  try {
    render(<TaxWorkflow customers={[]} workspaceId="period-test" refreshDepositsAction={refresh} />)
    fireEvent.click(screen.getByRole('button', { name: '입금 내역 새로고침' }))
    expect(await screen.findByText('최근 입금')).toBeVisible()
    fireEvent.change(screen.getByLabelText('시작일'), { target: { value: '2026-11-20' } })
    fireEvent.change(screen.getByLabelText('종료일'), { target: { value: '2026-11-30' } })
    fireEvent.click(screen.getByRole('button', { name: '입금 내역 새로고침' }))
    expect(await screen.findByText('과거 입금')).toBeVisible()
    expect(screen.queryByText('최근 입금')).not.toBeInTheDocument()
    expect(refresh).toHaveBeenLastCalledWith({ from: '2026-11-20', to: '2026-11-30' })
    expect(screen.getByText(/표시 기간 2026-11-20 ~ 2026-11-30/)).toBeVisible()
  } finally {
    sessionStorage.removeItem(cacheKey)
  }
})

it('searches a historical period and filters fetched deposits locally by payer or amount', async () => {
  const refresh = vi.fn().mockResolvedValue({
    status: 'ready',
    deposits: [
      { id: 'a', day: '2026-11-24 09:12:00', payer: '가온 입금', amount: 10000 },
      { id: 'b', day: '2026-11-24 08:12:00', payer: '새봄 입금', amount: 20000 },
    ],
  })
  const cacheKey = 'funtastic-tax-workflow-preview-v1:b2b:deposit-search-test:deposits:preview'
  try {
    render(<TaxWorkflow customers={[]} workspaceId="deposit-search-test" refreshDepositsAction={refresh} />)
    fireEvent.change(screen.getByLabelText('시작일'), { target: { value: '2026-11-20' } })
    fireEvent.change(screen.getByLabelText('종료일'), { target: { value: '2026-11-30' } })
    const input = screen.getByRole('searchbox', { name: '입금 검색' })
    fireEvent.change(input, { target: { value: '가온' } })
    fireEvent.click(screen.getByRole('button', { name: '검색', exact: true }))
    expect(await screen.findByText('가온 입금')).toBeVisible()
    expect(screen.queryByText('새봄 입금')).not.toBeInTheDocument()
    expect(refresh).toHaveBeenCalledWith({ from: '2026-11-20', to: '2026-11-30' })
    fireEvent.change(input, { target: { value: '20,000원' } })
    fireEvent.click(screen.getByRole('button', { name: '검색', exact: true }))
    expect(screen.getByText('새봄 입금')).toBeVisible()
    expect(screen.queryByText('가온 입금')).not.toBeInTheDocument()
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: '검색', exact: true }))
    expect(screen.getByText('가온 입금')).toBeVisible()
    expect(screen.getByText('새봄 입금')).toBeVisible()
    expect(refresh).toHaveBeenCalledTimes(1)
  } finally {
    sessionStorage.removeItem(cacheKey)
  }
})

it('explains why automatic matching did not change any deposits', async () => {
  const refreshDepositsAction = vi.fn().mockResolvedValue({
    status: 'ready',
    deposits: [{ id: 'unmatched', day: '2026-12-15 11:42:00', payer: '테스트 입금자', amount: 20000 }],
  })
  const workspaceId = 'auto-feedback'
  const cacheKey = 'funtastic-tax-workflow-preview-v1:b2b:' + workspaceId + ':deposits:preview'
  try {
    render(<TaxWorkflow workspaceId={workspaceId} customers={[]} refreshDepositsAction={refreshDepositsAction} />)
    const auto = screen.getByRole('button', { name: '자동 매칭' })
    fireEvent.click(auto)
    expect(screen.getByText('입금 내역을 먼저 불러와 주세요.')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '입금 내역 새로고침' }))
    await screen.findByText('테스트 입금자')
    fireEvent.click(auto)
    expect(screen.getByText(/입금자명이나 PIN이 일치하는 거래처를 확정하지 못했습니다/)).toBeVisible()
  } finally {
    sessionStorage.removeItem(cacheKey)
  }
})

it('matches exact active names or PINs without stored rules and holds conflicting candidates', async () => {
  const workspaceId = 'direct-auto-match'
  const key = 'funtastic-tax-workflow-preview-v1:b2b:' + workspaceId
  const refreshDepositsAction = vi.fn().mockResolvedValue({
    status: 'ready',
    deposits: [
      { id: 'name', payer: '새봄 상사' },
      { id: 'pin', payer: '정산01234' },
      { id: 'conflict', payer: '새봄상사(01234)' },
      { id: 'long', payer: '901234' },
      { id: 'dormant', payer: '12345' },
    ].map((row) => ({ ...row, day: '2026-12-15 11:42:00', amount: 20000 })),
  })
  try {
    render(<TaxWorkflow workspaceId={workspaceId} refreshDepositsAction={refreshDepositsAction} customers={[
      { id: 'A', name: '가온유통', businessNo: '', b2bPin: '01234' },
      { id: 'B', name: '새봄상사', businessNo: '', b2bPin: '56789' },
      { id: 'C', name: '휴면 거래처', businessNo: '', b2bPin: '12345', dormant: true },
    ]} />)
    fireEvent.click(screen.getByRole('button', { name: '입금 내역 새로고침' }))
    await screen.findByText('입금 내역 5건을 불러왔습니다.')
    expect(localStorage.getItem(key)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '자동 매칭' }))
    expect(await screen.findByText(/자동 매칭 2건.*1건은 미매칭/)).toBeVisible()
    const { matches, rules } = JSON.parse(localStorage.getItem(key) ?? '{}')
    expect(Object.keys(matches)).toEqual(['name', 'pin'])
    expect(matches.name.customer).toBe('B')
    expect(matches.pin.customer).toBe('A')
    fireEvent.click(screen.getByRole('button', { name: '매칭 완료 2건' }))
    expect(screen.getByText('정산01234')).toBeVisible()
    expect(screen.queryByText('901234')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '미매칭 3건' }))
    expect(screen.getByText('901234')).toBeVisible()
    expect(screen.queryByText('정산01234')).not.toBeInTheDocument()
    expect(rules).toEqual({})
  } finally {
    localStorage.removeItem(key)
    sessionStorage.removeItem(key + ':deposits:preview')
  }
})

it('shows same-name candidates and uses a unique PIN to distinguish them', async () => {
  const workspaceId = 'same-business-name'
  const key = 'funtastic-tax-workflow-preview-v1:b2b:' + workspaceId
  const refreshDepositsAction = vi.fn().mockResolvedValue({
    status: 'ready',
    deposits: [
      { id: 'same-name', payer: '새봄상사', day: '2026-12-15 10:00:00', amount: 10000 },
      { id: 'with-pin', payer: '새봄상사(01234)', day: '2026-12-15 11:00:00', amount: 20000 },
    ],
  })
  try {
    render(<TaxWorkflow workspaceId={workspaceId} refreshDepositsAction={refreshDepositsAction} customers={[
      { id: 'A', name: '새봄상사', businessNo: '사업자 A', b2bPin: '01234' },
      { id: 'B', name: '새봄상사', businessNo: '사업자 B', b2bPin: '05678' },
    ]} />)
    fireEvent.click(screen.getByRole('button', { name: '입금 내역 새로고침' }))
    await screen.findByText('입금 내역 2건을 불러왔습니다.')
    fireEvent.click(screen.getByRole('button', { name: '자동 매칭' }))
    expect(await screen.findByText('새봄상사 · 자동')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '후보 1건' }))
    expect(screen.queryByText('새봄상사(01234)', { selector: 'td' })).not.toBeInTheDocument()
    const row = screen.getByText('새봄상사', { selector: 'td' }).closest('tr')!
    expect(within(row).getByText(/매칭 후보 2곳/)).toBeVisible()
    fireEvent.click(within(row).getByRole('button', { name: /사업자 B/ }))
    fireEvent.click(within(row).getByRole('button', { name: '매칭 저장' }))
    const { matches } = JSON.parse(localStorage.getItem(key) ?? '{}')
    expect(screen.getByRole('button', { name: '후보 0건' })).toBeVisible()
    expect(matches['same-name']).toMatchObject({ customer: 'B', mode: '수동' })
    expect(matches['with-pin']).toMatchObject({ customer: 'A', mode: '자동' })
  } finally {
    localStorage.removeItem(key)
    sessionStorage.removeItem(key + ':deposits:preview')
  }
})

it('exports the sales voucher format for matched live deposits with rounded VAT amounts', async () => {
  const workspaceId = 'voucher-export'
  const key = 'funtastic-tax-workflow-preview-v1:b2b:' + workspaceId
  const refreshDepositsAction = vi.fn().mockResolvedValue({
    status: 'ready',
    deposits: [{ id: 'voucher', day: '2026-12-15 10:00:00', payer: '예시상사', amount: 10001 }],
  })
  try {
    render(<TaxWorkflow workspaceId={workspaceId} refreshDepositsAction={refreshDepositsAction}
      customers={[{ id: 'A', name: '예시상사', businessNo: '012-34-56789' }]} />)
    fireEvent.click(screen.getByRole('button', { name: '입금 내역 새로고침' }))
    await screen.findByText('입금 내역 1건을 불러왔습니다.')
    fireEvent.click(screen.getByRole('button', { name: '자동 매칭' }))
    fireEvent.click(screen.getByRole('button', { name: '월별 세금계산서' }))
    expect(screen.getByLabelText('전표일자')).toHaveValue('2026-12-30')
    fireEvent.click(screen.getByRole('button', { name: '매출전표 엑셀 내려받기' }))
    await vi.waitFor(() => expect(writeVoucher).toHaveBeenCalledTimes(1))
    const [book, filename] = writeVoucher.mock.calls[0]
    const xlsx = await import('xlsx')
    const reopened = xlsx.read(xlsx.write(book, { type: 'array', bookType: 'xlsx' }))
    expect(filename).toBe('2026-12-매출전표.xlsx')
    expect(reopened.SheetNames).toEqual(['1_매출전표 I'])
    const sheet = reopened.Sheets['1_매출전표 I']
    expect([sheet.A2.v, sheet.C2.v, sheet.D2.v, sheet.E2.v, sheet.H2.v, sheet.J2.v, sheet.K2.v])
      .toEqual(['20261230', '0123456789', '예시상사', 9092, 909, '4019', '001'])
    expect(sheet.M2).toBeUndefined()
  } finally {
    localStorage.removeItem(key)
    sessionStorage.removeItem(key + ':deposits:preview')
  }
})

it('looks up orders only when expanded and saves the explicitly selected candidate and order number', async () => {
  const workspaceId = 'order-check'
  const key = 'funtastic-tax-workflow-preview-v1:' + workspaceId
  const lookupOrdersAction = vi.fn().mockResolvedValue({
    status: 'ready', truncated: false,
    orders: [
      { orderNo: 'FT-001', orderer: '이서진', company: '새봄상사', pin: '56789', businessNo: '',
        orderedAt: '2026-12-12T00:05:00.000Z', amount: 220000, linked: true,
        items: [{ productName: '수납 바구니', quantity: 10 }], moreItems: false },
      { orderNo: 'FT-002', orderer: '김민수', company: '새봄상사', pin: '98765', businessNo: '',
        orderedAt: '2026-12-12T00:10:00.000Z', amount: 220000, linked: false,
        items: [{ productName: '서랍 정리함', quantity: 20 }], moreItems: false },
    ],
  })
  try {
    render(<TaxWorkflow workspaceId={workspaceId} lookupOrdersAction={lookupOrdersAction} customers={[
      { id: 'A', name: '새봄상사', businessNo: '123-45-11111', b2bPin: '56789' },
      { id: 'B', name: '새봄상사', businessNo: '123-45-22222', b2bPin: '98765' },
    ]} />)
    const row = screen.getByText('2026-12-12').closest('tr')!
    expect(lookupOrdersAction).not.toHaveBeenCalled()
    fireEvent.click(within(row).getByText('주문 확인'))
    await within(row).findByText('서랍 정리함 × 20')
    expect(lookupOrdersAction).toHaveBeenCalledExactlyOnceWith('D-102')
    expect(localStorage.getItem(key)).toBeNull()
    fireEvent.click(within(row).getAllByRole('button', { name: '이 거래처로 매칭' })[1])
    expect(within(row).getByText('확인한 주문 FT-002')).toBeVisible()
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}')
    expect(saved.matches).toEqual({ 'D-102': { customer: 'B', mode: '수동', reviewed: false, orderNo: 'FT-002' } })
  } finally {
    localStorage.removeItem(key)
  }
})
it('reactivates a dormant order candidate before allowing a manual deposit match', async () => {
  const workspaceId = 'order-reactivation'
  const key = 'funtastic-tax-workflow-preview-v1:' + workspaceId
  const reactivateCustomer = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  const lookupOrdersAction = vi.fn().mockResolvedValue({
    status: 'ready', truncated: false,
    orders: [{
      orderNo: 'FT-DORMANT', orderer: '김민수', company: '새봄상사', pin: '98765', businessNo: '',
      orderedAt: '2026-12-12T00:10:00.000Z', amount: 220000, linked: true,
      items: [], moreItems: false,
    }],
  })
  function Workflow() {
    const [dormant, setDormant] = useState(true)
    return <TaxWorkflow workspaceId={workspaceId} lookupOrdersAction={lookupOrdersAction} customers={[
      { id: 'B', name: '새봄상사', businessNo: '123-45-22222', b2bPin: '98765', dormant },
    ]} reactivateCustomerAction={async (id) => {
      const success = await reactivateCustomer(id)
      if (success) setDormant(false)
      return success
    }} />
  }

  try {
    render(<Workflow />)
    const row = within(screen.getByText('2026-12-12').closest('tr')!)
    fireEvent.click(row.getByText('주문 확인'))
    const reactivate = await row.findByRole('button', { name: '휴면 해제' })
    expect(row.queryByRole('button', { name: '이 거래처로 매칭' })).not.toBeInTheDocument()
    fireEvent.click(reactivate)
    expect(await row.findByRole('alert')).toHaveTextContent('휴면을 해제하지 못했습니다.')
    fireEvent.click(row.getByRole('button', { name: '휴면 해제' }))
    const match = await row.findByRole('button', { name: '이 거래처로 매칭' })
    expect(reactivateCustomer.mock.calls).toEqual([['B'], ['B']])
    expect(localStorage.getItem(key)).toBeNull()
    fireEvent.click(match)
    expect(row.getByText('확인한 주문 FT-DORMANT')).toBeVisible()
  } finally {
    localStorage.removeItem(key)
  }
})
