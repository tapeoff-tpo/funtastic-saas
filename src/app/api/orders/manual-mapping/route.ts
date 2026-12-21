import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { z } from 'zod'
import { createClient } from '@/lib/auth/server'
import { assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  MANUAL_MAPPING_MENUS,
  ManualMappingError,
  saveManualMappingAndRematch,
} from '@/lib/orders/manual-mapping'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const saveSchema = z.object({
  orderItemId: z.string().trim().optional().nullable(),
  marketplaceId: z.string().trim().min(1, '마켓플레이스 ID가 필요합니다.').max(50),
  marketplaceProductId: z.string().trim().min(1, '마켓 상품코드가 필요합니다.').max(100),
  marketplaceOptionId: z.string().max(200).optional().nullable(),
  matchMode: z.enum(['option', 'product']).optional().default('option'),
  productNameSnapshot: z.string().max(500).optional().nullable(),
  optionNameSnapshot: z.string().max(500).optional().nullable(),
  requestedCode: z.string().max(100).optional().nullable(),
  name: z.string().max(300).optional().nullable(),
  note: z.string().max(1000).optional().nullable(),
  components: z.array(z.object({
    sku: z.string().trim().min(1, 'SKU를 입력해주세요.').max(100),
    quantity: z.number().int('수량은 정수여야 합니다.').min(1, '수량은 1 이상이어야 합니다.').max(10000),
  })).min(1, '최소 1개 이상의 내부 SKU 구성품이 필요합니다.'),
  rematch: z.boolean().optional().default(true),
  rematchOrderIds: z.array(z.string().uuid()).max(500).optional().default([]),
})

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  }

  try {
    await assertMenuEdit(...MANUAL_MAPPING_MENUS)
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '수정 권한이 없습니다.' },
      { status: 403 },
    )
  }

  let body: unknown
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: '잘못된 JSON 요청입니다.' }, { status: 400 })
  }

  const parsed = saveSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((issue) => issue.message).join(', ') },
      { status: 400 },
    )
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)

  try {
    const result = await saveManualMappingAndRematch(workspaceUserId, user.id, parsed.data)

    revalidateTag('product-mappings', 'max')
    revalidateTag('orders', 'max')
    revalidatePath('/orders')
    revalidatePath('/orders/collect')
    revalidatePath('/products/mapping')
    revalidatePath('/products/mapping-codes')

    return NextResponse.json(result, {
      status: 201,
      headers: { 'Cache-Control': 'no-store, max-age=0' },
    })
  } catch (error) {
    if (error instanceof ManualMappingError) {
      return NextResponse.json(
        {
          error: error.message,
          conflicts: error.conflicts,
          saveStrategy: 'blocked',
        },
        {
          status: error.status,
          headers: { 'Cache-Control': 'no-store, max-age=0' },
        },
      )
    }

    console.error('[ManualMapping/Save] Error:', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json(
      { error: '수동 매핑 저장 중 오류가 발생했습니다.' },
      { status: 500 },
    )
  }
}
