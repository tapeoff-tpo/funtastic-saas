import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { SsjFundPanel } from './ssj-fund-panel'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))

vi.mock('./ssj-fund-actions', () => ({
  saveSsjFundEvent: vi.fn(),
  deleteSsjFundEvent: vi.fn(),
  recheckSsjFundDebits: vi.fn().mockResolvedValue({ checked: true }),
}))

it('allows retrying missing debits from the account balance card', async () => {
  render(<SsjFundPanel
    data={{
      openingAt: '2026-11-30T07:00:00.000Z', asOf: '2026-12-04', balanceCents: -10000,
      debtCents: 20000, unknownDebits: 1, pending: [], monthlyFunding: [], events: [],
    }}
    rate={{ rate: 200, source: 'fallback', date: null }}
    canManage={false}
  />)
  expect(screen.getByText('-100.00 元')).toBeVisible()
  expect(screen.getByText('300.00 元')).toBeVisible()
  expect(screen.getAllByText(/잠정 금액/)).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: '재확인' }))
  expect(await screen.findByText('재확인했어요. 아래 건은 차감액 확인이 더 필요해요.')).toBeVisible()
})

it.each([false, true])('previews a won deposit (local preview: %s)', async (preview) => {
  render(<SsjFundPanel
    data={{
      openingAt: '2026-11-30T07:00:00.000Z', asOf: '2026-12-04', balanceCents: 0,
      debtCents: 0, unknownDebits: 0, pending: [], monthlyFunding: [], events: [],
    }}
    rate={{ rate: 200, source: 'fallback', date: null }}
    preview={preview}
    canManage={!preview}
  />)
  screen.getByText('거래 내용 입력').closest('details')?.setAttribute('open', '')
  fireEvent.change(screen.getByLabelText('거래 유형'), { target: { value: 'remittance' } })
  fireEvent.change(screen.getByLabelText('원화 송금 원금 (원)'), { target: { value: '26904000' } })
  expect(screen.getByRole('button', { name: '거래 등록' })).toBeDisabled()
  fireEvent.change(screen.getByLabelText('송금 원금 (USD)'), { target: { value: '20000' } })
  fireEvent.change(screen.getByLabelText('중국 환전 입금액 (元)'), { target: { value: '133514' } })
  fireEvent.change(screen.getByLabelText('중국 측 수수료 (元)'), { target: { value: '200' } })
  fireEvent.change(screen.getByLabelText('업체 수수료율 (%)'), { target: { value: '3' } })
  expect(screen.getByText('수수료 차감 전').nextElementSibling).toHaveTextContent('133,514.00 元')
  expect(screen.getByText('수수료', { exact: true }).nextElementSibling).toHaveTextContent('4,005.42 元')
  expect(screen.getByText('한국 송금환율 (원/USD)').nextElementSibling).toHaveTextContent('1,345.20')
  expect(screen.getByText('중국 적용 환율 (元/USD)').nextElementSibling).toHaveTextContent('6.6857')
  expect(screen.getByText('계정 입금액').nextElementSibling).toHaveTextContent('129,508.58 元')
  const register = screen.getByRole('button', { name: '거래 등록' })
  expect(register).toBeEnabled()
  if (preview) {
    fireEvent.change(screen.getByLabelText('메모 (선택)'), { target: { value: '테스트 송금' } })
    fireEvent.click(register)
    const row = await screen.findByRole('row', { name: /우리 회사 입금.*129,508.58.*테스트 송금/ })
    expect(row).toHaveTextContent('26,904,000')
    expect(row).toHaveTextContent('4,005.42')
    expect(within(row).getByRole('cell', { name: '1,345.20' })).toBeVisible()
    expect(within(row).getByRole('cell', { name: '6.6857' })).toBeVisible()
    fireEvent.click(within(row).getByRole('button', { name: '우리 회사 입금' }))
    const details = await screen.findByRole('dialog', { name: '우리 회사 입금 상세' })
    expect(within(details).getByText('1,345.20')).toBeVisible()
    expect(within(details).getByText('6.6857')).toBeVisible()
    expect(within(details).getByText('계정 입금액').nextElementSibling).toHaveTextContent('129,508.58 元')
  }
})

it('keeps the regular transaction sections visible before the opening balance is set', () => {
  render(<SsjFundPanel
    data={{
      openingAt: null, asOf: '2026-11-30', balanceCents: null, debtCents: null, unknownDebits: 0,
      pending: [], monthlyFunding: [], events: [],
    }}
    rate={{ rate: 200, source: 'fallback', date: null }}
    canManage
  />)

  const entry = screen.getByText('거래 내용 입력').closest('details')
  expect(entry).not.toHaveAttribute('open')
  entry?.setAttribute('open', '')
  expect(screen.getByRole('heading', { name: '거래내역' })).toBeVisible()
  expect(screen.getByRole('button', { name: /발주 미결제 잔액/ })).toHaveTextContent(/대량결제대기\s*0.00 元/)
  expect(screen.getByRole('button', { name: '거래 등록' })).toBeDisabled()
  const settings = screen.getByText('마감 잔액 설정').closest('details')
  expect(settings).not.toHaveAttribute('open')
})

