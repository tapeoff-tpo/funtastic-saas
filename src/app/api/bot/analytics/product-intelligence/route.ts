/**
 * GET /api/bot/analytics/product-intelligence
 *
 * Marketing & Growth Bot + Admin API for Product & Inventory Intelligence.
 * - Auth: `Authorization: Bearer $BOT_INGEST_API_TOKEN`, `X-Bot-Token`, or admin session cookie (`/analytics`)
 * - Unauthenticated requests ALWAYS return HTTP 401 JSON (never 307 redirect!)
 * - Strictly ZERO customer PII.
 *
 * Query params:
 * - section: `all | summary | best_products | new_products | dead_stock | sku_detail`
 * - period: `latest_month` (default) | `current_month` | `last_3m` | `annual_2026` | `YYYY-MM`
 * - entity: `all | tapeoff | belload`
 * - newWindowDays: `30 | 60 | 90` (default 60)
 * - deadStockDays: `60 | 90` (default 90)
 * - sku: SKU string (required when section=sku_detail)
 * - limit: max rows per section (default 50, max 500)
 */

import { NextRequest, NextResponse } from 'next/server'
import { authenticateBotOrderBulkIdentity } from '@/lib/bot-ingest/auth'
import { assertMenuAccess } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { parseDeadStockWarehouseScope } from '@/lib/analytics/product-intelligence-formulas'
import {
  getProductIntelligenceData,
  getSkuIntelligenceDetail,
} from '@/lib/analytics/product-intelligence-service'
import type {
  BestProductSort,
  DeadStockFilter,
  ProductIntelligenceSection,
} from '@/lib/analytics/product-intelligence-types'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

function parseSection(value: string | null): ProductIntelligenceSection {
  const v = (value ?? 'all').trim().toLowerCase()
  if (
    v === 'summary' ||
    v === 'best_products' ||
    v === 'new_products' ||
    v === 'dead_stock' ||
    v === 'sku_detail'
  ) {
    return v
  }
  return 'all'
}

function parseBestSort(value: string | null): BestProductSort {
  if (value === 'profit' || value === 'quantity') return value
  return 'sales'
}

function parseNewWindowDays(value: string | null): 30 | 60 | 90 {
  const n = Number(value)
  if (n === 30 || n === 90) return n
  return 60
}

function parseDeadStockDays(value: string | null): 60 | 90 {
  return Number(value) === 60 ? 60 : 90
}

function parseDeadStockFilter(value: string | null): DeadStockFilter {
  if (
    value === 'critical_90d' ||
    value === 'warning_60d' ||
    value === 'overstock_180d' ||
    value === 'high_volume'
  ) {
    return value
  }
  return 'all_risk'
}

function parseLimit(value: string | null, fallback = 50, max = 500): number {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(max, Math.floor(n))
}

export async function GET(req: NextRequest) {
  const identity = await authenticateBotOrderBulkIdentity(req)
  if (!identity.ok) {
    return NextResponse.json({ error: identity.error }, { status: identity.status, headers: NO_STORE })
  }

  let workspaceUserId: string
  if (identity.authType === 'session') {
    try {
      await assertMenuAccess('/analytics')
    } catch {
      try {
        await assertMenuAccess('/analytics/sales-report')
      } catch {
        try {
          await assertMenuAccess('/inventory/dead-stock')
        } catch (error) {
          return NextResponse.json(
            { error: error instanceof Error ? error.message : '상품·재고 인텔리전스 조회 권한이 없습니다.' },
            { status: 403, headers: NO_STORE },
          )
        }
      }
    }
    workspaceUserId = await getWorkspaceUserId(identity.sessionUserId)
  } else {
    workspaceUserId = identity.workspaceUserId
  }

  const sp = req.nextUrl.searchParams
  const section = parseSection(sp.get('section'))
  const period = sp.get('period')?.trim() || 'latest_month'
  const entity = sp.get('entity')?.trim() || 'all'
  const maxLimit = section === 'dead_stock' ? 5000 : 500
  const limit = parseLimit(sp.get('limit'), 50, maxLimit)
  const sku = sp.get('sku')?.trim() || ''

  try {
    if (section === 'sku_detail') {
      if (!sku) {
        return NextResponse.json(
          { error: 'section=sku_detail 조회 시 sku 파라미터가 필요합니다.' },
          { status: 400, headers: NO_STORE },
        )
      }
      const detail = await getSkuIntelligenceDetail({
        workspaceUserId,
        sku,
        period,
      })
      return NextResponse.json(
        {
          ok: true,
          section: 'sku_detail',
          period,
          found: Boolean(detail),
          detail,
        },
        { status: 200, headers: NO_STORE },
      )
    }

    const full = await getProductIntelligenceData({
      workspaceUserId,
      section: section === 'dead_stock' ? 'dead_stock' : undefined,
      period,
      entity,
      bestSort: parseBestSort(sp.get('bestSort')),
      newWindowDays: parseNewWindowDays(sp.get('newWindowDays')),
      skuPrefixMode: sp.get('skuPrefixMode') === 'prefix_112' ? 'prefix_112' : 'window',
      deadStockDays: parseDeadStockDays(sp.get('deadStockDays')),
      excludeRecentArrivals:
        sp.get('excludeRecentArrivals') !== '0' && sp.get('excludeRecentArrivals') !== 'false',
      warehouseScope: parseDeadStockWarehouseScope(sp.get('warehouseScope'), 'general_only'),
      includeReserveExcluded:
        sp.get('includeReserveExcluded') === '1' || sp.get('includeReserveExcluded') === 'true',
      deadStockFilter: parseDeadStockFilter(sp.get('deadStockFilter')),
      bestLimit: limit,
      newLimit: limit,
      deadStockLimit: limit,
    })

    if (section === 'summary') {
      return NextResponse.json(
        {
          ok: true,
          section: 'summary',
          generatedAt: full.generatedAt,
          queryDurationMs: full.queryDurationMs,
          period: full.period,
          kpi: full.kpi,
          bestProductsSummary: full.bestProductsSummary,
          newProductsSummary: full.newProductsSummary,
          deadStockSummary: full.deadStockSummary,
          marketingHighlights: full.marketingHighlights,
        },
        { status: 200, headers: NO_STORE },
      )
    }

    if (section === 'best_products') {
      return NextResponse.json(
        {
          ok: true,
          section: 'best_products',
          generatedAt: full.generatedAt,
          queryDurationMs: full.queryDurationMs,
          period: full.period,
          summary: full.bestProductsSummary,
          items: full.bestProducts,
        },
        { status: 200, headers: NO_STORE },
      )
    }

    if (section === 'new_products') {
      return NextResponse.json(
        {
          ok: true,
          section: 'new_products',
          generatedAt: full.generatedAt,
          queryDurationMs: full.queryDurationMs,
          period: full.period,
          summary: full.newProductsSummary,
          items: full.newProducts,
        },
        { status: 200, headers: NO_STORE },
      )
    }

    if (section === 'dead_stock') {
      return NextResponse.json(
        {
          ok: true,
          section: 'dead_stock',
          generatedAt: full.generatedAt,
          queryDurationMs: full.queryDurationMs,
          period: full.period,
          summary: full.deadStockSummary,
          items: full.deadStock,
          reserveExcludedItems: full.reserveExcludedDeadStock ?? [],
        },
        { status: 200, headers: NO_STORE },
      )
    }

    return NextResponse.json({ ...full, section: 'all' }, { status: 200, headers: NO_STORE })
  } catch (error) {
    console.error(
      '[Bot/Analytics/ProductIntelligence] GET error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '상품·재고 인텔리전스 조회 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
