/**
 * GET /api/analytics/product-intelligence/export
 *
 * Downloads the Dead/Overstock Clearance Action List as an Excel (.xlsx) workbook.
 * Supports session cookie or bot bearer token. Strictly zero customer PII.
 */

import { NextRequest, NextResponse } from 'next/server'
import { authenticateBotOrderBulkIdentity } from '@/lib/bot-ingest/auth'
import { assertMenuAccess } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getProductIntelligenceData } from '@/lib/analytics/product-intelligence-service'
import { buildDeadStockExcelBuffer } from '@/lib/analytics/product-intelligence-export'
import {
  getCurrentKstDateString,
  parseDeadStockWarehouseScope,
  sortDeadStockRows,
  type DeadStockSortKey,
} from '@/lib/analytics/product-intelligence-formulas'
import type { DeadStockFilter } from '@/lib/analytics/product-intelligence-types'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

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

function parseSortKey(value: string | null): DeadStockSortKey {
  if (value === 'stock' || value === 'unsold_days' || value === 'clearance_days') {
    return value
  }
  return 'capital'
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
            { error: error instanceof Error ? error.message : '악성재고 엑셀 다운로드 권한이 없습니다.' },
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
  const deadStockFilter = parseDeadStockFilter(sp.get('deadStockFilter') ?? sp.get('filter'))
  const deadStockDays: 60 | 90 = Number(sp.get('deadStockDays')) === 60 ? 60 : 90
  const excludeRecentArrivals =
    sp.get('excludeRecentArrivals') !== '0' && sp.get('excludeRecentArrivals') !== 'false'
  const warehouseScope = parseDeadStockWarehouseScope(sp.get('warehouseScope'), 'general_only')
  const includeReserveExcluded =
    sp.get('includeReserveExcluded') === '1' || sp.get('includeReserveExcluded') === 'true'
  const search = (sp.get('search') ?? '').trim().toLowerCase()
  const zone = (sp.get('zone') ?? '').trim()
  const sortKey = parseSortKey(sp.get('sort'))

  try {
    const data = await getProductIntelligenceData({
      workspaceUserId,
      section: 'dead_stock',
      period: sp.get('period')?.trim() || 'latest_month',
      deadStockDays,
      excludeRecentArrivals,
      warehouseScope,
      includeReserveExcluded,
      deadStockFilter,
      bestLimit: 10,
      newLimit: 10,
      deadStockLimit: 5000,
    })

    const filteredRows = data.deadStock.filter((r) => {
      if (zone && zone !== 'all' && !r.warehouseZones.includes(zone)) {
        return false
      }
      if (!search) return true
      return (
        r.sku.toLowerCase().includes(search) ||
        r.productName.toLowerCase().includes(search) ||
        (r.optionName ?? '').toLowerCase().includes(search) ||
        r.warehouseLocation.toLowerCase().includes(search)
      )
    })
    const rows = sortDeadStockRows(filteredRows, sortKey)

    const generatedDate = getCurrentKstDateString()
    const buffer = await buildDeadStockExcelBuffer({
      rows,
      summary: data.deadStockSummary,
      generatedDate,
    })

    const filename = `dead-stock-action-list-${generatedDate}.xlsx`
    const encodedKor = encodeURIComponent(`악성재고_소진처방리스트_${generatedDate}.xlsx`)

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        ...NO_STORE,
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"; filename*=UTF-8''${encodedKor}`,
      },
    })
  } catch (error) {
    console.error(
      '[Analytics/ProductIntelligence/Export] GET error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '악성재고 처방 리스트 엑셀 생성 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
