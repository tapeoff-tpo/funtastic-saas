import { NextRequest, NextResponse } from 'next/server'
import { authenticateBotInquiryRequest } from '@/lib/bot-ingest/auth'
import { listBotInquiries } from '@/lib/cs/inquiry-bot-service'

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function GET(req: NextRequest) {
  const auth = await authenticateBotInquiryRequest(req, { write: false })
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE })
  }

  const sp = req.nextUrl.searchParams
  const hasMediaParam = sp.get('hasMedia')?.trim().toLowerCase()
  const hasMedia = hasMediaParam === 'true' || hasMediaParam === '1'
  const marketplace = sp.get('marketplace') ?? sp.get('marketplaceId')
  const inquiryId = sp.get('inquiryId')
  const rawLimit = sp.get('limit')
  const listFlag = sp.get('list')?.trim().toLowerCase()

  const shouldList =
    hasMedia
    || Boolean(marketplace)
    || Boolean(inquiryId)
    || rawLimit !== null
    || listFlag === 'true'
    || listFlag === '1'

  if (shouldList) {
    const limit = rawLimit !== null ? Number(rawLimit) : 50
    if (!Number.isFinite(limit) || limit < 1) {
      return NextResponse.json(
        { error: 'limit 파라미터는 1 이상의 숫자여야 합니다.' },
        { status: 400, headers: NO_STORE },
      )
    }

    const result = await listBotInquiries({
      workspaceUserId: auth.context.workspaceUserId,
      marketplace,
      allowedMarketplaces: auth.context.allowedMarketplaces,
      inquiryId,
      hasMedia,
      limit,
    })

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, code: result.code, ...(result.details ? { details: result.details } : {}) },
        { status: result.status, headers: NO_STORE },
      )
    }

    return NextResponse.json(result.data, { status: 200, headers: NO_STORE })
  }

  return NextResponse.json(
    {
      endpoints: {
        ingest: 'POST /api/bot/ingest/inquiries',
        listMedia: 'GET /api/bot/inquiries?hasMedia=true',
        draftTargets: 'GET /api/bot/inquiries/draft-targets',
        saveDraft: 'POST /api/bot/inquiries/:id/draft',
        dispatchQueue: 'GET /api/bot/inquiries/dispatch-queue',
        dispatchClaim: 'POST /api/bot/inquiries/dispatch/claim',
        reportResult: 'POST /api/bot/inquiries/:id/result',
        completeExternal: 'POST /api/bot/inquiries/:id/complete',
      },
      auth: {
        botHeaders: [
          'Authorization: Bearer <BOT_INGEST_API_TOKEN | BOT_INQUIRY_API_TOKEN>',
          'X-Bot-Token: <token>',
        ],
        optionalHeaders: ['X-Bot-Id: <bot-name>'],
        sessionAuth: 'funtastic_session cookie (/cs/inquiries menu permissions apply)',
      },
      policy: {
        pastAnswersExcluded: true,
        evidenceSources: ['order', 'order_items', 'products', 'shipments', 'inventory'],
        atomicClaim: 'PostgreSQL FOR UPDATE SKIP LOCKED + stale lease reclamation',
        followUpMediaMerge: 'Non-destructive append + inquiry.media_received webhook',
      },
    },
    { status: 200, headers: NO_STORE },
  )
}
