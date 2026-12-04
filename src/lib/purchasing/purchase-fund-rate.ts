export function calculatePurchaseFundDeposit(receivedCny: number, feePercent: number, personalCny: number, netCny?: number) {
  const received = Math.round(receivedCny * 100)
  const fee = netCny === undefined ? Math.round(received * feePercent / 100) : received - Math.round(netCny * 100)
  const personal = Math.round(personalCny * 100)
  return {
    receivedCny: received / 100,
    feePercent: netCny === undefined || !received ? feePercent : Math.round(fee / received * 10_000) / 100,
    netCny: (received - fee) / 100,
    feeCny: fee / 100,
    personalCny: personal / 100,
    creditedCny: (received - fee - personal) / 100,
  }
}
