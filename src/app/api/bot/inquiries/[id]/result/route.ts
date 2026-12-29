import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { authenticateBotInquiryRequest } from '@/lib/bot-ingest/auth'
import { reportBotDispatchResult } from '@/lib/cs/inquiry-bot-service'

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateBotInquiryRequest(req, { write: true })
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE })
  }

  const body = (await req.json().catch(() => null)) as {
    claimToken?: unknown
    status?: unknown
    botId?: unknown
    externalAnswerId?: unknown
    marketplaceReceiptId?: unknown
    externalAnsweredAt?: unknown
    answeredAt?: unknown
    errorCode?: unknown
    errorMessage?: unknown
    failureReason?: unknown
  } | null

  if (!body || typeof body !== 'object') {
    return NextResponse.json(
      { error: '유효하지 않은 JSON 본문입니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const status = body.status === 'completed' || body.status === 'failed' ? body.status : null
  if (!status) {
    return NextResponse.json(
      { error: "status는 'completed' 또는 'failed' 여야 합니다." },
      { status: 400, headers: NO_STORE },
    )
  }

  const claimToken = typeof body.claimToken === 'string' ? body.claimToken : ''
  const externalAnswerId =
    typeof body.externalAnswerId === 'string'
      ? body.externalAnswerId
      : typeof body.marketplaceReceiptId === 'string'
        ? body.marketplaceReceiptId
        : null
  const externalAnsweredAt =
    typeof body.externalAnsweredAt === 'string'
      ? body.externalAnsweredAt
      : typeof body.answeredAt === 'string'
        ? body.answeredAt
        : null
  const errorMessage =
    typeof body.errorMessage === 'string'
      ? body.errorMessage
      : typeof body.failureReason === 'string'
        ? body.failureReason
        : null
  const resolvedBotId =
    (typeof body.botId === 'string' && body.botId.trim())
    || auth.context.botId
    || 'dispatch-bot'

  const { id } = await params
  const result = await reportBotDispatchResult({
    workspaceUserId: auth.context.workspaceUserId,
    inquiryId: id,
    claimToken,
    status,
    botId: resolvedBotId,
    externalAnswerId,
    externalAnsweredAt,
    errorCode: typeof body.errorCode === 'string' ? body.errorCode : null,
    errorMessage,
    allowedMarketplaces: auth.context.allowedMarketplaces,
  })

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code, ...(result.details ? { details: result.details } : {}) },
      { status: result.status, headers: NO_STORE },
    )
  }

  if (!result.data.idempotent) {
    try {
      revalidatePath('/cs/inquiries')
      revalidatePath('/cs')
    } catch {
      // Safe no-op outside Next.js request cache context.
    }
  }

  return NextResponse.json(result.data, { status: 200, headers: NO_STORE })
}
