/**
 * GET / POST /api/bot/costs/batches
 *
 * 품목·원가 회차(항차)별 수입원가 검토 배치 조회 및 비파괴 업서트 API.
 * - 인증: `Authorization: Bearer $BOT_INGEST_API_TOKEN`, `X-Bot-Token`, 또는 로그인 세션 (`/costs` 메뉴 권한)
 * - 미인증 요청은 항상 HTTP 401 JSON 반환 (307 로그인 리다이렉트 없음).
 * - POST는 `/tmp/scm_cost_202612_batches.json` 형식을 그대로 수용하며 `dryRun: true` 지원.
 * - 안전장치: 인제스트 시 모든 신규 행은 `confirm_status = 'pending'`으로 저장되며
 *   `products` 마스터 원가를 절대 변경하지 않습니다.
 */

import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { authenticateBotOrderBulkIdentity } from '@/lib/bot-ingest/auth'
import { assertMenuAccess, assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  getSkuCostBatchTimeline,
  listCostImportBatchItems,
  listCostImportBatchesWithSummary,
  parseCostImportBatchesPayload,
  upsertCostImportBatches,
} from '@/lib/costs/cost-import-batches'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

export async function GET(req: NextRequest) {
  const identity = await authenticateBotOrderBulkIdentity(req)
  if (!identity.ok) {
    return NextResponse.json({ error: identity.error }, { status: identity.status, headers: NO_STORE })
  }

  let workspaceUserId: string
  if (identity.authType === 'session') {
    try {
      await assertMenuAccess('/costs')
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '품목·원가 메뉴 조회 권한이 없습니다.' },
        { status: 403, headers: NO_STORE },
      )
    }
    workspaceUserId = await getWorkspaceUserId(identity.sessionUserId)
  } else {
    workspaceUserId = identity.workspaceUserId
  }

  const sp = req.nextUrl.searchParams
  const skuTimelineParam = sp.get('timelineSku')?.trim()
  if (skuTimelineParam) {
    try {
      const timeline = await getSkuCostBatchTimeline(workspaceUserId, skuTimelineParam)
      return NextResponse.json(
        { ok: true, sku: skuTimelineParam, count: timeline.length, timeline },
        { status: 200, headers: NO_STORE },
      )
    } catch (error) {
      console.error(
        '[Bot/CostBatches] GET timeline error:',
        error instanceof Error ? error.message : 'Unknown error',
      )
      return NextResponse.json(
        { error: 'SKU 회차 원가 추이 조회 중 오류가 발생했습니다.' },
        { status: 500, headers: NO_STORE },
      )
    }
  }

  const includeItemsRaw = sp.get('includeItems')?.trim().toLowerCase()
  const includeItems =
    includeItemsRaw === 'true'
    || includeItemsRaw === '1'
    || Boolean(sp.get('batchId') || sp.get('batchCode') || sp.get('sku') || sp.get('anomaly') || sp.get('confirmStatus') || sp.get('q'))
  const rawLimit = sp.get('limit')?.trim()
  const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : undefined
  const limit = parsedLimit && Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 2000) : undefined

  try {
    const [{ batches, summary }, items] = await Promise.all([
      listCostImportBatchesWithSummary(workspaceUserId),
      includeItems
        ? listCostImportBatchItems(workspaceUserId, {
            batchId: sp.get('batchId'),
            batchCode: sp.get('batchCode'),
            sku: sp.get('sku'),
            confirmStatus: sp.get('confirmStatus'),
            anomaly: sp.get('anomaly'),
            q: sp.get('q'),
            limit,
          })
        : Promise.resolve(undefined),
    ])

    return NextResponse.json(
      {
        ok: true,
        summary,
        batches,
        ...(items !== undefined ? { itemCount: items.length, items } : {}),
      },
      { status: 200, headers: NO_STORE },
    )
  } catch (error) {
    console.error(
      '[Bot/CostBatches] GET error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '회차별 수입원가 목록 조회 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}

export async function POST(req: NextRequest) {
  const identity = await authenticateBotOrderBulkIdentity(req)
  if (!identity.ok) {
    return NextResponse.json({ error: identity.error }, { status: identity.status, headers: NO_STORE })
  }

  let rawBody: unknown
  try {
    rawBody = await req.json()
  } catch {
    return NextResponse.json(
      { error: '유효하지 않은 JSON 본문입니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const queryDryRun = req.nextUrl.searchParams.get('dryRun')?.trim().toLowerCase()
  const defaultDryRun = queryDryRun === 'true' || queryDryRun === '1'
  const parsed = parseCostImportBatchesPayload(rawBody, defaultDryRun)
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400, headers: NO_STORE })
  }

  let workspaceUserId: string
  if (identity.authType === 'session') {
    try {
      if (parsed.dryRun) {
        await assertMenuAccess('/costs')
      } else {
        await assertMenuEdit('/costs')
      }
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '품목·원가 메뉴 수정 권한이 없습니다.' },
        { status: 403, headers: NO_STORE },
      )
    }
    workspaceUserId = await getWorkspaceUserId(identity.sessionUserId)
  } else {
    workspaceUserId = identity.workspaceUserId
  }

  try {
    const result = await upsertCostImportBatches({
      workspaceUserId,
      dryRun: parsed.dryRun,
      batches: parsed.batches,
    })

    if (!result.dryRun) {
      revalidatePath('/costs')
      revalidatePath('/costs/batches')
    }

    return NextResponse.json(result, { status: 200, headers: NO_STORE })
  } catch (error) {
    console.error(
      '[Bot/CostBatches] POST error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '회차별 수입원가 저장 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
