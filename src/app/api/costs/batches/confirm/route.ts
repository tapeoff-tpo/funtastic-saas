import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { eq } from 'drizzle-orm'
import { createClient } from '@/lib/auth/server'
import { assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { db } from '@/lib/db'
import { userProfiles } from '@/lib/db/schema'
import { REGISTRATION_CATALOG_TAG } from '@/lib/operations/registration-groups'
import { confirmCostImportBatchItems } from '@/lib/costs/cost-import-batches'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

async function resolveActorLabel(userId: string, fallbackEmail?: string | null): Promise<string> {
  try {
    const [profile] = await db
      .select({ displayName: userProfiles.displayName, email: userProfiles.email })
      .from(userProfiles)
      .where(eq(userProfiles.id, userId))
      .limit(1)
    if (profile?.displayName?.trim()) return profile.displayName.trim()
    if (profile?.email?.trim()) return profile.email.trim()
  } catch {
    // Fallback for minimal test schemas
  }
  return fallbackEmail?.trim() || '관리자'
}

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401, headers: NO_STORE })
  }

  try {
    await assertMenuEdit('/costs')
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '품목·원가 수정 권한이 없습니다.' },
      { status: 403, headers: NO_STORE },
    )
  }

  const body = (await req.json().catch(() => null)) as {
    action?: unknown
    itemIds?: unknown
    batchId?: unknown
  } | null

  const action =
    body?.action === 'confirm' || body?.action === 'hold' || body?.action === 'pending'
      ? body.action
      : null
  if (!action) {
    return NextResponse.json(
      { error: 'action은 confirm, hold, pending 중 하나여야 합니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const itemIds = Array.isArray(body?.itemIds)
    ? body!.itemIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    : undefined
  const batchId =
    typeof body?.batchId === 'string' && body.batchId.trim().length > 0
      ? body.batchId.trim()
      : undefined

  if ((!itemIds || itemIds.length === 0) && !batchId) {
    return NextResponse.json(
      { error: '처리할 품목(itemIds) 또는 회차(batchId)를 지정해 주세요.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const actorLabel = await resolveActorLabel(user.id, user.email)

  try {
    const result = await confirmCostImportBatchItems({
      workspaceUserId,
      actorLabel,
      actorUserId: user.id,
      action,
      itemIds,
      batchId,
    })

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        { status: result.status, headers: NO_STORE },
      )
    }

    if (action === 'confirm' && result.masterUpdatedCount > 0) {
      revalidateTag(REGISTRATION_CATALOG_TAG, { expire: 0 })
    }
    revalidatePath('/costs')
    revalidatePath('/costs/batches')
    revalidatePath('/products')
    revalidatePath('/purchasing/shipment-cost-analysis')

    return NextResponse.json(result, { status: 200, headers: NO_STORE })
  } catch (error) {
    console.error(
      '[Costs/Batches/Confirm] POST error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '수입원가 확정/보류 처리 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
