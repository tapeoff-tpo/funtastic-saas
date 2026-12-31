/**
 * POST /api/shipping/reprint-queue/cj-export
 *
 * 전산 현재고 = 0 상태에서도 당일 입고 배정 주문들을 품절 제외 없이
 * CJ `발주서` 시트 엑셀(.xlsx)로 즉시 다운로드하는 전용 엔드포인트.
 */

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { assertMenuAccess } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { generateInboundReprintCjWorkbook } from '@/lib/shipping/inbound-reprint-queue'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  try {
    await assertMenuAccess('/shipping/scan', '/orders', '/shipping/held')
  } catch {
    return NextResponse.json({ error: '이 메뉴에 접근할 권한이 없습니다.' }, { status: 403 })
  }

  let body: { queueIds?: unknown; orderIds?: unknown }
  try {
    body = (await req.json()) as { queueIds?: unknown; orderIds?: unknown }
  } catch {
    return NextResponse.json({ error: '요청 형식이 잘못되었습니다.' }, { status: 400 })
  }

  const queueIds = Array.isArray(body.queueIds)
    ? body.queueIds.filter((v): v is string => typeof v === 'string')
    : []
  const orderIds = Array.isArray(body.orderIds)
    ? body.orderIds.filter((v): v is string => typeof v === 'string')
    : []

  if (queueIds.length === 0 && orderIds.length === 0) {
    return NextResponse.json(
      { error: '다운로드할 재출력 주문을 1건 이상 선택해주세요.' },
      { status: 400 },
    )
  }

  try {
    const workspaceUserId = await getWorkspaceUserId(user.id)
    const result = await generateInboundReprintCjWorkbook({
      workspaceUserId,
      queueIds,
      orderIds,
    })

    return new NextResponse(new Uint8Array(result.buffer), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': 'attachment; filename="cj-inbound-reprint.xlsx"',
        'X-Reprint-Included-Orders': String(result.includedOrderIds.length),
        'X-Reprint-External-Rows': String(result.externalRowCount),
        'X-Reprint-Excluded-Count': String(result.excluded.length),
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'CJ 재출력 엑셀을 생성할 수 없습니다.',
      },
      { status: 409 },
    )
  }
}
