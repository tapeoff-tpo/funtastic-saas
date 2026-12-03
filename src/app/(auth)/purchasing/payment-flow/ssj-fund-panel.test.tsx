import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { SsjFundPanel } from './ssj-fund-panel'

vi.mock('./ssj-fund-actions', () => ({ saveSsjFundEvent: vi.fn() }))

it('keeps the regular transaction sections visible before the opening balance is set', () => {
  render(<SsjFundPanel
    data={{
      openingAt: null, asOf: '2026-11-30', balanceCents: null, debtCents: null, unknownDebits: 0,
      pending: [], rankings: [], events: [],
    }}
    rate={{ rate: 200, source: 'fallback', date: null }}
    canOpen
    rawRankings={null}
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
      debtCents: 6_000_000, unknownDebits: 0, rankings: [], events: [],
      pending: [
        { key: 'regular', name: '일반', code: 'A', bulk: false, due: null, amountCents: 300_000 },
        { key: 'future', name: '미래 예정', code: 'B', bulk: true, due: '2026-12-10', amountCents: 2_000_000 },
        { key: 'undated', name: '날짜 미정', code: 'C', bulk: true, due: null, amountCents: 780_000 },
      ],
    }}
    rate={{ rate: 200, source: 'fallback', date: null }}
    canOpen
    rawRankings={null}
  />)

  expect(screen.getByText('송금 필요 금액').parentElement).toHaveTextContent(expected)
  expect(screen.queryByLabelText('송금 계산 기준일')).not.toBeInTheDocument()
})
