import { expect, it } from 'vitest'
import { parseNamhwaForwardingInvoice } from './namhwa-forwarding-invoice'

const invoice = `남화해운 Inv. No : SISS26100643 Inv. Date : 2026-10-20
H B/L No : HSLI024362100095H Measure : 12.274 CBM
관부가세(대납) 1,219,710 0
Total Amount KRW 2,538,506
Remark 환율 : 200.14 관세 : 28,250 부가세 : 1,136,460 통관수수료 : 55,000`

it('reads import VAT from remarks and keeps the declaration rate separate', () => {
  expect(parseNamhwaForwardingInvoice(invoice)).toEqual({
    invoiceNo: 'SISS26100643', bl: 'HSLI024362100095H', date: '2026-10-20',
    charges: 2538506, vat: 1136460, billedCbm: 12.274, customsRate: 200.14,
  })
})

it('does not assume zero import VAT from the fee table', () => {
  expect(() => parseNamhwaForwardingInvoice(invoice.replace('부가세 : 1,136,460', ''))).toThrow('수입부가세')
})
