/** Isolated workbook transformation. Inputs must already have mapping, set expansion and gifts applied. */
import ExcelJS from 'exceljs'
import { formatPickingLocationPrefix, generateCjExcel, type CjOrderRow } from './cj-export'

function normalizeSku(sku?: string): string {
  return (sku ?? '').trim()
}

function normalizeCountAddressKey(address?: string): string {
  const cleaned = (address ?? '').trim().toLowerCase()
  return cleaned && cleaned !== '-' ? cleaned : ''
}

const MIN_CROSS_ORDER_BUNDLE_ADDRESS_LENGTH = 8

const INVALID_ADDRESS_PLACEHOLDERS = new Set([
  '-',
  '--',
  '---',
  '없음',
  '미정',
  '테스트',
  'test',
  '직접수령',
  '방문수령',
  '주소없음',
  '미입력',
  '확인필요',
  'n/a',
  'na',
  'null',
  'none',
])

const INVALID_RECIPIENT_PLACEHOLDERS = new Set([
  '-',
  '--',
  '---',
  '없음',
  '미정',
  '테스트',
  'test',
  '미상',
  '미입력',
  '확인필요',
  'n/a',
  'na',
  'null',
  'none',
  '수취인없음',
])

function normalizeBundleAddressKey(address?: string): string {
  const compact = (address ?? '').trim().replace(/\s+/g, '').toLowerCase()
  return compact && compact !== '-' ? compact : ''
}

function normalizeCrossOrderAddressKey(address?: string): string {
  const compact = (address ?? '').trim().replace(/\s+/g, '').toLowerCase()
  if (!compact) return ''
  const withoutZip = compact.replace(/^\[[0-9-]+\]/, '')
  if (!withoutZip || withoutZip.length < MIN_CROSS_ORDER_BUNDLE_ADDRESS_LENGTH) return ''
  if (INVALID_ADDRESS_PLACEHOLDERS.has(compact) || INVALID_ADDRESS_PLACEHOLDERS.has(withoutZip)) return ''
  if (/^[-_*./\\~!?0]+$/.test(withoutZip)) return ''
  return compact
}

function normalizeCrossOrderRecipientKey(recipientName?: string): string {
  const compact = (recipientName ?? '').trim().replace(/\s+/g, '').toLowerCase()
  if (!compact) return ''
  if (compact.includes('*')) return ''
  if (INVALID_RECIPIENT_PLACEHOLDERS.has(compact)) return ''
  if (/^[-_./\\~!?]+$/.test(compact)) return ''
  return compact
}

function buildCrossOrderAddressRecipientKey(row: CjOrderRow): string {
  const addrKey = normalizeCrossOrderAddressKey(row.recipientAddress)
  if (!addrKey) return ''
  const recipientKey = normalizeCrossOrderRecipientKey(row.recipientName)
  if (!recipientKey) return ''
  return `${addrKey}::${recipientKey}`
}

