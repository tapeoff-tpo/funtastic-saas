/**
 * POST /api/shipping/reprint-queue/action
 *
 * 재출력 대기열 선택 건을 `새 송장 발번 대상으로 전환`(ready_for_reprint) 또는 수동 완료 처리.
 */

import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { createClient } from '@/lib/auth/server'
import { assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { transitionReprintQueueRows } from '@/lib/shipping/inbound-reprint-queue'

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
    await assertMenuEdit('/shipping/scan', '/orders', '/shipping/held')
  } catch {
    return NextResponse.json({ error: '수정 권한이 없습니다.' }, { status: 403 })
  }

  let body: { action?: unknown; queueIds?: unknown; newTrackingNumber?: unknown }
  try {
    body = (await req.json()) as {
      action?: unknown
      queueIds?: unknown
      newTrackingNumber?: unknown
    }
  } catch {
    return NextResponse.json({ error: '요청 형식이 잘못되었습니다.' }, { status: 400 })
  }

  const action = body.action === 'mark_reprinted' ? 'mark_reprinted' : body.action === 'mark_ready_for_reprint' ? 'mark_ready_for_reprint' : null
  if (!action) {
    return NextResponse.json({ error: '지원하지 않는 작업입니다.' }, { status: 400 })
  }

  const queueIds = Array.isArray(body.queueIds)
    ? body.queueIds.filter((v): v is string => typeof v === 'string')
    : []
  if (queueIds.length === 0) {
    return NextResponse.json({ error: '대상 건을 1건 이상 선택해주세요.' }, { status: 400 })
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const result = await transitionReprintQueueRows({
    workspaceUserId,
    actorUserId: user.id,
    queueIds,
    action,
    newTrackingNumber:
      typeof body.newTrackingNumber === 'string' ? body.newTrackingNumber : null,
  })

  revalidatePath('/shipping/scan')
  revalidatePath('/orders')
  revalidateTag('orders', 'max')

  return NextResponse.json({ ok: true, ...result }, { status: 200 })
}
