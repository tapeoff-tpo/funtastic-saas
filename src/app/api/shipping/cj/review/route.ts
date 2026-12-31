import { createHash } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { assertMenuAccess } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { classifyCjReviewOrders, MAX_CJ_REVIEW_ORDERS } from '@/lib/shipping/excel/cj-review-reader'
import { generateCjReviewFromSnapshot } from '@/lib/shipping/excel/cj-review-pipeline'
import { generateInboundReprintCjWorkbook } from '@/lib/shipping/inbound-reprint-queue'

export const runtime = 'nodejs'
export const maxDuration = 300
function fingerprint(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex') }
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try { await assertMenuAccess('/orders') } catch { return NextResponse.json({ error: '이 메뉴에 접근할 권한이 없습니다.' }, { status: 403 }) }
  let body: { orderIds?: unknown; fingerprint?: unknown; mode?: unknown }
  try { body = await req.json() } catch { return NextResponse.json({ error: '요청 형식이 잘못되었습니다.' }, { status: 400 }) }
  const ids = body.orderIds
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_CJ_REVIEW_ORDERS || ids.some((id) => typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) return NextResponse.json({ error: '주문 선택을 확인하세요.' }, { status: 400 })
  try {
    const workspace = await getWorkspaceUserId(user.id)
    if (body.mode === 'inbound_reprint') {
      const reprintResult = await generateInboundReprintCjWorkbook({
        workspaceUserId: workspace,
        orderIds: ids,
      })
      return new NextResponse(new Uint8Array(reprintResult.buffer), {
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="cj-inbound-reprint.xlsx"',
          'Cache-Control': 'no-store',
        },
      })
    }
    const result = await classifyCjReviewOrders(workspace, ids)
    const version = fingerprint(result)
    if (body.fingerprint === undefined) return NextResponse.json({ fingerprint: version, included: result.snapshot.orders.map((order) => order.components[0].orderId), excluded: result.excluded }, { headers: { 'Cache-Control': 'no-store' } })
    if (body.fingerprint !== version) return NextResponse.json({ error: '주문이 변경되었습니다. 다시 검토해 주세요.' }, { status: 409 })
    if (!result.snapshot.orders.length) return NextResponse.json({ error: '다운로드할 수 있는 주문이 없습니다.' }, { status: 409 })
    const buffer = await generateCjReviewFromSnapshot(result.snapshot)
    const refreshed = await classifyCjReviewOrders(workspace, ids)
    if (fingerprint(refreshed) !== version) return NextResponse.json({ error: '주문이 변경되었습니다. 다시 검토해 주세요.' }, { status: 409 })
    return new NextResponse(new Uint8Array(buffer), { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="cj-review.xlsx"', 'Cache-Control': 'no-store' } })
  } catch {
    return NextResponse.json({ error: '검토 파일을 만들 수 없습니다. 주문 및 품절리스트를 확인해 주세요.' }, { status: 409 })
  }
}
