import { and, eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { purchase1688History } from '@/lib/db/schema'
import type { Purchase1688HistoryEntry } from './purchase-1688-history'

export type Purchase1688ArchiveEntry = Purchase1688HistoryEntry & { sku: string }

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

export async function savePurchase1688History(
  tx: DbTransaction,
  userId: string,
  entries: readonly Purchase1688ArchiveEntry[],
) {
  const table = purchase1688History
  const ordered = [...entries].sort((a, b) => a.sku.localeCompare(b.sku) || a.orderNumber.localeCompare(b.orderNumber))
  for (let offset = 0; offset < ordered.length; offset += 500) {
    await tx.insert(table).values(ordered.slice(offset, offset + 500).map((entry) => ({
      userId, sku: entry.sku, orderNumber: entry.orderNumber, purchaseDate: entry.date,
      optionName: entry.optionName?.trim() || null, quantity: entry.quantity,
      unitPriceCny: entry.unitPriceCny === null ? null : entry.unitPriceCny.toFixed(2),
    }))).onConflictDoUpdate({
      target: [table.userId, table.sku, table.orderNumber],
      set: {
        purchaseDate: sql`coalesce(excluded.purchase_date, ${table.purchaseDate})`,
        optionName: sql`coalesce(excluded.option_name, ${table.optionName})`,
        quantity: sql`coalesce(excluded.quantity, ${table.quantity})`,
        unitPriceCny: sql`coalesce(excluded.unit_price_cny, ${table.unitPriceCny})`,
        updatedAt: sql`now()`,
      },
      setWhere: sql`(${table.purchaseDate}, ${table.optionName}, ${table.quantity}, ${table.unitPriceCny})
        IS DISTINCT FROM (coalesce(excluded.purchase_date, ${table.purchaseDate}),
          coalesce(excluded.option_name, ${table.optionName}), coalesce(excluded.quantity, ${table.quantity}),
          coalesce(excluded.unit_price_cny, ${table.unitPriceCny}))`,
    })
  }
  return entries.length
}

export async function listPurchase1688Archive(userId: string, skus?: readonly string[], query: Pick<typeof db, 'select'> = db) {
  if (skus?.length === 0) return []
  const rows = await query.select({
    sku: purchase1688History.sku, orderNumber: purchase1688History.orderNumber,
    date: purchase1688History.purchaseDate, optionName: purchase1688History.optionName,
    quantity: purchase1688History.quantity, unitPriceCny: purchase1688History.unitPriceCny,
  }).from(purchase1688History).where(and(
    eq(purchase1688History.userId, userId),
    skus ? inArray(purchase1688History.sku, [...new Set(skus)]) : undefined,
  ))
  return rows.map((row) => ({ ...row, unitPriceCny: row.unitPriceCny === null ? null : Number(row.unitPriceCny) }))
}

export function mergePurchase1688Archive(
  active: Map<string, Purchase1688HistoryEntry[]>,
  archived: readonly Purchase1688ArchiveEntry[],
) {
  const grouped = new Map([...active].map(([sku, rows]) => [sku, new Map(rows.map((row) => [row.orderNumber, row]))]))
  for (const { sku, ...row } of archived) {
    const orders = grouped.get(sku) ?? new Map<string, Purchase1688HistoryEntry>()
    const current = orders.get(row.orderNumber)
    orders.set(row.orderNumber, {
      orderNumber: row.orderNumber,
      date: row.date ?? current?.date ?? null,
      optionName: row.optionName ?? current?.optionName ?? null,
      quantity: row.quantity ?? current?.quantity ?? null,
      unitPriceCny: row.unitPriceCny ?? current?.unitPriceCny ?? null,
    })
    grouped.set(sku, orders)
  }
  return new Map([...grouped].map(([sku, orders]) => [sku, [...orders.values()].sort((a, b) =>
    (b.date ?? '').localeCompare(a.date ?? '') || b.orderNumber.localeCompare(a.orderNumber),
  )]))
}
