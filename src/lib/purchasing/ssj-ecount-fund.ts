import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { calculatePurchaseCosts } from './purchase-costs'
import { getStoredEcountRawFiles } from './ecount-raw-files'
import { parseEcountPurchasingSnapshot } from './ecount-purchasing-sync'

type Payment = { day: string; amount: number | null }

function addPurchasePayment(
  groups: Map<string, Map<string, Payment>>,
  purchaseKey: string,
  orderNumber: string,
  payment: Payment,
) {
  const orders = groups.get(purchaseKey) ?? new Map<string, Payment>()
  // A row without an order number may be the same purchase in another report.
  if (orderNumber) orders.delete('')
  if (!orders.has(orderNumber) && (orderNumber || orders.size === 0)) {
    orders.set(orderNumber, payment)
  }
  groups.set(purchaseKey, orders)
}

export async function getSsjEcountPurchasing(
  userId: string,
  asOf: string,
  openingDay: string | null,
  paidBulk: ReadonlyMap<string, Payment> = new Map(),
) {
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

  const monthlyStart = '2026-10-01'
  const openingDateKey = openingDay?.replaceAll('-', '')
  const completed = new Map<string, Map<string, Payment>>()
  const monthlyPurchases = new Map<string, Map<string, Payment>>()
  for (const row of [...snapshot.purchaseCompleted, ...(snapshot.confirmedChinaArrivals ?? [])]) {
    const day = row.purchaseDate
    if (!day || day > asOf) continue

    const codeDate = row.purchaseManagementCode?.match(/^20\d{6}/)?.[0]
    const countsTowardBalance = openingDay && day > openingDay
      && (!codeDate || !openingDateKey || codeDate >= openingDateKey)
    if (!countsTowardBalance && day < monthlyStart) continue

    const rawOrderNumber = row.supplierOrderNumber?.trim() ?? ''
    const orderNumber = /^\d{15,22}$/.test(rawOrderNumber) ? rawOrderNumber : ''
    const key = row.purchaseManagementCode
      ? JSON.stringify([row.purchaseManagementCode.trim(), row.sku.trim()])
      : orderNumber
        ? JSON.stringify(['supplier', orderNumber, row.sku])
        : JSON.stringify(['source', row.source, row.sourceRowNumber])
    const payment = { day, amount: costCents(row.sku, row.quantity) }
    if (countsTowardBalance) addPurchasePayment(completed, key, orderNumber, payment)
    if (day >= monthlyStart) addPurchasePayment(monthlyPurchases, key, orderNumber, payment)
  }
  // Confirmed bulk payments use the recorded amount instead of an estimated
  // purchase cost for the same management code and SKU.
  for (const [key, payment] of paidBulk) {
    pending.delete(key)
    if (payment.amount !== null || !completed.has(key)) {
      const recordedPayment = new Map([['', payment]])
      completed.set(key, recordedPayment)
      if (payment.amount !== null || !monthlyPurchases.has(key)) monthlyPurchases.set(key, recordedPayment)
    }
  }
  const amounts = [...completed.values()].flatMap((orders) => [...orders.values()])
  const monthly = new Map<string, { month: string; amountCents: number; count: number; unknown: number }>()
  const monthlyAmounts = [...monthlyPurchases.values()].flatMap((orders) => [...orders.values()])
  for (const { day, amount } of monthlyAmounts) {
    if (day < monthlyStart || day > asOf) continue
    const month = day.slice(0, 7)
    const total = monthly.get(month) ?? { month, amountCents: 0, count: 0, unknown: 0 }
    total.amountCents += amount ?? 0
    total.count++
    if (amount === null) total.unknown++
    monthly.set(month, total)
  }
  return {
    pending: [...pending.values()],
    debitCents: amounts.reduce((sum, { amount }) => sum + (amount ?? 0), 0),
    unknownDebits: amounts.filter(({ amount }) => amount === null).length,
    monthlyPayments: [...monthly.values()].sort((a, b) => b.month.localeCompare(a.month)),
  }
}
