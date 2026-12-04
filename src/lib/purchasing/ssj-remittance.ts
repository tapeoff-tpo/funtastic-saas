import { calculateAppliedPurchaseExchangeRateKrw } from './purchase-costs'

export function calculateSsjRemittance(amountKrw: number, referenceRate: number, feePercent: number) {
  const rateKrwPerYuan = calculateAppliedPurchaseExchangeRateKrw(referenceRate)
  if (rateKrwPerYuan === null || !Number.isSafeInteger(amountKrw) || amountKrw < 1 || amountKrw > 1_000_000_000
    || !Number.isFinite(feePercent) || feePercent < 0 || feePercent > 100) return null

  const grossCents = Math.round(amountKrw / rateKrwPerYuan * 100)
  const feeCents = Math.round(grossCents * feePercent / 100)
  return { amountKrw, rateKrwPerYuan, feePercent, grossCents, feeCents, netCents: grossCents - feeCents }
}

export type SsjRemittance = NonNullable<ReturnType<typeof calculateSsjRemittance>>
