import { describe, expect, it } from 'vitest'
import { parseRemittanceReceipts } from './ssj-remittance-receipts'

const koreanReceipt = '송금금액 USD 18,000.00 1,334.30 24,017,400'
const chinaRow = (amount: string) => `12.31 18000 6.6498 200 ${amount} TAPEOFF CO., LTD`

describe('parseRemittanceReceipts', () => {
  it('keeps the printed amount when the Chinese receipt rounds to whole yuan', () => {
    expect(parseRemittanceReceipts(koreanReceipt, chinaRow('119496'))).toEqual({
      usd: 18000,
      amountKrw: 24017400,
      cnyAfterBankFee: 119496,
      chinaFeeCny: 200,
      amountsAgree: true,
      chinaAmountRounded: true,
    })
  })

  it('keeps the cent-level check when the receipt prints decimal places', () => {
    expect(parseRemittanceReceipts(koreanReceipt, chinaRow('119496.40')))
      .toMatchObject({ cnyAfterBankFee: 119496.4, chinaAmountRounded: false })
    expect(() => parseRemittanceReceipts(koreanReceipt, chinaRow('119496.00'))).toThrow('거래 한 건을 확정하지 못했습니다')
  })

  it('rejects nonmatching rounded amounts and multiple distinct transactions', () => {
    expect(() => parseRemittanceReceipts(koreanReceipt, chinaRow('119497'))).toThrow('거래 한 건을 확정하지 못했습니다')
    expect(() => parseRemittanceReceipts(koreanReceipt, [chinaRow('119496'), chinaRow('119496.40')].join('\n')))
      .toThrow('거래 한 건을 확정하지 못했습니다')
  })

  it('continues to require the same USD amount on the Korean receipt', () => {
    expect(() => parseRemittanceReceipts('20000 1345.20 26904000', chinaRow('119496')))
      .toThrow('한국 송금증의 송금 USD와 환율을 확정하지 못했습니다')
  })
})
