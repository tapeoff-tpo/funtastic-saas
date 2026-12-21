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

export type SsjUsdRates = { krwPerUsd: number; cnyPerUsd: number; chinaFeeCny: number }

export function calculateSsjUsdRemittance(amountKrw: number, rates: SsjUsdRates, feePercent: number) {
  const { krwPerUsd, cnyPerUsd, chinaFeeCny } = rates
  if (!Number.isSafeInteger(amountKrw) || amountKrw < 1 || amountKrw > 1_000_000_000
    || !Number.isFinite(krwPerUsd) || krwPerUsd <= 0 || !Number.isFinite(cnyPerUsd) || cnyPerUsd <= 0
    || !Number.isFinite(chinaFeeCny) || chinaFeeCny < 0) return null
  const usdCents = Math.round(amountKrw / krwPerUsd * 100)
  const convertedCents = Math.round(usdCents * cnyPerUsd)
  const chinaFeeCents = Math.round(chinaFeeCny * 100)
  const grossCents = convertedCents - chinaFeeCents
  const conversion = calculateSsjDirectDeposit(grossCents / 100, feePercent)
  if (!conversion || !Number.isSafeInteger(usdCents) || usdCents <= 0 || !Number.isSafeInteger(convertedCents)) return null
  return { amountKrw, ...rates, usdCents, convertedCents, chinaFeeCents, feePercent, grossCents, feeCents: conversion.feeCents, netCents: conversion.netCents }
}

export type SsjRemittanceInput = { feePercent: number } & ({ referenceRate: number } | { currency: 'CNY' } | { usdRates: SsjUsdRates })

export function calculateSsjEventConversion(amount: number, input: SsjRemittanceInput) {
  if ('currency' in input) return calculateSsjDirectDeposit(amount, input.feePercent)
  if ('usdRates' in input) return calculateSsjUsdRemittance(amount, input.usdRates, input.feePercent)
  return calculateSsjRemittance(amount, input.referenceRate, input.feePercent)
}

export type SsjDepositConversion = NonNullable<ReturnType<typeof calculateSsjEventConversion>>

export function splitSsjDirectDeposit(netCents: number, outstandingAdvanceCents: number) {
  const repaidCents = Math.min(netCents, Math.max(0, outstandingAdvanceCents))
  return { repaidCents, accountCents: netCents - repaidCents }
}
