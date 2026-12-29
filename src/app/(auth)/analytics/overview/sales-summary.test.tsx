import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SalesSummary } from './sales-summary'

describe('SalesSummary', () => {
  it('shows all six report metrics and does not invent unfinished values', () => {
    render(<SalesSummary sales={10000} paidShippingFee={2500} />)
    const summary = screen.getByRole('region', { name: '매출 요약' })
    expect(within(summary).getByText('현 매출').nextSibling).toHaveTextContent('12,500원')
    expect(within(summary).getByText('배송비 제외 현 매출').nextSibling).toHaveTextContent('10,000원')
    for (const label of ['출고완료 매출예상', '현 매출 총 이익', '매출 총 이익률', '배송비 제외 현 이익금']) {
      expect(within(summary).getByText(label).nextSibling).toHaveTextContent('-')
    }
  })
})
