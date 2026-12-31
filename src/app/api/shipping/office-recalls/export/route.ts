/**
 * GET /api/shipping/office-recalls/export
 *
 * 사무실 [회수송장 스캔·폐기] 다중 시트 엑셀(.xlsx) 다운로드 API (개인정보 PII 0건).
 */

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { assertMenuAccess } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getKstTodayDateString } from '@/lib/shipping/inbound-reprint-queue'
import {
  generateOfficeRecallsWorkbook,
  listOfficeWaybillRecalls,
} from '@/lib/shipping/office-recall-hub'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

export async function GET(req: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }

  try {
    await assertMenuAccess('/shipping/office-recall', '/shipping/scan', '/orders', '/shipping/held', '/cs')
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '권한이 없습니다.' },
      { status: 403, headers: NO_STORE },
    )
  }

  const sp = req.nextUrl.searchParams
  const search = sp.get('search')?.trim() || null
  const followup = sp.get('followup')?.trim() === 'pending' ? 'pending' : 'all'
  const date = sp.get('date')?.trim() || null

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const { items } = await listOfficeWaybillRecalls(workspaceUserId, {
    search,
    followup,
    date,
    limit: 500,
  })

  const buffer = await generateOfficeRecallsWorkbook(items)
  const todayCompact = getKstTodayDateString().replace(/-/g, '')
  const filename = `회수송장_스캔폐기_${todayCompact}.xlsx`

  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="office-recalls-${todayCompact}.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control': 'no-store, max-age=0',
    },
  })
}
