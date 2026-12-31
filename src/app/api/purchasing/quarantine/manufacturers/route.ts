import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/auth/server'
import { assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  getQuarantineOverview,
  saveQuarantineManufacturer,
  type UpsertManufacturerMutationInput,
} from '@/lib/purchasing/quarantine'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

async function handleUpsert(req: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401, headers: NO_STORE })
  }

  try {
    await assertMenuEdit('/purchasing/quarantine')
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '검역·인증 관리 수정 권한이 없습니다.' },
      { status: 403, headers: NO_STORE },
    )
  }

  const body = (await req.json().catch(() => null)) as UpsertManufacturerMutationInput | null
  if (
    !body
    || typeof body !== 'object'
    || typeof body.manufacturerCode !== 'string'
    || !body.manufacturerCode.trim()
  ) {
    return NextResponse.json(
      { error: '해외제조업소 코드(예: CN000013686)를 입력해 주세요.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const todayOverride = req.nextUrl.searchParams.get('asOf')?.trim() || undefined

  try {
    const saved = await saveQuarantineManufacturer(workspaceUserId, body, { todayYmd: todayOverride })
    const overview = await getQuarantineOverview(workspaceUserId, { todayYmd: todayOverride })

    revalidatePath('/purchasing/quarantine')
    revalidatePath('/purchasing/import-documents')

    return NextResponse.json(
      {
        ok: true,
        manufacturer: saved.manufacturer,
        recalculatedSkuRows: saved.recalculatedSkuRows,
        overview,
      },
      { status: 200, headers: NO_STORE },
    )
  } catch (error) {
    const message = error instanceof Error ? error.message : '해외제조업소 저장 중 오류가 발생했습니다.'
    return NextResponse.json({ error: message }, { status: 400, headers: NO_STORE })
  }
}

export async function POST(req: NextRequest) {
  return handleUpsert(req)
}

export async function PATCH(req: NextRequest) {
  return handleUpsert(req)
}
