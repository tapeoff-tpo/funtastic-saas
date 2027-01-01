/**
 * GET / POST / PATCH /api/analytics/dead-stock/reserve-exclusions
 *
 * Workspace-shared persistent toggle for marking SKUs as Coupang / dedicated reserve stock
 * so they are excluded from dead/overstock counts, KPIs, Excel exports, and Bot API summaries.
 * Stored non-destructively inside `products.metadata->'deadStockReserve'`.
 */

import { NextRequest, NextResponse } from 'next/server'
import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { authenticateBotOrderBulkIdentity } from '@/lib/bot-ingest/auth'
import { assertMenuAccess } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  DEFAULT_DEAD_STOCK_RESERVE_EXCLUSIONS,
  resolveDeadStockReserveExclusion,
} from '@/lib/analytics/product-intelligence-formulas'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

function extractRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[]
  if (result && typeof result === 'object' && 'rows' in result && Array.isArray((result as { rows: unknown[] }).rows)) {
    return (result as { rows: T[] }).rows
  }
  return []
}

async function resolveAuthorizedWorkspace(req: NextRequest) {
  const identity = await authenticateBotOrderBulkIdentity(req)
  if (!identity.ok) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: identity.error }, { status: identity.status, headers: NO_STORE }),
    }
  }

  if (identity.authType === 'session') {
    try {
      await assertMenuAccess('/inventory/dead-stock')
    } catch {
      try {
        await assertMenuAccess('/analytics')
      } catch {
        try {
          await assertMenuAccess('/analytics/sales-report')
        } catch (error) {
          return {
            ok: false as const,
            response: NextResponse.json(
              { error: error instanceof Error ? error.message : '악성재고 비축 제외 설정 권한이 없습니다.' },
              { status: 403, headers: NO_STORE },
            ),
          }
        }
      }
    }
    const workspaceUserId = await getWorkspaceUserId(identity.sessionUserId)
    return {
      ok: true as const,
      workspaceUserId,
      actorLabel: identity.sessionUserId,
    }
  }

  return {
    ok: true as const,
    workspaceUserId: identity.workspaceUserId,
    actorLabel: 'bot',
  }
}

export async function GET(req: NextRequest) {
  const auth = await resolveAuthorizedWorkspace(req)
  if (!auth.ok) return auth.response

  try {
    const raw = await db.execute<{
      sku: string
      productName: string | null
      excludedRaw: string | null
      reason: string | null
      updatedAt: string | null
    }>(sql`
      SELECT DISTINCT ON (p.internal_sku)
        p.internal_sku AS sku,
        NULLIF(BTRIM(p.name), '') AS "productName",
        p.metadata->'deadStockReserve'->>'excluded' AS "excludedRaw",
        p.metadata->'deadStockReserve'->>'reason' AS reason,
        p.metadata->'deadStockReserve'->>'updatedAt' AS "updatedAt"
      FROM products p
      WHERE p.user_id = ${auth.workspaceUserId}
        AND (
          p.metadata ? 'deadStockReserve'
          OR p.internal_sku IN (${sql.join(
            Object.keys(DEFAULT_DEAD_STOCK_RESERVE_EXCLUSIONS).map((sku) => sql`${sku}`),
            sql`, `,
          )})
        )
      ORDER BY p.internal_sku, (p.status::text <> 'deleted') DESC, p.updated_at DESC
    `)

    const rows = extractRows<{
      sku: string
      productName: string | null
      excludedRaw: string | null
      reason: string | null
      updatedAt: string | null
    }>(raw)

    const seen = new Set<string>()
    const exclusions: Array<{
      sku: string
      productName: string | null
      reason: string
      source: 'default_coupang' | 'manual'
      updatedAt: string | null
    }> = []

    for (const r of rows) {
      seen.add(r.sku)
      const resolved = resolveDeadStockReserveExclusion({
        sku: r.sku,
        dbExcludedRaw: r.excludedRaw,
        dbReason: r.reason,
      })
      if (resolved.isReserveExcluded && resolved.reserveExclusionSource !== 'none') {
        exclusions.push({
          sku: r.sku,
          productName: r.productName,
          reason: resolved.reserveExclusionReason ?? '쿠팡·전용 비축재고',
          source: resolved.reserveExclusionSource,
          updatedAt: r.updatedAt,
        })
      }
    }

    for (const [sku, preset] of Object.entries(DEFAULT_DEAD_STOCK_RESERVE_EXCLUSIONS)) {
      if (seen.has(sku)) continue
      exclusions.push({
        sku,
        productName: null,
        reason: preset.reason,
        source: 'default_coupang',
        updatedAt: null,
      })
    }

    return NextResponse.json({ ok: true, items: exclusions }, { status: 200, headers: NO_STORE })
  } catch (error) {
    console.error(
      '[Analytics/DeadStock/ReserveExclusions] GET error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '쿠팡·비축 제외 목록을 불러오지 못했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}

async function handleToggle(req: NextRequest) {
  const auth = await resolveAuthorizedWorkspace(req)
  if (!auth.ok) return auth.response

  let body: { sku?: unknown; excluded?: unknown; reason?: unknown }
  try {
    body = (await req.json()) as { sku?: unknown; excluded?: unknown; reason?: unknown }
  } catch {
    return NextResponse.json({ error: '요청 본문(JSON)이 올바르지 않습니다.' }, { status: 400, headers: NO_STORE })
  }

  const sku = typeof body.sku === 'string' ? body.sku.trim() : ''
  if (!sku || sku.length > 100) {
    return NextResponse.json({ error: '유효한 SKU가 필요합니다.' }, { status: 400, headers: NO_STORE })
  }
  if (typeof body.excluded !== 'boolean') {
    return NextResponse.json({ error: 'excluded(boolean) 값이 필요합니다.' }, { status: 400, headers: NO_STORE })
  }

  const reason =
    body.excluded
      ? (typeof body.reason === 'string' && body.reason.trim()
          ? body.reason.trim().slice(0, 120)
          : DEFAULT_DEAD_STOCK_RESERVE_EXCLUSIONS[sku]?.reason ?? '쿠팡·전용 비축재고')
      : null
  const updatedAt = new Date().toISOString()

  try {
    const updatedRaw = await db.execute<{ id: string; sku: string }>(sql`
      UPDATE products
      SET
        metadata = jsonb_set(
          COALESCE(metadata, '{}'::jsonb),
          '{deadStockReserve}',
          jsonb_build_object(
            'excluded', ${body.excluded}::boolean,
            'reason', ${reason}::text,
            'updatedAt', ${updatedAt}::text,
            'updatedBy', ${auth.actorLabel}::text
          ),
          true
        ),
        updated_at = NOW()
      WHERE user_id = ${auth.workspaceUserId}
        AND internal_sku = ${sku}
      RETURNING id::text AS id, internal_sku AS sku
    `)
    const updated = extractRows<{ id: string; sku: string }>(updatedRaw)

    if (updated.length === 0) {
      return NextResponse.json(
        { error: `품목 마스터에서 SKU(${sku})를 찾을 수 없습니다.` },
        { status: 404, headers: NO_STORE },
      )
    }

    return NextResponse.json(
      {
        ok: true,
        sku,
        excluded: body.excluded,
        reason,
        updatedAt,
      },
      { status: 200, headers: NO_STORE },
    )
  } catch (error) {
    console.error(
      '[Analytics/DeadStock/ReserveExclusions] POST error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '쿠팡·비축 제외 상태를 저장하지 못했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}

export async function POST(req: NextRequest) {
  return handleToggle(req)
}

export async function PATCH(req: NextRequest) {
  return handleToggle(req)
}
