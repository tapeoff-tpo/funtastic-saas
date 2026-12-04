import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { SsjFundPanel } from './ssj-fund-panel'

vi.mock('./ssj-fund-actions', () => ({ saveSsjFundEvent: vi.fn(), deleteSsjFundEvent: vi.fn() }))

it('previews the fee and net yuan credited from a won deposit', () => {
  render(<SsjFundPanel
    data={{
      openingAt: '2026-11-30T07:00:00.000Z', asOf: '2026-12-04', balanceCents: 0,
      debtCents: 0, unknownDebits: 0, pending: [], monthlyFunding: [], events: [],
    }}
    rate={{ rate: 200, source: 'fallback', date: null }}
    canManage
  />)
  fireEvent.change(screen.getByLabelText('거래 유형'), { target: { value: 'remittance' } })
  fireEvent.change(screen.getByLabelText('우리 회사 입금액 (원)'), { target: { value: '2100000' } })
  expect(screen.getByRole('button', { name: '거래 등록' })).toBeDisabled()
  fireEvent.change(screen.getByLabelText('수수료율 (%)'), { target: { value: '1.5' } })
  expect(screen.getByText('수수료 차감 전').nextElementSibling).toHaveTextContent('10,000.00 元')
  expect(screen.getByText('수수료', { exact: true }).nextElementSibling).toHaveTextContent('150.00 元')
  expect(screen.getByText('계정 입금액').nextElementSibling).toHaveTextContent('9,850.00 元')
  expect(screen.getByRole('button', { name: '거래 등록' })).toBeEnabled()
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

  expect(screen.getByRole('heading', { name: 'SSJ 선충전·송금 기록' })).toBeVisible()
  expect(screen.getByRole('heading', { name: '거래내역' })).toBeVisible()
  expect(screen.getByRole('button', { name: '거래 등록' })).toBeDisabled()
  const settings = screen.getByText('마감 잔액 설정').closest('details')
  expect(settings).not.toHaveAttribute('open')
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
