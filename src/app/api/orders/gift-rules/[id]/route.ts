import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { deleteGiftRule, updateGiftRule } from '@/lib/orders/gift-rules'

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  try {
    await assertMenuEdit('/orders')
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '이 메뉴의 수정 권한이 없습니다.' },
      { status: 403 },
    )
  }

  const { id } = await params
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })

  let body: { name?: unknown; isActive?: unknown; giftQuantity?: unknown }
  try {
    body = await req.json() as { name?: unknown; isActive?: unknown; giftQuantity?: unknown }
  } catch {
    return NextResponse.json({ error: 'invalid JSON' }, { status: 400 })
  }

  const hasValidField =
    (typeof body.name === 'string' && body.name.trim().length > 0) ||
    typeof body.isActive === 'boolean' ||
    (typeof body.giftQuantity === 'number' && Number.isInteger(body.giftQuantity) && body.giftQuantity >= 1)
  if (!hasValidField) {
    return NextResponse.json({ error: '수정할 항목을 확인하세요.' }, { status: 400 })
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const updated = await updateGiftRule(workspaceUserId, id, {
    name: typeof body.name === 'string' ? body.name : undefined,
    isActive: typeof body.isActive === 'boolean' ? body.isActive : undefined,
    giftQuantity: typeof body.giftQuantity === 'number' ? body.giftQuantity : undefined,
  })
  if (!updated) {
    return NextResponse.json({ error: '사은품 규칙을 찾을 수 없습니다.' }, { status: 404 })
  }

  return NextResponse.json({ rule: updated })
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  try {
    await assertMenuEdit('/orders')
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '이 메뉴의 수정 권한이 없습니다.' },
      { status: 403 },
    )
  }

  const { id } = await params
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const deleted = await deleteGiftRule(workspaceUserId, id)
  if (deleted === 0) {
    return NextResponse.json({ error: '사은품 규칙을 찾을 수 없습니다.', deleted: 0 }, { status: 404 })
  }
  return NextResponse.json({ deleted })
}
