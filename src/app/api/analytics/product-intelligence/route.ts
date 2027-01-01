/**
 * GET /api/analytics/product-intelligence
 *
 * Web dashboard API for `/analytics` (Product & Inventory Intelligence).
 * Supports period/entity switching, tab filters, and single-SKU detail drawer (`sku=...`).
 * Strictly zero customer PII.
 */

import { NextRequest, NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/auth/current-user'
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
} from '@/lib/analytics/product-intelligence-types'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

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

function parseLimit(value: string | null, fallback: number, max: number): number {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(max, Math.floor(n))
}

export async function GET(req: NextRequest) {
  const user = await getCurrentUser()
  if (!user) {
    return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401, headers: NO_STORE })
  }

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
          { error: error instanceof Error ? error.message : '매출·상품 분석 조회 권한이 없습니다.' },
          { status: 403, headers: NO_STORE },
        )
      }
    }
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const sp = req.nextUrl.searchParams
  const section = (sp.get('section') ?? 'all').trim().toLowerCase()
  const period = sp.get('period')?.trim() || 'latest_month'
  const sku = sp.get('sku')?.trim() || ''

  try {
    if (section === 'sku_detail' || sku) {
      if (!sku) {
        return NextResponse.json({ error: 'sku 파라미터가 필요합니다.' }, { status: 400, headers: NO_STORE })
      }
      const detail = await getSkuIntelligenceDetail({
        workspaceUserId,
        sku,
        period,
      })
      return NextResponse.json({ ok: true, detail }, { status: 200, headers: NO_STORE })
    }

    const isDeadStockSection = section === 'dead_stock'
    const data = await getProductIntelligenceData({
      workspaceUserId,
      section: isDeadStockSection ? 'dead_stock' : undefined,
      period,
      entity: sp.get('entity')?.trim() || 'all',
      bestSort: parseBestSort(sp.get('bestSort')),
      newWindowDays: parseNewWindowDays(sp.get('newWindowDays')),
      skuPrefixMode: sp.get('skuPrefixMode') === 'prefix_112' ? 'prefix_112' : 'window',
      deadStockDays: parseDeadStockDays(sp.get('deadStockDays')),
      excludeRecentArrivals: sp.get('excludeRecentArrivals') !== '0' && sp.get('excludeRecentArrivals') !== 'false',
      warehouseScope: parseDeadStockWarehouseScope(sp.get('warehouseScope'), 'general_only'),
      includeReserveExcluded:
        sp.get('includeReserveExcluded') === '1' || sp.get('includeReserveExcluded') === 'true',
      deadStockFilter: parseDeadStockFilter(sp.get('deadStockFilter')),
      bestLimit: parseLimit(sp.get('bestLimit') ?? sp.get('limit'), 150, 500),
      newLimit: parseLimit(sp.get('newLimit') ?? sp.get('limit'), 200, 500),
      deadStockLimit: parseLimit(
        sp.get('deadStockLimit') ?? sp.get('limit'),
        isDeadStockSection ? 5000 : 400,
        5000,
      ),
    })

    return NextResponse.json(data, { status: 200, headers: NO_STORE })
  } catch (error) {
    console.error(
      '[Analytics/ProductIntelligence] GET error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '상품·재고 판매분석 데이터를 불러오는 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
