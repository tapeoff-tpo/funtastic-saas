const numberTokens = (line: string) => line.match(/\d[\d,]*(?:\.\d+)?/g) ?? []
const toNumber = (value: string) => Number(value.replaceAll(',', ''))

export function parseRemittanceReceipts(koreanText: string, chineseText: string) {
  const chinaRows = chineseText.split(/\r?\n/).flatMap((line) => {
    const tokens = numberTokens(line)
    const numbers = tokens.map(toNumber)
    const candidates = []
    for (let i = 0; i + 3 < numbers.length; i++) {
      const [usd, rate, fee, amount] = numbers.slice(i, i + 4)
      if (usd < 1 || rate < 1 || rate >= 20 || fee < 0 || amount <= 0) continue
      const differsByMoreThanOneCent = Math.abs(Math.round(usd * rate * 100) - Math.round((amount + fee) * 100)) > 1
      const chinaAmountRounded = differsByMoreThanOneCent
        && !tokens[i + 3].includes('.')
        && Math.round(usd * rate - fee) === amount
      if (differsByMoreThanOneCent && !chinaAmountRounded) continue
      candidates.push({ usd, cnyAfterBankFee: amount, chinaFeeCny: fee, chinaAmountRounded })
    }
    return candidates
  })
  const uniqueChinaRows = [...new Map(
    // Prefer the exact match if OCR repeats the same values with different precision.
    chinaRows.sort((a, b) => Number(b.chinaAmountRounded) - Number(a.chinaAmountRounded))
      .map((row) => [JSON.stringify([row.usd, row.cnyAfterBankFee, row.chinaFeeCny]), row]),
  ).values()]
  if (uniqueChinaRows.length !== 1) throw new Error('중국 입금 내역에서 환전 거래 한 건을 확정하지 못했습니다. 표를 잘라 다시 올리거나 직접 입력해 주세요.')
  const china = uniqueChinaRows[0]
  const candidates = new Map<number, { amountKrw: number; amountsAgree: boolean }>()
  for (const line of koreanText.split(/\r?\n/)) {
    const numbers = numberTokens(line).map(toNumber)
    for (let i = 0; i + 2 < numbers.length; i++) {
      const [usd, rate, printedKrw] = numbers.slice(i, i + 3)
      if (usd !== china.usd || rate < 100 || rate > 5000) continue
      const amountKrw = Math.round(usd * rate)
      if (Math.abs(printedKrw - amountKrw) > amountKrw * 0.03) continue
      candidates.set(amountKrw, { amountKrw, amountsAgree: printedKrw === amountKrw })
    }
  }
  if (candidates.size !== 1) throw new Error('한국 송금증의 송금 USD와 환율을 확정하지 못했습니다. 두 사진의 USD 금액을 확인하거나 직접 입력해 주세요.')
  return { ...china, ...[...candidates.values()][0] }
}
