/**
 * GET / POST /api/bot/analytics/sales-reports
 *
 * 월별 매출보고 스냅샷 및 역사 매출 시리즈 조회·비파괴 업서트 봇/관리자 API.
 * - 인증: `Authorization: Bearer $BOT_INGEST_API_TOKEN`, `X-Bot-Token`, 또는 로그인 세션 (`/analytics` 권한)
 * - 미인증 요청은 항상 HTTP 401 JSON 반환 (307 로그인 리다이렉트 없음).
 * - `dryRun: true` 지원, 고객 개인정보(PII) 저장·출력 0건.
 */

import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { authenticateBotOrderBulkIdentity } from '@/lib/bot-ingest/auth'
import { assertMenuAccess, assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  getSalesReportAnnualDetail,
  getSalesReportDetail,
  listSalesReportMonthlyHistory,
  listSalesReportSnapshots,
  parseSalesReportIngestPayload,
  upsertSalesReportData,
} from '@/lib/analytics/sales-report-service'
import { parseOwnerEntityParam } from '@/lib/analytics/sales-report-formulas'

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
      await assertMenuAccess('/analytics/sales-report')
    } catch {
      try {
        await assertMenuAccess('/analytics')
      } catch (error) {
        return NextResponse.json(
          { error: error instanceof Error ? error.message : '매출보고 조회 권한이 없습니다.' },
          { status: 403, headers: NO_STORE },
        )
      }
    }
    workspaceUserId = await getWorkspaceUserId(identity.sessionUserId)
  } else {
    workspaceUserId = identity.workspaceUserId
  }

  const sp = req.nextUrl.searchParams
  const mode = sp.get('mode')?.trim().toLowerCase() === 'annual' ? 'annual' : 'monthly'
  const year = sp.get('year')?.trim() || '2026'
  const month = sp.get('month')?.trim() || null
  const snapshotKey = sp.get('snapshotKey')?.trim() || null
  const entity = parseOwnerEntityParam(sp.get('entity'))
  const includeDetail =
    mode === 'annual' ||
    sp.get('detail') === '1' ||
    sp.get('detail') === 'true' ||
    Boolean(snapshotKey)

  try {
    if (mode === 'annual') {
      const detail = await getSalesReportAnnualDetail({
        workspaceUserId,
        year,
        entity,
      })
      return NextResponse.json(
        {
          ok: true,
          mode: 'annual',
          year,
          entity,
          found: Boolean(detail),
          detail,
        },
        { status: 200, headers: NO_STORE },
      )
    }

    if (includeDetail) {
      const detail = await getSalesReportDetail({
        workspaceUserId,
        reportMonth: month,
        snapshotKey,
        entity,
      })
      return NextResponse.json(
        {
          ok: true,
          mode: 'monthly',
          entity,
          found: Boolean(detail),
          detail,
        },
        { status: 200, headers: NO_STORE },
      )
    }

    const [snapshots, monthlyHistory] = await Promise.all([
      listSalesReportSnapshots(workspaceUserId, month),
      listSalesReportMonthlyHistory(workspaceUserId),
    ])

    return NextResponse.json(
      {
        ok: true,
        snapshotCount: snapshots.length,
        historyCount: monthlyHistory.length,
        snapshots,
        monthlyHistory,
      },
      { status: 200, headers: NO_STORE },
    )
  } catch (error) {
    console.error(
      '[Bot/SalesReports] GET error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '매출보고 목록 조회 중 오류가 발생했습니다.' },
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
  const parsed = parseSalesReportIngestPayload(rawBody, defaultDryRun)
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400, headers: NO_STORE })
  }

  let workspaceUserId: string
  if (identity.authType === 'session') {
    try {
      if (parsed.dryRun) {
        await assertMenuAccess('/analytics')
      } else {
        await assertMenuEdit('/analytics')
      }
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '매출보고 저장 권한이 없습니다.' },
        { status: 403, headers: NO_STORE },
      )
    }
    workspaceUserId = await getWorkspaceUserId(identity.sessionUserId)
  } else {
    workspaceUserId = identity.workspaceUserId
  }

  try {
    const result = await upsertSalesReportData({
      workspaceUserId,
      dryRun: parsed.dryRun,
      snapshots: parsed.snapshots,
      monthlyHistory: parsed.monthlyHistory,
    })

    if (!result.dryRun) {
      revalidatePath('/analytics/sales-report')
      revalidatePath('/analytics')
      revalidatePath('/analytics/channels')
      revalidatePath('/analytics/overview')
    }

    return NextResponse.json(result, { status: 200, headers: NO_STORE })
  } catch (error) {
    console.error(
      '[Bot/SalesReports] POST error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '매출보고 데이터 저장 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
