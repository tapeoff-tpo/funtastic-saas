import { revalidatePath } from 'next/cache'
import { NextRequest, NextResponse } from 'next/server'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getCurrentUser } from '@/lib/auth/current-user'
import { assertMenuAccess, assertMenuEdit } from '@/lib/auth/menu-access'
import { previewOrSavePurchase1688Archive, PurchaseArchiveFileError } from '@/lib/purchasing/purchase-1688-archive-upload'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function POST(request: NextRequest) {
  const user = await getCurrentUser()
  if (!user) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })

  try {
    await assertMenuAccess('/purchasing/raw-data')
    await assertMenuEdit('/purchasing/raw-data')
  } catch {
    return NextResponse.json({ error: '발주 로우데이터 수정 권한이 필요합니다.' }, { status: 403 })
  }

  try {
    const result = await previewOrSavePurchase1688Archive(await getWorkspaceUserId(user.id), await request.formData())
    if (result.mode === 'apply') revalidatePath('/purchasing/orders')
    return NextResponse.json(result)
  } catch (error) {
    if (error instanceof PurchaseArchiveFileError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    console.error('[purchase-1688-archive]', error)
    return NextResponse.json({ error: '구매 이력을 처리하지 못했습니다.' }, { status: 500 })
  }
}
