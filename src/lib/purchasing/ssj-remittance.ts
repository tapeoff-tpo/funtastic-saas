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

export function calculateSsjDirectDeposit(amountCny: number, feePercent: number) {
  if (!Number.isFinite(amountCny) || amountCny < 0.01 || amountCny > 1_000_000_000
    || !Number.isFinite(feePercent) || feePercent < 0 || feePercent > 100) return null
  const grossCents = Math.round(amountCny * 100)
  const feeCents = Math.round(grossCents * feePercent / 100)
  return { currency: 'CNY' as const, feePercent, grossCents, feeCents, netCents: grossCents - feeCents }
}

export type SsjDepositConversion = SsjRemittance | NonNullable<ReturnType<typeof calculateSsjDirectDeposit>>

export function splitSsjDirectDeposit(netCents: number, outstandingAdvanceCents: number) {
  const repaidCents = Math.min(netCents, Math.max(0, outstandingAdvanceCents))
  return { repaidCents, accountCents: netCents - repaidCents }
}
