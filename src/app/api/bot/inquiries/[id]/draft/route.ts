import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { authenticateBotInquiryRequest } from '@/lib/bot-ingest/auth'
import { saveBotInquiryDraft } from '@/lib/cs/inquiry-bot-service'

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
    draftText?: unknown
    text?: unknown
    needsHumanReview?: unknown
    reviewReason?: unknown
    botId?: unknown
    expectedDraftVersion?: unknown
    overwriteBotDraft?: unknown
  } | null

  if (!body || typeof body !== 'object') {
    return NextResponse.json(
      { error: '유효하지 않은 JSON 본문입니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const rawText = typeof body.draftText === 'string'
    ? body.draftText
    : typeof body.text === 'string'
      ? body.text
      : ''

  if (
    body.expectedDraftVersion !== undefined
    && (typeof body.expectedDraftVersion !== 'number'
      || !Number.isInteger(body.expectedDraftVersion)
      || body.expectedDraftVersion < 0)
  ) {
    return NextResponse.json(
      { error: 'expectedDraftVersion은 0 이상의 정수여야 합니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const resolvedBotId =
    (typeof body.botId === 'string' && body.botId.trim())
    || auth.context.botId
    || 'reply-bot'

  const { id } = await params
  const result = await saveBotInquiryDraft({
    workspaceUserId: auth.context.workspaceUserId,
    inquiryId: id,
    draftText: rawText,
    needsHumanReview: Boolean(body.needsHumanReview),
    reviewReason: typeof body.reviewReason === 'string' ? body.reviewReason : null,
    botId: resolvedBotId,
    expectedDraftVersion: body.expectedDraftVersion as number | undefined,
    overwriteBotDraft: Boolean(body.overwriteBotDraft),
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
    } catch {
      // Safe no-op outside Next.js request cache context (e.g., direct unit tests).
    }
  }

  return NextResponse.json(result.data, { status: 200, headers: NO_STORE })
}
