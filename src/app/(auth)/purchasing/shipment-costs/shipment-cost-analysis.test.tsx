import { render, screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { ShipmentCostAnalysis } from './shipment-cost-analysis'

it('compares the confirmed unit cost and explains the change from the preceding receipt', () => {
  render(<ShipmentCostAnalysis
    confirmed={{
      purchasePricesCny: { A: 11.4 },
      bl: 'NEW', date: '2026-12-04', confirmedAt: '2026-12-04T12:00:00Z',
      inputs: { charges: 3000, vat: 0, exchangeRate: 205, prices: {} },
      result: { cbm: 2, distributable: 3000, rows: [
        { sku: 'A', name: '상품 A', quantity: 10, cbm: 2, goods: 22_000, allocated: 3000, unitCost: 2500 },
      ] },
    }}
    history={[{ sku: 'A', bl: 'OLD', date: '2026-11-20', quantity: 20, goods: 40_000, allocated: 8000, cbm: 3, unitCost: 2400, exchangeRate: 200 }]}
    masterPrices={new Map([['A', { unitPriceCny: 10 }]])}
    sellingPrices={new Map([['A', { b2b: 2200, b2c: 3000 }]])}
    works={new Map([['A', 2000]])}
  />)

  expect(screen.getByText('B2B 2,200원 · 원가보다 300원 낮음')).toBeInTheDocument()
  const row = within(screen.getByRole('row', { name: /상품 A/ }))
  expect(row.getByText('웍스 대비 +1.4 위안')).toBeInTheDocument()
  expect(row.getByText('+500원 (+25%)')).toBeInTheDocument()
  expect(row.getByText('개당 매입액 +200원 · 개당 부대비용 -100원')).toBeInTheDocument()
  expect(row.getByText('적용 환율 200원 → 205원/위안')).toBeInTheDocument()
})
