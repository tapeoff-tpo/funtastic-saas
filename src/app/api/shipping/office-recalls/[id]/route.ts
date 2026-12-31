/**
 * PATCH /api/shipping/office-recalls/[id]
 *
 * 인라인 수동 유형 재분류 및 후속 처리 상태 업데이트 API.
 */

import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { createClient } from '@/lib/auth/server'
import { assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { patchOfficeWaybillRecalls } from '@/lib/shipping/office-recall-hub'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

export async function PATCH(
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
    await assertMenuEdit('/shipping/office-recall', '/shipping/scan', '/orders', '/shipping/held', '/cs', '/orders/claims')
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '수정 권한이 없습니다.' },
      { status: 403, headers: NO_STORE },
    )
  }

  const { id } = await context.params
  let body: Record<string, unknown>
  try {
    const parsed = await req.json()
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: 'JSON 객체 본문이 필요합니다.' }, { status: 400, headers: NO_STORE })
    }
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: '유효하지 않은 JSON 본문입니다.' }, { status: 400, headers: NO_STORE })
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const report = await patchOfficeWaybillRecalls({
    workspaceUserId,
    actorUserId: user.id,
    updatedBy: user.email ?? '사무실 담당자',
    allowedMarketplaces: null,
    dryRun: false,
    isBot: false,
    rawItems: [{ index: 0, raw: { ...body, recallId: id } }],
  })

  const first = report.results[0]
  if (!first || first.status === 'not_found') {
    return NextResponse.json({ error: first?.message ?? '레코드를 찾을 수 없습니다.' }, { status: 404, headers: NO_STORE })
  }
  if (first.status === 'error') {
    return NextResponse.json({ error: first.message }, { status: 400, headers: NO_STORE })
  }

  revalidatePath('/shipping/office-recall')
  revalidatePath('/shipping/scan')
  revalidatePath('/cs')
  revalidateTag('orders', 'max')

  return NextResponse.json({ ok: true, item: first.item }, { status: 200, headers: NO_STORE })
}
