import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { createClient } from '@/lib/auth/server'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canEditMenu, canUseMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { validateClaimInspectionInput } from '@/lib/cs/claim-inspection'
import {
  getClaimInspectionContext,
  saveClaimInspection,
} from '@/lib/cs/claim-inspection-service'

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await getUserMenuAccess(user.id)
  const canRead =
    Boolean(access)
    && ['/cs', '/orders/claims', '/orders'].some((menu) => canUseMenu(access!, menu))
  if (!canRead) {
    return NextResponse.json({ error: '검수 조회 권한이 없습니다.' }, { status: 403 })
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const context = await getClaimInspectionContext(workspaceUserId, id)
  if (!context) {
    return NextResponse.json({ error: '클레임을 찾을 수 없습니다.' }, { status: 404 })
  }

  return NextResponse.json(context, { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await getUserMenuAccess(user.id)
  const canEdit = ['/cs', '/orders/claims', '/orders'].some((menu) => canEditMenu(access, menu))
  if (!canEdit) {
    return NextResponse.json({ error: '상품검수 저장 권한이 없습니다.' }, { status: 403 })
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: '유효하지 않은 JSON 본문입니다.' }, { status: 400 })
  }

  const validated = validateClaimInspectionInput(body)
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error }, { status: 400 })
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const result = await saveClaimInspection({
    workspaceUserId,
    actorId: user.id,
    claimId: id,
    input: validated.value,
  })

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status })
  }

  revalidatePath('/cs')
  revalidatePath('/orders/claims')
  revalidatePath('/orders')
  revalidatePath('/inventory')
  revalidateTag('orders', 'max')

  return NextResponse.json(
    {
      success: true,
      claimId: result.claimId,
      claimStatus: result.claimStatus,
      inspection: result.inspection,
      inventoryReflectedNow: result.inventoryReflectedNow,
      inventoryAlreadyReflected: result.inventoryAlreadyReflected,
      reshipDeductedNow: result.reshipDeductedNow,
      reshipAlreadyDeducted: result.reshipAlreadyDeducted,
      orderlessNotice: result.orderlessNotice,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