export function resolveSoldOutBundles(
  rows: readonly CjOrderRow[],
  soldOutBySku: ReadonlyMap<string, string>,
): {
  directSoldOutByIndex: boolean[]
  inSoldOutBundleByIndex: boolean[]
  bundleSizeByIndex: number[]
  bundleSenderByIndex: string[]
  bundleSortKeyByIndex: string[]
} {
  const n = rows.length
  const parent = Array.from({ length: n }, (_, i) => i)
  const find = (x: number): number => {
    let curr = x
    while (parent[curr] !== curr) {
      parent[curr] = parent[parent[curr]]
      curr = parent[curr]
    }
    return curr
  }
  const union = (a: number, b: number) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[rb] = ra
  }

  const firstByKey = new Map<string, number>()
  const linkKey = (key: string, index: number) => {
    if (!key) return
    const existing = firstByKey.get(key)
    if (existing === undefined) firstByKey.set(key, index)
    else union(existing, index)
  }

  const directSoldOutByIndex = rows.map((row) => soldOutBySku.has(normalizeSku(row.internalSku)))

  for (let i = 0; i < n; i += 1) {
    const row = rows[i]
    const orderId = row.orderId.trim()
    if (orderId) linkKey(`order:${orderId}`, i)

    const marketplaceOrderId = row.marketplaceOrderId.trim().toLowerCase()
    if (marketplaceOrderId) {
      const senderScope = row.senderName.trim().toLowerCase()
      linkKey(`mkt:${senderScope}::${marketplaceOrderId}`, i)
    }

    const shipmentGroupId = row.shipmentGroupId?.trim() ?? ''
    if (shipmentGroupId) linkKey(`group:${shipmentGroupId}`, i)

    const crossOrderAddrRcptKey = buildCrossOrderAddressRecipientKey(row)
    if (crossOrderAddrRcptKey) linkKey(`addr-rcpt:${crossOrderAddrRcptKey}`, i)
  }

  const membersByRoot = new Map<number, number[]>()
  for (let i = 0; i < n; i += 1) {
    const root = find(i)
    const list = membersByRoot.get(root) ?? []
    list.push(i)
    membersByRoot.set(root, list)
  }

  const compare = (a: string, b: string) => a.localeCompare(b, 'ko')
  const inSoldOutBundleByIndex = new Array<boolean>(n).fill(false)
  const bundleSizeByIndex = new Array<number>(n).fill(1)
  const bundleSenderByIndex = new Array<string>(n).fill('')
  const bundleSortKeyByIndex = new Array<string>(n).fill('')

  for (const members of membersByRoot.values()) {
    const hasSoldOut = members.some((idx) => directSoldOutByIndex[idx])
    const senders = members.map((idx) => rows[idx].senderName).sort(compare)
    const addresses = members.map((idx) => normalizeBundleAddressKey(rows[idx].recipientAddress)).filter(Boolean).sort(compare)
    const orderKeys = members
      .map((idx) => rows[idx].marketplaceOrderId.trim() || rows[idx].orderId.trim())
      .filter(Boolean)
      .sort(compare)
    const bundleSender = senders[0] ?? ''
    const bundleSortKey = `${bundleSender}\0${orderKeys[0] ?? ''}\0${addresses[0] ?? ''}`

    for (const idx of members) {
      inSoldOutBundleByIndex[idx] = hasSoldOut
      bundleSizeByIndex[idx] = members.length
      bundleSenderByIndex[idx] = bundleSender
      bundleSortKeyByIndex[idx] = bundleSortKey
    }
  }

  return {
    directSoldOutByIndex,
    inSoldOutBundleByIndex,
    bundleSizeByIndex,
    bundleSenderByIndex,
    bundleSortKeyByIndex,
  }
}

