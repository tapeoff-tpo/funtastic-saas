import { NextRequest, NextResponse } from 'next/server'
import { authenticateBotInquiryRequest } from '@/lib/bot-ingest/auth'
import { listBotDraftTargets } from '@/lib/cs/inquiry-bot-service'

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function GET(req: NextRequest) {
  const auth = await authenticateBotInquiryRequest(req, { write: false })
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE })
  }

  const sp = req.nextUrl.searchParams
  const marketplace = sp.get('marketplace') ?? sp.get('marketplaceId')
  const inquiryId = sp.get('inquiryId')
  const rawLimit = sp.get('limit')
  const limit = rawLimit !== null ? Number(rawLimit) : 20
  if (!Number.isFinite(limit) || limit < 1) {
    return NextResponse.json(
      { error: 'limit 파라미터는 1 이상의 숫자여야 합니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const rawIncludeBot = sp.get('includeExistingBotDraft')?.trim().toLowerCase()
  const includeExistingBotDraft = rawIncludeBot === 'true' || rawIncludeBot === '1'
  const rawHasMedia = sp.get('hasMedia')?.trim().toLowerCase()
  const hasMedia = rawHasMedia === 'true' || rawHasMedia === '1'

  const result = await listBotDraftTargets({
    workspaceUserId: auth.context.workspaceUserId,
    marketplace,
    allowedMarketplaces: auth.context.allowedMarketplaces,
    inquiryId,
    limit,
    includeExistingBotDraft,
    hasMedia,
  })

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code, ...(result.details ? { details: result.details } : {}) },
      { status: result.status, headers: NO_STORE },
    )
  }

  return NextResponse.json(result.data, { status: 200, headers: NO_STORE })
}
