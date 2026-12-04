import { describe, expect, it } from 'vitest'
import { calculatePurchaseFundBalanceRate, calculatePurchaseFundDeposit } from './purchase-fund-rate'

describe('purchase fund exchange rate', () => {
  it('deducts the agency fee and personal withdrawal from the received CNY', () => {
    expect(calculatePurchaseFundDeposit(50_000, 3, 2_000)).toMatchObject({
      feeCny: 1_500, personalCny: 2_000, creditedCny: 46_500,
    })
  })

  const entry = (occurredOn: string, amountCny: number, amountKrw: number, isManualCredit = true) => ({
    occurredOn, amountCny, amountKrw, isManualCredit, voidedAt: null,
  })

  it('weights only the remaining CNY and excludes later deposits', () => {
    const entries = [
      entry('2026-11-01', 100, 20_000),
      entry('2026-11-02', 75, 999_999, false),
      entry('2026-11-03', 75, 16_500),
      entry('2026-11-04', 50, 15_000),
    ]
    expect(calculatePurchaseFundBalanceRate(entries, '2026-11-03')).toEqual({ rate: 215, balanceCny: 100 })
  })

  it('excludes the personal share of the remittance from the company cost', () => {
    const entries = [{ ...entry('2026-11-01', 500, 120_000), personalCny: 100 }]
    expect(calculatePurchaseFundBalanceRate(entries, '2026-11-01')).toEqual({ rate: 200, balanceCny: 500 })
  })

  it('withholds a rate while an opening balance lacks its KRW basis', () => {
    expect(calculatePurchaseFundBalanceRate([entry('2026-11-01', 100, 0)], '2026-11-01')).toBeNull()
  })
})
