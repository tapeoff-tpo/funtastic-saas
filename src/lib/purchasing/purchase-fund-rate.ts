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
