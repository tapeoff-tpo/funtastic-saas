/**
 * GET / POST /api/shipping/reprint-queue/picklist
 *
 * 트럭 하차 즉시 분리(선출고) 피킹표 산출 및 3시트 엑셀(.xlsx) 다운로드 API.
 * - 시트 1: 하차즉시분리_피킹수량표 (박스번호·피킹위치·금일입고·하차분리·적치잔여·송장수 + 합계 행)
 * - 시트 2: 선출고대상_주문상세 (합포장 동반정상 품목 "창고 선반 동반 피킹" 안내)
 * - 시트 3: 차기항차대기_및_취소출고금지 (차기항차 대기 SKU 요약 + 취소 출고금지 주의 목록)
 * - 고객명·연락처·주소 등 개인정보(PII) 100% 제외.
 */

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { assertMenuAccess } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  buildInboundUnloadingPicklist,
  generateInboundUnloadingPicklistWorkbook,
} from '@/lib/shipping/inbound-unloading-picklist'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

async function authorizePicklistRequest() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return { ok: false as const, response: NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE }) }
  }
  try {
    await assertMenuAccess('/shipping/scan', '/orders', '/shipping/held', '/purchasing/import-documents')
  } catch {
    return {
      ok: false as const,
      response: NextResponse.json({ error: '이 메뉴에 접근할 권한이 없습니다.' }, { status: 403, headers: NO_STORE }),
    }
  }
  const workspaceUserId = await getWorkspaceUserId(user.id)
  return { ok: true as const, workspaceUserId }
}

async function handlePicklistRequest(params: {
  targetDate: string | null
  scheduleKey: string | null
  format: 'xlsx' | 'json'
}) {
  const auth = await authorizePicklistRequest()
  if (!auth.ok) return auth.response

  try {
    const report = await buildInboundUnloadingPicklist(auth.workspaceUserId, {
      targetDate: params.targetDate,
      scheduleKey: params.scheduleKey,
    })

    if (params.format === 'json') {
      return NextResponse.json({ ok: true, ...report }, { status: 200, headers: NO_STORE })
    }

    const buffer = await generateInboundUnloadingPicklistWorkbook(report)
    const compactDate = report.targetDate.replace(/-/g, '')
    const asciiFallback = `inbound-unloading-picklist-${compactDate}.xlsx`
    const encodedUtf8 = encodeURIComponent(report.filename)

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`,
        'X-Picklist-Date': report.targetDate,
        'X-Picklist-Sku-Count': String(report.summary.skuCount),
        'X-Picklist-Separate-Qty': String(report.summary.totalSeparateQty),
        'X-Picklist-Order-Count': String(report.summary.shippableOrderCount),
        'X-Picklist-Cancel-Blocked-Count': String(report.summary.cancelBlockedMatchingTodayCount),
        'Cache-Control': 'no-store, max-age=0',
      },
    })
  } catch (error) {
    console.error(
      '[ReprintQueue/Picklist] Error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '하차 즉시 분리 피킹표 생성 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}

export async function GET(req: NextRequest) {
  const targetDate = req.nextUrl.searchParams.get('date')?.trim() || null
  const scheduleKey = req.nextUrl.searchParams.get('scheduleKey')?.trim() || null
  const rawFormat = req.nextUrl.searchParams.get('format')?.trim().toLowerCase()
  const format: 'xlsx' | 'json' = rawFormat === 'json' ? 'json' : 'xlsx'
  return handlePicklistRequest({ targetDate, scheduleKey, format })
}

export async function POST(req: NextRequest) {
  let body: { date?: unknown; scheduleKey?: unknown; format?: unknown } = {}
  try {
    const parsed = await req.json()
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      body = parsed as { date?: unknown; scheduleKey?: unknown; format?: unknown }
    }
  } catch {
    // Allow empty POST body (defaults to query params / today KST)
  }

  const targetDate =
    (typeof body.date === 'string' && body.date.trim())
    || req.nextUrl.searchParams.get('date')?.trim()
    || null
  const scheduleKey =
    (typeof body.scheduleKey === 'string' && body.scheduleKey.trim())
    || req.nextUrl.searchParams.get('scheduleKey')?.trim()
    || null
  const rawFormat = (
    (typeof body.format === 'string' && body.format.trim())
    || req.nextUrl.searchParams.get('format')?.trim()
    || 'xlsx'
  ).toLowerCase()
  const format: 'xlsx' | 'json' = rawFormat === 'json' ? 'json' : 'xlsx'

  return handlePicklistRequest({ targetDate, scheduleKey, format })
}
