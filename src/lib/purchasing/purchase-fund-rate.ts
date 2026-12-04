export function calculatePurchaseFundDeposit(receivedCny: number, feePercent: number, personalCny: number) {
  const received = Math.round(receivedCny * 100)
  const fee = Math.round(received * feePercent / 100)
  const personal = Math.round(personalCny * 100)
  return {
    receivedCny: received / 100,
    feePercent,
    feeCny: fee / 100,
    personalCny: personal / 100,
    creditedCny: (received - fee - personal) / 100,
  }
}

export function calculatePurchaseFundBalanceRate(entries: ReadonlyArray<{
  occurredOn: string
  amountKrw: number
  personalCny?: number
  amountCny: number | null
  isManualCredit: boolean
  voidedAt: string | null
}>, date: string) {
  let balance = 0
  let cost = 0
  let rateKnown = true
  const timeline = entries.filter((entry) => !entry.voidedAt && entry.occurredOn <= date)
    .sort((a, b) => a.occurredOn.localeCompare(b.occurredOn)
      || Number(b.isManualCredit) - Number(a.isManualCredit))

  for (const entry of timeline) {
    if (entry.amountCny === null) return null
    const quantity = Math.round(entry.amountCny * 100)
    if (entry.isManualCredit && quantity === 0) continue
    if (entry.isManualCredit) {
      balance += quantity
      cost += entry.amountKrw * quantity / (quantity + Math.round((entry.personalCny ?? 0) * 100))
      rateKnown &&= entry.amountKrw > 0
    } else {
      if (quantity > balance) return null
      cost *= balance > 0 ? (balance - quantity) / balance : 0
      balance -= quantity
      if (balance === 0) rateKnown = true
    }
  }
  return balance > 0 && rateKnown ? { rate: cost * 100 / balance, balanceCny: balance / 100 } : null
}
