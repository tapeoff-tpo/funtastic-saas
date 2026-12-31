/**
 * POST /api/shipping/office-recalls/[id]/undo
 *
 * [실수 스캔 취소]: 실수로 정상 출고 송장을 찍었을 때 폐기 상태를 안전 해제하고
 * 분리된 활성 송장(shipments) 및 재출력 대기열을 원복하는 API.
 */

import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { createClient } from '@/lib/auth/server'
import { assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { undoOfficeWaybillRecall } from '@/lib/shipping/office-recall-hub'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }

  try {
    await assertMenuEdit('/shipping/office-recall', '/shipping/scan', '/orders', '/shipping/held', '/cs')
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '수정 권한이 없습니다.' },
      { status: 403, headers: NO_STORE },
    )
  }

  const { id } = await context.params
  let reason: string | null = null
  try {
    const body = (await req.json()) as { reason?: unknown }
    if (typeof body?.reason === 'string' && body.reason.trim()) {
      reason = body.reason.trim()
    }
  } catch {
    // Allow empty body
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const result = await undoOfficeWaybillRecall({
    workspaceUserId,
    actorUserId: user.id,
    actorEmail: user.email ?? null,
    idOrTracking: id,
    reason,
  })

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE })
  }

  revalidatePath('/shipping/office-recall')
  revalidatePath('/shipping/scan')
  revalidatePath('/cs')
  revalidateTag('orders', 'max')

  return NextResponse.json(result, { status: 200, headers: NO_STORE })
}
