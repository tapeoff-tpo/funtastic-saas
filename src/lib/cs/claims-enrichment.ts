/**
 * Server-side DB enrichment for /cs and /orders/claims:
 * resolves physical warehouse locations (`F1-...`, `F2-...`) and live available stock
 * across `inventory`, `products`, and `cost_import_batch_items`.
 */

import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  costImportBatchItems,
  costImportBatches,
  inventory,
  products,
} from '@/lib/db/schema'
import { normalizeSkuKey, isOptionalTableMissingError } from '@/lib/shipping/inbound-reprint-queue'

export * from './claims-presentation'

const RACK_LOCATION_RE = /(?:F[0-9]|랙|열|층|센터|벌크|[A-Z]-\d|\([A-Z0-9])/i
const GENERIC_ZONE_NAMES = new Set([
  '1창고',
  '2창고',
  '쿠팡',
  '본사',
  '반품',
  '스마일배송',
  '슈팅배송',
  '개인결제',
])

export interface SkuWarehouseInfo {
  sku: string
  warehouseLocation: string | null
  availableStock: number | null
  defectiveStock: number | null
  primaryZone: string | null
}

function isSpecificRackLocation(loc: string | null | undefined): boolean {
  if (!loc) return false
  const trimmed = loc.trim()
  if (!trimmed || trimmed === '-') return false
  if (GENERIC_ZONE_NAMES.has(trimmed)) return false
  return RACK_LOCATION_RE.test(trimmed) || trimmed.includes('-')
}

function pickBestLocation(candidates: Array<string | null | undefined>): string | null {
  const cleaned = candidates
    .map((c) => (typeof c === 'string' ? c.trim() : ''))
    .filter((c) => c.length > 0 && c !== '-')
  if (cleaned.length === 0) return null
  const specific = cleaned.find((c) => isSpecificRackLocation(c))
  return specific ?? cleaned[0]
}

function readMetaLocation(meta: unknown): string | null {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null
  const rec = meta as Record<string, unknown>
  for (const key of [
    'warehouseLocation',
    'warehouse_location',
    'pickingLocation',
    'picking_location',
    'location',
    'sectorCode',
    '창고위치',
    '피킹위치',
  ]) {
    const val = rec[key]
    if (typeof val === 'string' && val.trim() && val.trim() !== '-') {
      return val.trim()
    }
  }
  return null
}

export async function loadSkuWarehouseEnrichment(
  workspaceUserId: string,
  input: {
    skus: string[]
    productNames?: string[]
  },
): Promise<{
  bySku: Map<string, SkuWarehouseInfo>
  byProductName: Map<string, SkuWarehouseInfo>
}> {
  const bySku = new Map<string, SkuWarehouseInfo>()
  const byProductName = new Map<string, SkuWarehouseInfo>()

  const skuList = Array.from(
    new Set(input.skus.map((s) => normalizeSkuKey(s)).filter(Boolean)),
  )
  const productNameList = Array.from(
    new Set((input.productNames ?? []).map((n) => n.trim()).filter((n) => n.length >= 2)),
  ).slice(0, 200)

  const productLocationBySku = new Map<string, string>()
  const productSkuByName = new Map<string, string>()

  if (skuList.length > 0 || productNameList.length > 0) {
    try {
      const queries: Array<
        Promise<
          Array<{
            internalSku: string
            name: string
            warehouseLocation: string | null
            metadata: unknown
          }>
        >
      > = []

      if (skuList.length > 0) {
        queries.push(
          db
            .select({
              internalSku: products.internalSku,
              name: products.name,
              warehouseLocation: products.warehouseLocation,
              metadata: products.metadata,
            })
            .from(products)
            .where(
              and(
                eq(products.userId, workspaceUserId),
                inArray(sql`UPPER(TRIM(${products.internalSku}))`, skuList),
              ),
            ),
        )
      }

      if (productNameList.length > 0) {
        queries.push(
          db
            .select({
              internalSku: products.internalSku,
              name: products.name,
              warehouseLocation: products.warehouseLocation,
              metadata: products.metadata,
            })
            .from(products)
            .where(
              and(
                eq(products.userId, workspaceUserId),
                inArray(products.name, productNameList),
              ),
            )
            .limit(400),
        )
      }

      const batches = await Promise.all(queries)
      for (const rows of batches) {
        for (const p of rows) {
          const norm = normalizeSkuKey(p.internalSku)
          if (!norm) continue
          const loc = pickBestLocation([p.warehouseLocation, readMetaLocation(p.metadata)])
          if (loc && (!productLocationBySku.has(norm) || isSpecificRackLocation(loc))) {
            productLocationBySku.set(norm, loc)
          }
          const nameKey = p.name.trim()
          if (nameKey && !productSkuByName.has(nameKey)) {
            productSkuByName.set(nameKey, p.internalSku.trim())
          }
        }
      }
    } catch (error) {
      if (!isOptionalTableMissingError(error)) throw error
    }
  }

  const allNormSkus = Array.from(
    new Set([
      ...skuList,
      ...Array.from(productSkuByName.values()).map((s) => normalizeSkuKey(s)),
    ].filter(Boolean)),
  )

  if (allNormSkus.length === 0) {
    return { bySku, byProductName }
  }

  const invBySku = new Map<
    string,
    {
      warehouse1Stock: number
      hasWarehouse1: boolean
      totalStock: number
      defectiveStock: number
      bestSector: string | null
      primaryZone: string | null
    }
  >()

  try {
    const invRows = await db
      .select({
        sku: inventory.sku,
        availableStock: inventory.availableStock,
        defectiveStock: inventory.defectiveStock,
        warehouseZone: inventory.warehouseZone,
        sectorCode: inventory.sectorCode,
      })
      .from(inventory)
      .where(
        and(
          eq(inventory.userId, workspaceUserId),
          inArray(sql`UPPER(TRIM(${inventory.sku}))`, allNormSkus),
        ),
      )

    for (const r of invRows) {
      const norm = normalizeSkuKey(r.sku)
      if (!norm) continue
      const zone = r.warehouseZone?.trim() || null
      const sector = r.sectorCode?.trim() || null
      const avail = Number(r.availableStock ?? 0)
      const def = Number(r.defectiveStock ?? 0)
      const isW1 = zone === '1창고' || zone === null

      const prev = invBySku.get(norm)
      if (!prev) {
        invBySku.set(norm, {
          warehouse1Stock: isW1 ? avail : 0,
          hasWarehouse1: isW1,
          totalStock: avail,
          defectiveStock: def,
          bestSector: pickBestLocation([sector]),
          primaryZone: zone,
        })
      } else {
        prev.totalStock += avail
        prev.defectiveStock += def
        if (isW1) {
          prev.warehouse1Stock += avail
          prev.hasWarehouse1 = true
          if (!prev.primaryZone || prev.primaryZone !== '1창고') prev.primaryZone = zone
        }
        prev.bestSector = pickBestLocation([
          isW1 ? sector : null,
          prev.bestSector,
          sector,
        ])
      }
    }
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }

  const batchLocBySku = new Map<string, string>()
  try {
    const batchRows = await db
      .select({
        sku: costImportBatchItems.sku,
        location: costImportBatchItems.location,
      })
      .from(costImportBatchItems)
      .innerJoin(costImportBatches, eq(costImportBatches.id, costImportBatchItems.batchId))
      .where(
        and(
          eq(costImportBatchItems.userId, workspaceUserId),
          inArray(sql`UPPER(TRIM(${costImportBatchItems.sku}))`, allNormSkus),
        ),
      )
      .orderBy(
        sql`${costImportBatches.arrivalDate} DESC NULLS LAST`,
        desc(costImportBatches.createdAt),
        asc(costImportBatchItems.lineNo),
      )

    for (const row of batchRows) {
      const norm = normalizeSkuKey(row.sku)
      const loc = row.location?.trim() || null
      if (norm && loc && loc !== '-' && !batchLocBySku.has(norm)) {
        batchLocBySku.set(norm, loc)
      }
    }
  } catch (error) {
    if (!isOptionalTableMissingError(error)) throw error
  }

  for (const norm of allNormSkus) {
    const inv = invBySku.get(norm)
    const prodLoc = productLocationBySku.get(norm) ?? null
    const batchLoc = batchLocBySku.get(norm) ?? null
    const bestLocation = pickBestLocation([
      inv?.bestSector,
      batchLoc,
      prodLoc,
      inv?.primaryZone,
    ])
    const info: SkuWarehouseInfo = {
      sku: norm,
      warehouseLocation: bestLocation,
      availableStock: inv
        ? inv.hasWarehouse1
          ? inv.warehouse1Stock
          : inv.totalStock
        : null,
      defectiveStock: inv ? inv.defectiveStock : null,
      primaryZone: inv?.primaryZone ?? null,
    }
    bySku.set(norm, info)
  }

  for (const [name, rawSku] of productSkuByName.entries()) {
    const norm = normalizeSkuKey(rawSku)
    const existing = bySku.get(norm)
    if (existing) {
      byProductName.set(name, { ...existing, sku: rawSku })
    } else {
      byProductName.set(name, {
        sku: rawSku,
        warehouseLocation: productLocationBySku.get(norm) ?? null,
        availableStock: null,
        defectiveStock: null,
        primaryZone: null,
      })
    }
  }

  return { bySku, byProductName }
}
