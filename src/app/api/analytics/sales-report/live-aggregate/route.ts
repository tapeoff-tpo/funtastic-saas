import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/auth/server'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { aggregateLiveSaasSalesReport } from '@/lib/analytics/sales-report-live'
import { computeGroupSubtotalsAndTotal } from '@/lib/analytics/sales-report-formulas'
import { upsertSalesReportData } from '@/lib/analytics/sales-report-service'

export const dynamic = 'force-dynamic'

function currentKstMonth(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
  }).format(new Date())
}

async function handleLiveAggregate(req: NextRequest, allowSave: boolean) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  }

  let reportMonth = req.nextUrl.searchParams.get('month')?.trim() || ''
  let periodStart = req.nextUrl.searchParams.get('periodStart')?.trim() || undefined
  let periodEnd = req.nextUrl.searchParams.get('periodEnd')?.trim() || undefined
  let saveSnapshot = false

  if (allowSave) {
    try {
      const body = (await req.json()) as {
        month?: string
        periodStart?: string
        periodEnd?: string
        save?: boolean
      }
      if (body.month) reportMonth = body.month.trim()
      if (body.periodStart) periodStart = body.periodStart.trim()
      if (body.periodEnd) periodEnd = body.periodEnd.trim()
      saveSnapshot = Boolean(body.save)
    } catch {
      // Allow empty POST body using query params
    }
  }

  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(reportMonth)) {
    reportMonth = currentKstMonth()
  }

  try {
    const workspaceUserId = await getWorkspaceUserId(user.id)
    const { snapshot, stats } = await aggregateLiveSaasSalesReport({
      workspaceUserId,
      reportMonth,
      periodStart,
      periodEnd,
    })

    if (allowSave && saveSnapshot) {
      await upsertSalesReportData({
        workspaceUserId,
        dryRun: false,
        snapshots: [snapshot],
      })
      revalidatePath('/analytics/sales-report')
    }

    const { groupSubtotals, grandTotal } = computeGroupSubtotalsAndTotal(snapshot.channels)

    return NextResponse.json(
      {
        ok: true,
        saved: allowSave && saveSnapshot,
        stats,
        snapshot,
        groupSubtotals,
        grandTotal,
      },
      { status: 200 },
    )
  } catch (error) {
    console.error(
      '[SalesReport/LiveAggregate] error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: 'SaaS 실시간 매출 집계 중 오류가 발생했습니다.' },
      { status: 500 },
    )
  }
}

export async function GET(req: NextRequest) {
  return handleLiveAggregate(req, false)
}

export async function POST(req: NextRequest) {
  return handleLiveAggregate(req, true)
}
