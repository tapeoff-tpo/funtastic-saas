import { describe, expect, it } from 'vitest'
import { calculatePurchaseFundDeposit } from './purchase-fund-rate'

describe('purchase fund remittance', () => {
  it('deducts the agency fee and personal withdrawal from the received CNY', () => {
    expect(calculatePurchaseFundDeposit(50_000, 3, 2_000)).toMatchObject({
      feeCny: 1_500, personalCny: 2_000, creditedCny: 46_500,
    })
  })
})
