import { describe, expect, it } from 'vitest'
import { calculatePurchaseFundDeposit } from './purchase-fund-rate'

describe('purchase fund remittance', () => {
  it('deducts the agency fee and personal withdrawal from the received CNY', () => {
    expect(calculatePurchaseFundDeposit(50_000, 3, 2_000)).toMatchObject({
      feeCny: 1_500, personalCny: 2_000, creditedCny: 46_500,
    })
  })

  it('uses the actual post-fee amount and subtracts only the personal withdrawal from it', () => {
    expect(calculatePurchaseFundDeposit(50_000, 0, 2_000, 48_720.35)).toMatchObject({
      netCny: 48_720.35, feeCny: 1_279.65, creditedCny: 46_720.35,
    })
  })
})
