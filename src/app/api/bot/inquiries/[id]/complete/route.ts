import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { authenticateBotInquiryRequest } from '@/lib/bot-ingest/auth'
import { completeInquiryExternally } from '@/lib/cs/inquiry-bot-service'

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateBotInquiryRequest(req, { write: true })
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE })
  }

  const body = (await req.json().catch(() => ({}))) as {
    answeredAt?: unknown
    externalAnsweredAt?: unknown
    answer?: unknown
    answerText?: unknown
    externalAnswerId?: unknown
    marketplaceReceiptId?: unknown
    note?: unknown
    botId?: unknown
  } | null

  if (!body || typeof body !== 'object') {
    return NextResponse.json(
      { error: '유효하지 않은 JSON 본문입니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const answeredAt =
    typeof body.answeredAt === 'string'
      ? body.answeredAt
      : typeof body.externalAnsweredAt === 'string'
        ? body.externalAnsweredAt
        : null
  const answer =
    typeof body.answer === 'string'
      ? body.answer
      : typeof body.answerText === 'string'
        ? body.answerText
        : null
  const externalAnswerId =
    typeof body.externalAnswerId === 'string'
      ? body.externalAnswerId
      : typeof body.marketplaceReceiptId === 'string'
        ? body.marketplaceReceiptId
        : null
  const resolvedBotId =
    (typeof body.botId === 'string' && body.botId.trim())
    || auth.context.botId
    || 'bot'

  const { id } = await params
  const result = await completeInquiryExternally({
    workspaceUserId: auth.context.workspaceUserId,
    inquiryId: id,
    botId: resolvedBotId,
    answeredAt,
    answer,
    externalAnswerId,
    note: typeof body.note === 'string' ? body.note : null,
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
