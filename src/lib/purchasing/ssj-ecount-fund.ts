import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { calculatePurchaseCosts } from './purchase-costs'
import { getStoredEcountRawFiles } from './ecount-raw-files'
import { parseEcountPurchasingSnapshot } from './ecount-purchasing-sync'

export async function getSsjEcountPurchasing(userId: string, asOf: string, openingDay: string | null) {
  const files = await getStoredEcountRawFiles(userId)
  if (!files.some((file) => file.kind === 'purchaseRequest')) return null

  const [snapshot, prices] = await Promise.all([
    parseEcountPurchasingSnapshot({
      files,
      asOfDate: asOf,
      domesticInventoryReflectedThrough: asOf,
      purchasePlanConfirmedSince: openingDay ? openingDay.slice(0, 7) + '-01' : asOf,
      allowMissingReports: true,
    }),
    db.execute<{ sku: string; special: string | null; normal: string | null }>(sql`
      SELECT internal_sku AS sku, metadata->'esa009m'->>'특가(元)' AS special,
        metadata->'esa009m'->>'신규원가(元)' AS normal
      FROM products WHERE user_id = ${userId}::uuid
    `),
  ])
  const costBySku = new Map(prices.map((price) => [price.sku, price]))
  function costCents(sku: string, quantity: number) {
    const price = costBySku.get(sku)
    const total = calculatePurchaseCosts({
      requestedQuantity: quantity,
      specialPriceCny: price?.special,
      newCostCny: price?.normal,
    }).totalCostYuan
    return total === null ? null : Math.round(total * 100)
  }

  const pending = new Map(snapshot.activeRequests.map((row) => {
    const key = row.purchaseManagementCode
      ? JSON.stringify([row.purchaseManagementCode, row.sku])
      : JSON.stringify([row.sourceDateNo, row.sourceRowNumber, row.sku])
    return [key, {
      key, name: row.productName, code: row.purchaseManagementCode,
      bulk: false, due: null, amountCents: costCents(row.sku, row.requestedQuantity),
    }]
  }))

  const completed = new Map<string, number | null>()
  if (openingDay) {
    const openingDateKey = openingDay.replaceAll('-', '')
    for (const row of [...snapshot.purchaseCompleted, ...(snapshot.confirmedChinaArrivals ?? [])]) {
      if (!row.purchaseDate || row.purchaseDate <= openingDay || row.purchaseDate > asOf) continue
      const codeDate = row.purchaseManagementCode?.match(/^20\d{6}/)?.[0]
      if (codeDate && codeDate < openingDateKey) continue
      const key = row.purchaseManagementCode
        ? JSON.stringify(['management', row.purchaseManagementCode, row.sku])
        : row.supplierOrderNumber
          ? JSON.stringify(['supplier', row.supplierOrderNumber, row.sku])
          : JSON.stringify(['source', row.source, row.sourceRowNumber])
      if (!completed.has(key)) completed.set(key, costCents(row.sku, row.quantity))
    }
  }
  const amounts = [...completed.values()]
  return {
    pending: [...pending.values()],
    debitCents: amounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0),
    unknownDebits: amounts.filter((amount) => amount === null).length,
  }
}