export async function generateCjReviewDraft(rows: CjOrderRow[], soldOutBySku: ReadonlyMap<string, string>): Promise<Buffer> {
  if (rows.some((row) => !normalizeSku(row.internalSku))) throw new Error('모든 품목의 매핑 SKU가 필요합니다.')

  const trimmedSoldOutBySku = new Map<string, string>()
  for (const [sku, details] of soldOutBySku) {
    const normalized = normalizeSku(sku)
    if (normalized) trimmedSoldOutBySku.set(normalized, details)
  }

  const countByAddress = new Map<string, number>()
  for (const row of rows) {
    const addrKey = normalizeCountAddressKey(row.recipientAddress)
    if (addrKey) countByAddress.set(addrKey, (countByAddress.get(addrKey) ?? 0) + 1)
  }
  const count = (row: CjOrderRow) => {
    const addrKey = normalizeCountAddressKey(row.recipientAddress)
    return addrKey ? (countByAddress.get(addrKey) ?? 0) : 0
  }

  const bundles = resolveSoldOutBundles(rows, trimmedSoldOutBySku)
  const compare = (a: string, b: string) => a.localeCompare(b, 'ko')
  const displayName = (row: CjOrderRow) => {
    const prefix = formatPickingLocationPrefix(row.pickingLocation)
    return prefix ? `${prefix} ${row.productName}` : row.productName
  }

  const indexed = rows.map((row, index) => ({
    row,
    directSoldOut: bundles.directSoldOutByIndex[index],
    inSoldOutBundle: bundles.inSoldOutBundleByIndex[index],
    bundleSize: bundles.bundleSizeByIndex[index],
    bundleSender: bundles.bundleSenderByIndex[index],
    bundleSortKey: bundles.bundleSortKeyByIndex[index],
  }))

  indexed.sort((a, b) => {
    const groupDiff = Number(a.inSoldOutBundle) - Number(b.inSoldOutBundle)
    if (groupDiff !== 0) return groupDiff

    if (a.inSoldOutBundle) {
      const multiDiff = Number(a.bundleSize > 1) - Number(b.bundleSize > 1)
      if (multiDiff !== 0) return multiDiff
      if (a.bundleSize > 1) {
        const bundleDiff = compare(a.bundleSender, b.bundleSender)
          || compare(a.bundleSortKey, b.bundleSortKey)
        if (bundleDiff !== 0) return bundleDiff
        return compare(a.row.marketplaceOrderId, b.row.marketplaceOrderId)
          || Number(a.directSoldOut) - Number(b.directSoldOut)
          || a.row.quantity - b.row.quantity
          || compare(a.row.productName, b.row.productName)
          || compare(displayName(a.row), displayName(b.row))
      }
    }

    return compare(a.row.senderName, b.row.senderName)
      || a.row.quantity - b.row.quantity
      || compare(a.row.productName, b.row.productName)
      || compare(displayName(a.row), displayName(b.row))
      || count(a.row) - count(b.row)
  })

  const sorted = indexed.map((entry) => entry.row)
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(await generateCjExcel(sorted) as unknown as ExcelJS.Buffer)
  const main = wb.getWorksheet('발주서')!
  main.getCell('Z1').value = '동일 주소지 건수'
  const duplicate = wb.addWorksheet('중복 주소지')
  const out = wb.addWorksheet('품절')
  for (const ws of [duplicate, out]) {
    ws.columns = main.columns.map((column) => ({ width: column.width }))
    ws.addRow(main.getRow(1).values)
    ws.getRow(1).font = { bold: true }
  }
  for (let i = 0; i < indexed.length; i++) {
    const entry = indexed[i]
    const row = entry.row
    const excelRow = main.getRow(i + 2)
    // 품절/입고예정일 꼬리표는 실제 품절 품목 행에만 부착하고 동반 정상재고 행은 원형을 유지한다.
    if (entry.directSoldOut) {
      excelRow.getCell(12).value = `${row.productName} [품절: ${trimmedSoldOutBySku.get(normalizeSku(row.internalSku)) || '품절'}]`
    }
    excelRow.getCell(26).value = {
      formula: `IF(OR(D${i + 2}="",D${i + 2}="-"),0,COUNTIF($D$2:$D$${sorted.length + 1},SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(D${i + 2},"~","~~"),"*","~*"),"?","~?")))`,
      result: count(row),
    }
    if (count(row) > 1) {
      for (let col = 1; col <= 26; col++) excelRow.getCell(col).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9EAF7' } }
    }
    for (const ws of [count(row) > 1 ? duplicate : null, entry.inSoldOutBundle ? out : null]) {
      if (!ws) continue
      const copy = ws.addRow(excelRow.values)
      copy.getCell(26).value = {
        formula: `IF(OR(D${copy.number}="",D${copy.number}="-"),0,COUNTIF('발주서'!$D$2:$D$${sorted.length + 1},SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(D${copy.number},"~","~~"),"*","~*"),"?","~?")))`,
        result: count(row),
      }
      if (count(row) > 1) {
        for (let col = 1; col <= 26; col++) copy.getCell(col).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9EAF7' } }
      }
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer() as ArrayBuffer)
}
