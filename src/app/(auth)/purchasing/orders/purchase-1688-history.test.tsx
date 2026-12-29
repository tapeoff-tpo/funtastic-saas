import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { Purchase1688History } from './purchase-1688-history'

it('passes the selected order to the 1688 order-number search instead of the keyword search', () => {
  const latest = '9900000000000000001'
  const older = '9900000000000000002'
  render(<Purchase1688History entries={[
    { orderNumber: latest, date: '2026-12-22', optionName: '블랙', quantity: 120, unitPriceCny: 14.41 },
    { orderNumber: older, date: '2026-12-11', optionName: '블랙', quantity: 80, unitPriceCny: 14.55 },
  ]} />)

  fireEvent.click(screen.getByText('구매 이력 2건 보기'))
  for (const number of [latest, older]) {
    const link = screen.getByRole('link', { name: number + ' 1688 주문 검색 (새 탭)' })
    const href = new URL(link.getAttribute('href')!)
    expect(href.origin).toBe('https://air.1688.com')
    expect(href.pathname).toBe('/app/ctf-page/trade-order-list/buyer-order-list.html')
    expect(href.searchParams.get('orderIds')).toBe(number)
    expect(href.searchParams.has('word')).toBe(false)
    expect(link).toHaveAttribute('target', '_blank')
  }
})
