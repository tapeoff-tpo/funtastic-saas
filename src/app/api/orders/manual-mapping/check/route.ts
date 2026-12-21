import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createClient } from '@/lib/auth/server'
import { assertMenuAccess } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  MANUAL_MAPPING_MENUS,
  inspectManualMappingConflicts,
} from '@/lib/orders/manual-mapping'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const checkSchema = z.object({
  orderItemId: z.string().trim().optional().nullable(),
  marketplaceId: z.string().trim().min(1, '마켓플레이스 ID가 필요합니다.').max(50),
  marketplaceProductId: z.string().trim().min(1, '마켓 상품코드가 필요합니다.').max(100),
  marketplaceOptionId: z.string().max(200).optional().nullable(),
  matchMode: z.enum(['option', 'product']).optional().default('option'),
  productNameSnapshot: z.string().max(500).optional().nullable(),
  optionNameSnapshot: z.string().max(500).optional().nullable(),
  requestedCode: z.string().max(100).optional().nullable(),
  components: z.array(z.object({
    sku: z.string().trim().min(1).max(100),
    quantity: z.number().int().min(1).max(10000),
  })).optional().default([]),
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

  const parsed = checkSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((issue) => issue.message).join(', ') },
      { status: 400 },
    )
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)

  try {
    const result = await inspectManualMappingConflicts(workspaceUserId, parsed.data)
    return NextResponse.json(result, {
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    })
  } catch (error) {
    console.error('[ManualMapping/Check] Error:', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json(
      { error: '매핑 충돌 점검 중 오류가 발생했습니다.' },
      { status: 500 },
    )
  }
}
