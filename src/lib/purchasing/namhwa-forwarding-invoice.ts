export function parseNamhwaForwardingInvoice(text: string) {
  const normalized = text.normalize('NFKC').replace(/\s+/g, ' ')
  if (!/남화\s*해운/.test(normalized)) throw new Error('남화해운 인보이스 PDF를 올려주세요.')

  const invoiceNo = normalized.match(/Inv\.?\s*No\s*:\s*([\w-]+)/i)?.[1]
  const bl = normalized.match(/H\s*B\/L\s*No\s*:\s*([\w-]+)/i)?.[1]
  const date = normalized.match(/Inv\.?\s*Date\s*:\s*(\d{4}-\d{2}-\d{2})/i)?.[1]
  const charges = normalized.match(/Total\s+Amount\s+KRW\s*[:：]?\s*([\d,]+)(?![\d,.])/i)?.[1]
  const cbm = normalized.match(/Measure\s*:\s*([\d,.]+)\s*CBM/i)?.[1]
  const vat = normalized.match(/(?:^|\s)(?:수입\s*)?부가세\s*:\s*([\d,]+)(?![\d,.])/)?.[1]
  const customsRate = normalized.match(/(?:^|\s)환율\s*:\s*([\d,.]+)/)?.[1]
  if (!invoiceNo || !bl || !date || !charges || !cbm || vat === undefined) {
    throw new Error('청구번호, B/L, 발행일, 총 청구액, 청구 CBM 또는 비고의 수입부가세를 읽지 못했습니다. PDF를 확인하거나 직접 입력해주세요.')
  }
  const amount = (value: string) => Number(value.replaceAll(',', ''))
  const values = { charges: amount(charges), vat: amount(vat), billedCbm: amount(cbm), customsRate: customsRate ? amount(customsRate) : null }
  if (!Number.isSafeInteger(values.charges) || values.charges <= 0 || !Number.isSafeInteger(values.vat)
      || values.vat > values.charges || !Number.isFinite(values.billedCbm) || values.billedCbm <= 0) {
    throw new Error('PDF의 청구액, 공제 부가세 또는 청구 CBM을 확인해주세요.')
  }
  return { invoiceNo, bl, date, ...values }
}

export async function readNamhwaForwardingInvoice(bytes: Uint8Array) {
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') throw new Error('올바른 PDF 파일을 올려주세요.')
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false, verbosity: pdfjs.VerbosityLevel.ERRORS })
  try {
    const pdf = await task.promise
    if (pdf.numPages > 10) throw new Error('포워딩 청구서는 10페이지 이하의 PDF를 올려주세요.')
    const pages = []
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number)
      const content = await page.getTextContent()
      const rows: { y: number; items: { x: number; text: string }[] }[] = []
      for (const item of content.items) {
        if (!('str' in item) || !item.str.trim()) continue
        const [, , , , x, y] = item.transform
        const row = rows.find((entry) => Math.abs(entry.y - y) <= 2)
        if (row) row.items.push({ x, text: item.str })
        else rows.push({ y, items: [{ x, text: item.str }] })
      }
      pages.push(rows.sort((a, b) => b.y - a.y).map((row) =>
        row.items.sort((a, b) => a.x - b.x).map((item) => item.text).join(' '),
      ).join('\n'))
      page.cleanup()
    }
    return parseNamhwaForwardingInvoice(pages.join('\n'))
  } finally {
    await task.destroy()
  }
}
