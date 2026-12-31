import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import { authenticateBotIngestRequest } from './auth'
import { listSupportedBotMarketplaces } from './marketplaces'
import {
  detectEntityTypeFromRaw,
  parseBotIngestRequest,
  type BotEntityType,
} from './normalize'
import { runBotIngest } from './service'

export async function handleBotIngestGet(req: NextRequest) {
  const auth = await authenticateBotIngestRequest(req, {
    dryRun: true,
    entityTypes: new Set(),
  })
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error },
      { status: auth.status, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  return NextResponse.json(
    {
      endpoints: {
        unified: 'POST /api/bot/ingest',
        orders: 'POST /api/bot/ingest/orders',
        claims: 'POST /api/bot/ingest/claims',
        inquiries: 'POST /api/bot/ingest/inquiries',
      },
      auth: {
        botHeaders: ['Authorization: Bearer <BOT_INGEST_API_TOKEN>', 'X-Bot-Token: <token>'],
        optionalHeaders: ['X-Bot-Id: <bot-name>'],
        sessionAuth: 'funtastic_session cookie (menu permissions apply)',
      },
      dryRunModes: ['body.dryRun=true', 'query ?dryRun=true'],
      duplicateKeys: {
        order: '(marketplaceId, marketplaceOrderId), including split copies',
        claim: '(marketplaceId, marketplaceClaimId)',
        inquiry: '(workspaceUserId, marketplaceId, marketplaceInquiryId)',
      },
      supportedMarketplaces: listSupportedBotMarketplaces(),
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } },
  )
}

export async function handleBotIngestPost(
  req: NextRequest,
  options: { defaultEntityType?: BotEntityType } = {},
) {
  let rawBody: unknown
  try {
    rawBody = await req.json()
  } catch {
    return NextResponse.json(
      { error: '유효하지 않은 JSON 본문입니다.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  const queryDryRun = req.nextUrl.searchParams.get('dryRun')?.trim().toLowerCase()
  const defaultDryRun = queryDryRun === 'true' || queryDryRun === '1'

  const parsed = parseBotIngestRequest(rawBody, {
    defaultDryRun,
    defaultEntityType: options.defaultEntityType,
  })
  if (!parsed.ok) {
    return NextResponse.json(
      {
        error: '입력 JSON 스키마 검증에 실패했습니다.',
        issues: parsed.issues,
      },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  const { dryRun, botId: bodyBotId, entries } = parsed.data
  const entityTypes = new Set<BotEntityType>()
  for (const entry of entries) {
    const detected = detectEntityTypeFromRaw(entry.raw, entry.hintedEntityType)
    if (detected) entityTypes.add(detected)
  }

  const auth = await authenticateBotIngestRequest(req, { dryRun, entityTypes })
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error },
      { status: auth.status, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  try {
    const report = await runBotIngest({
      userId: auth.context.workspaceUserId,
      dryRun,
      botId: bodyBotId ?? auth.context.botId,
      entries,
      allowedMarketplaces: auth.context.allowedMarketplaces,
    })

    if (!dryRun && (report.summary.inserted > 0 || report.summary.updated > 0)) {
      if (
        report.summary.byEntity.order.inserted > 0
        || report.summary.byEntity.order.updated > 0
      ) {
        revalidatePath('/orders')
        revalidatePath('/shipping/scan')
        revalidateTag('orders', 'max')
      }
      if (
        report.summary.byEntity.claim.inserted > 0
        || report.summary.byEntity.claim.updated > 0
      ) {
        revalidatePath('/orders/claims')
        revalidatePath('/orders')
        revalidatePath('/shipping/scan')
        revalidatePath('/cs')
        revalidateTag('orders', 'max')
      }
      if (
        report.summary.byEntity.inquiry.inserted > 0
        || report.summary.byEntity.inquiry.updated > 0
      ) {
        revalidatePath('/cs/inquiries')
        revalidatePath('/cs')
      }
    }

    return NextResponse.json(report, {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    })
  } catch {
    return NextResponse.json(
      { error: '봇 데이터 등록 처리 중 오류가 발생했습니다.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}