it.each([
  [2_000_000, '20,000.00 元', '23,000.00 元'],
  [null, '원가 확인 필요', '확인 필요'],
])('shows the bulk subtotal and opens details for unpaid amount %s', async (amountCents, bulkAmount, total) => {
  render(<SsjFundPanel
    data={{
      openingAt: '2026-11-30T07:00:00.000Z', asOf: '2026-12-04', balanceCents: 0,
      debtCents: 0, unknownDebits: 0, monthlyFunding: [], events: [],
      pending: [
        { key: 'regular', name: '일반 상품', code: 'A', bulk: false, due: null, amountCents: 300_000 },
        { key: 'bulk', name: '대량 상품', code: 'B', bulk: true, due: '2026-12-10', amountCents },
        { key: 'regular-zero', name: '별도 일반 상품', code: 'C', bulk: false, due: null, amountCents: 0 },
      ],
    }}
    rate={{ rate: 200, source: 'fallback', date: null }}
    canManage
  />)
  expect(screen.queryByText('대량 상품')).not.toBeInTheDocument()
  const card = screen.getByRole('button', { name: /발주 미결제 잔액/ })
  expect(card).toHaveTextContent(total)
  expect(card).toHaveTextContent(`대량결제대기${bulkAmount}`)
  fireEvent.click(card)
  const dialog = await screen.findByRole('dialog', { name: '발주 미결제 잔액 상세' })
  expect(within(dialog).getByText('일반 발주 미결제').nextElementSibling).toHaveTextContent('3,000.00 元')
  expect(within(dialog).getByText('대량결제대기 합계').nextElementSibling).toHaveTextContent(bulkAmount)
  fireEvent.click(within(dialog).getByRole('button', { name: /대량결제대기 합계/ }))
  const bulkDialog = await screen.findByRole('dialog', { name: '대량결제대기 목록' })
  expect(within(bulkDialog).getByRole('row', { name: /B 대량 상품.*2026-12-10/ })).toBeVisible()
  expect(within(bulkDialog).queryByText('일반 상품')).not.toBeInTheDocument()
  fireEvent.click(within(bulkDialog).getByRole('button', { name: '닫기' }))
  expect(within(dialog).queryByText('일반 상품')).not.toBeInTheDocument()
  fireEvent.click(within(dialog).getByRole('button', { name: /일반 발주 미결제/ }))
  const regularDialog = await screen.findByRole('dialog', { name: '일반 발주 미결제 목록' })
  expect(within(regularDialog).getByRole('row', { name: /A 일반 상품.*3,000.00/ })).toBeVisible()
  expect(within(regularDialog).queryByText('대량 상품')).not.toBeInTheDocument()
  const amountHeader = within(regularDialog).getByRole('button', { name: '미결제금액' })
  fireEvent.click(amountHeader)
  expect(within(regularDialog).getAllByRole('row')[1]).toHaveTextContent('별도 일반 상품')
  expect(amountHeader.closest('th')).toHaveAttribute('aria-sort', 'ascending')
  fireEvent.click(amountHeader)
  expect(within(regularDialog).getAllByRole('row')[1]).toHaveTextContent('3,000.00')
  expect(amountHeader.closest('th')).toHaveAttribute('aria-sort', 'descending')
  fireEvent.click(within(regularDialog).getByRole('button', { name: '닫기' }))
  expect(await screen.findByRole('dialog', { name: '발주 미결제 잔액 상세' })).toBeVisible()
})

it.each([
  [2_000_000, '70,800.00 元'],
  [3_080_000, '60,000.00 元'],
  [4_000_000, '60,000.00 元'],
])('includes future and unscheduled bulk payments with account balance %s', (balanceCents, expected) => {
  render(<SsjFundPanel
    data={{
      openingAt: '2026-11-30T07:00:00.000Z', asOf: '2026-11-30', balanceCents,
      debtCents: 6_000_000, unknownDebits: 0, monthlyFunding: [], events: [],
      pending: [
        { key: 'regular', name: '일반', code: 'A', bulk: false, due: null, amountCents: 300_000 },
        { key: 'future', name: '미래 예정', code: 'B', bulk: true, due: '2026-12-10', amountCents: 2_000_000 },
        { key: 'undated', name: '날짜 미정', code: 'C', bulk: true, due: null, amountCents: 780_000 },
      ],
    }}
    rate={{ rate: 200, source: 'fallback', date: null }}
    canManage
  />)

  expect(screen.getByText('송금 필요 금액').parentElement).toHaveTextContent(expected)
  expect(screen.queryByLabelText('송금 계산 기준일')).not.toBeInTheDocument()
})
