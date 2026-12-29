import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { authenticateBotInquiryRequest } from '@/lib/bot-ingest/auth'
import { claimBotDispatchJobs } from '@/lib/cs/inquiry-bot-service'

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function POST(req: NextRequest) {
  const auth = await authenticateBotInquiryRequest(req, { write: true })
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE })
  }

  const body = (await req.json().catch(() => ({}))) as {
    marketplace?: unknown
    marketplaceId?: unknown
    marketplaces?: unknown
    limit?: unknown
    botId?: unknown
    claimedBy?: unknown
    leaseSeconds?: unknown
  } | null

  if (!body || typeof body !== 'object') {
    return NextResponse.json(
      { error: '유효하지 않은 JSON 본문입니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  if (body.limit !== undefined && (typeof body.limit !== 'number' || !Number.isFinite(body.limit) || body.limit < 1)) {
    return NextResponse.json(
      { error: 'limit는 1 이상의 숫자여야 합니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  if (
    body.leaseSeconds !== undefined
    && (typeof body.leaseSeconds !== 'number' || !Number.isFinite(body.leaseSeconds) || body.leaseSeconds < 1)
  ) {
    return NextResponse.json(
      { error: 'leaseSeconds는 1 이상의 숫자여야 합니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const marketplace =
    typeof body.marketplace === 'string'
      ? body.marketplace
      : typeof body.marketplaceId === 'string'
        ? body.marketplaceId
        : null
  const marketplaces = Array.isArray(body.marketplaces)
    ? body.marketplaces.filter((v): v is string => typeof v === 'string')
    : null
  const claimedBy =
    (typeof body.claimedBy === 'string' && body.claimedBy.trim())
    || (typeof body.botId === 'string' && body.botId.trim())
    || auth.context.botId
    || 'dispatch-bot'

  const result = await claimBotDispatchJobs({
    workspaceUserId: auth.context.workspaceUserId,
    marketplace,
    marketplaces,
    allowedMarketplaces: auth.context.allowedMarketplaces,
    limit: typeof body.limit === 'number' ? body.limit : 5,
    claimedBy,
    leaseSeconds: typeof body.leaseSeconds === 'number' ? body.leaseSeconds : 300,
  })

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code, ...(result.details ? { details: result.details } : {}) },
      { status: result.status, headers: NO_STORE },
    )
  }

  if (result.data.claimedCount > 0) {
    try {
      revalidatePath('/cs/inquiries')
    } catch {
      // Safe no-op outside Next.js request cache context.
    }
  }

  return NextResponse.json(result.data, { status: 200, headers: NO_STORE })
}
