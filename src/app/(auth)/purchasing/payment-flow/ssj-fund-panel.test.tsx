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
