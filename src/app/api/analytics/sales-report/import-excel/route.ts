import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/auth/server'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { parseSalesReportWorkbook } from '@/lib/analytics/sales-report-parser'
import {
  getSalesReportDetail,
  upsertSalesReportData,
} from '@/lib/analytics/sales-report-service'

export const dynamic = 'force-dynamic'

export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })
  }

  let formData: FormData
  try {
    formData = await req.formData()
  } catch {
    return NextResponse.json(
      { error: 'multipart/form-data 형식으로 엑셀 파일을 업로드해주세요.' },
      { status: 400 },
    )
  }

  const file = formData.get('file')
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: '업로드할 엑셀 파일을 선택해주세요.' }, { status: 400 })
  }

  const filename = file.name.normalize('NFC')
  if (!filename.toLowerCase().endsWith('.xlsx') && !filename.toLowerCase().endsWith('.xlsm')) {
    return NextResponse.json(
      { error: '.xlsx 또는 .xlsm 형식의 (보고) 매출 엑셀 파일만 업로드할 수 있습니다.' },
      { status: 400 },
    )
  }

  const snapshotKeyRaw = formData.get('snapshotKey')
  const snapshotKey = typeof snapshotKeyRaw === 'string' && snapshotKeyRaw.trim() ? snapshotKeyRaw.trim() : undefined
  const isDefaultRaw = formData.get('isDefault')
  const isDefault = isDefaultRaw === null ? true : isDefaultRaw === 'true' || isDefaultRaw === '1'
  const includeHistoryRaw = formData.get('includeHistory')
  const includeHistory = includeHistoryRaw === 'true' || includeHistoryRaw === '1'

  try {
    const buffer = Buffer.from(await file.arrayBuffer())
    const parsed = parseSalesReportWorkbook(buffer, {
      sourceFilename: filename,
      snapshotKey,
      isDefault,
    })

    const workspaceUserId = await getWorkspaceUserId(user.id)
    const result = await upsertSalesReportData({
      workspaceUserId,
      dryRun: false,
      snapshots: [parsed.snapshot],
      monthlyHistory: includeHistory ? parsed.monthlyHistory : [],
    })

    revalidatePath('/analytics/sales-report')
    revalidatePath('/analytics')

    const detail = await getSalesReportDetail({
      workspaceUserId,
      reportMonth: parsed.snapshot.reportMonth,
      snapshotKey: parsed.snapshot.snapshotKey,
    })

    return NextResponse.json(
      {
        ok: true,
        sheetCount: parsed.sheetNames.length,
        reportMonth: parsed.snapshot.reportMonth,
        snapshotKey: parsed.snapshot.snapshotKey,
        result,
        detail,
      },
      { status: 200 },
    )
  } catch (error) {
    console.error(
      '[SalesReport/ImportExcel] POST error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : '매출보고 엑셀 파싱 및 저장 중 오류가 발생했습니다.',
      },
      { status: 400 },
    )
  }
}
