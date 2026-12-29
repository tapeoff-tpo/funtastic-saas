import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { createClient } from '@/lib/auth/server'
import { assertMenuAccess, assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  detectRequestedEntityTypes,
  parseNaverSafeImportRequest,
  runNaverSafeIngest,
} from '@/lib/orders/naver-safe-ingest'

/**
 * POST /api/orders/naver-safe-import
 *
 * Non-destructive, insert-only Naver SmartStore JSON ingestion endpoint.
 * - dryRun: true (default) -> 0-write full reconciliation report.
 * - dryRun: false -> authenticated + assertMenuEdit gated atomic insert-only commit.
 * - Never overwrites or deletes existing orders, claims, or inquiries.
 * - Returns strictly de-identified (PII-free) report.
 */
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()

  if (authError || !user) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  let rawBody: unknown
  try {
    rawBody = await req.json()
  } catch {
    return NextResponse.json({ error: '유효하지 않은 JSON 본문입니다.' }, { status: 400 })
  }

  const parsed = parseNaverSafeImportRequest(rawBody)
  if (!parsed.ok) {
    return NextResponse.json(
      {
        error: '입력 JSON 스키마 검증에 실패했습니다.',
        issues: parsed.issues,
      },
      { status: 400 },
    )
  }

  const { dryRun, batches } = parsed.data
  const entityTypes = detectRequestedEntityTypes(batches)

  try {
    if (dryRun) {
      await assertMenuAccess('/orders/import', '/orders/claims', '/cs/inquiries')
    } else {
      if (entityTypes.size === 0) {
        await assertMenuEdit('/orders/import', '/orders/claims', '/cs/inquiries')
      } else {
        if (entityTypes.has('order')) {
          await assertMenuEdit('/orders/import')
        }
        if (entityTypes.has('claim')) {
          await assertMenuEdit('/orders/import', '/orders/claims')
        }
        if (entityTypes.has('inquiry')) {
          await assertMenuEdit('/orders/import', '/cs/inquiries')
        }
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : '이 메뉴의 수정 권한이 없습니다.'
    return NextResponse.json({ error: message }, { status: 403 })
  }

  try {
    const workspaceUserId = await getWorkspaceUserId(user.id)
    const report = await runNaverSafeIngest({
      userId: workspaceUserId,
      batches,
      dryRun,
    })

    if (!dryRun && report.summary.inserted.total > 0) {
      if (report.summary.inserted.orders > 0) {
        revalidatePath('/orders')
        revalidateTag('orders', 'max')
      }
      if (report.summary.inserted.claims > 0) {
        revalidatePath('/orders/claims')
        revalidatePath('/cs')
      }
      if (report.summary.inserted.inquiries > 0) {
        revalidatePath('/cs/inquiries')
        revalidatePath('/cs')
      }
    }

    return NextResponse.json(report, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch {
    // Never log or expose raw input / PII on unexpected errors.
    return NextResponse.json(
      { error: '네이버 안전 등록 처리 중 오류가 발생했습니다.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}
