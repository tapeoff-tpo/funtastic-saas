import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  getSalesReportAnnualDetail,
  getSalesReportDetail,
} from '@/lib/analytics/sales-report-service'
import { parseOwnerEntityParam } from '@/lib/analytics/sales-report-formulas'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const sp = req.nextUrl.searchParams
  const mode = sp.get('mode')?.trim().toLowerCase() === 'annual' ? 'annual' : 'monthly'
  const year = sp.get('year')?.trim() || '2026'
  const reportMonth = sp.get('month')?.trim() || null
  const snapshotKey = sp.get('snapshotKey')?.trim() || null
  const entity = parseOwnerEntityParam(sp.get('entity'))

  try {
    const detail =
      mode === 'annual'
        ? await getSalesReportAnnualDetail({
            workspaceUserId,
            year,
            entity,
          })
        : await getSalesReportDetail({
            workspaceUserId,
            reportMonth,
            snapshotKey,
            entity,
          })
    return NextResponse.json({ ok: true, mode, year, detail }, { status: 200 })
  } catch (error) {
    console.error(
      '[SalesReport] GET error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '매출보고 데이터를 불러오는 중 오류가 발생했습니다.' },
      { status: 500 },
    )
  }
}
