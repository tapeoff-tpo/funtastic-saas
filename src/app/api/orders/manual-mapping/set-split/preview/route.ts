import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createClient } from '@/lib/auth/server'
import { assertMenuAccess } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { MANUAL_MAPPING_MENUS } from '@/lib/orders/manual-mapping'
import {
  PreMappingSetSplitError,
  previewPreMappingSetSplit,
} from '@/lib/orders/pre-mapping-set-split'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const previewSchema = z.object({
  orderId: z.string().uuid('유효한 주문 ID가 필요합니다.'),
  orderItemId: z.string().uuid().optional().nullable(),
  searchQuery: z.string().max(100).optional().nullable(),
  components: z.array(z.object({
    componentName: z.string().max(200),
    optionText: z.string().max(200).optional().nullable(),
    unitQuantity: z.number().int('단위수량은 정수여야 합니다.').min(1, '단위수량은 1 이상이어야 합니다.').max(10000),
    skuHint: z.string().max(100).optional().nullable(),
  })).max(30).optional(),
})

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  }

  try {
    await assertMenuAccess(...MANUAL_MAPPING_MENUS)
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '접근 권한이 없습니다.' },
      { status: 403 },
    )
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: '잘못된 JSON 요청입니다.' }, { status: 400 })
  }

  const parsed = previewSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((issue) => issue.message).join(', ') },
      { status: 400 },
    )
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)

  try {
    const result = await previewPreMappingSetSplit(workspaceUserId, parsed.data)
    return NextResponse.json(result, {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    })
  } catch (error) {
    if (error instanceof PreMappingSetSplitError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      )
    }
    console.error('[ManualMapping/SetSplitPreview] Error:', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json(
      { error: '세트 분리 미리보기 생성 중 오류가 발생했습니다.' },
      { status: 500 },
    )
  }
}
