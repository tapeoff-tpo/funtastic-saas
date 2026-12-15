import { NextRequest, NextResponse } from 'next/server'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { assertMenuAccess } from '@/lib/auth/menu-access'
import { createClient } from '@/lib/auth/server'
import { clientExportFilename, exportClientsToExcel } from '@/lib/quotes/client-export'
import { listQuoteClientsForExport } from '@/lib/quotes/store'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  try {
    await assertMenuAccess('/operations/clients')
    const auth = await createClient()
    const { data: { user }, error } = await auth.auth.getUser()
    if (error || !user) return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401 })

    const userId = await getWorkspaceUserId(user.id)
    const params = request.nextUrl.searchParams
    const clients = await listQuoteClientsForExport(userId, {
      search: params.get('search'),
      status: params.get('status'),
        group: params.has('group') ? params.get('group') : undefined,
    })
    const buffer = await exportClientsToExcel(clients)
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(clientExportFilename())}`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    console.error('[quote-clients:export]', error)
    return NextResponse.json({ error: '거래처 엑셀을 다운로드하지 못했습니다.' }, { status: 500 })
  }
}
