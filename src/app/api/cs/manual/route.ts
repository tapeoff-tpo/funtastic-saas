import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { isManualCsRegistrationPaused } from '@/lib/cs/manual-registration-config'
import { normalizeBotMarketplaceId } from '@/lib/bot-ingest/marketplaces'
import {
  extractInquiryChannelName,
  validateAndNormalizeInquirySourceUrl,
} from '@/lib/cs/kakaobiz'
import { db } from '@/lib/db'
import { claims, inquiries } from '@/lib/db/schema'
import {
  MAX_CLAIM_MEMO_LENGTH,
  validateAndNormalizeClaimImages,
} from '@/lib/orders/claim-attachments'

const INQUIRY_TYPES = ['product', 'callcenter', 'online'] as const
const INQUIRY_STATUSES = ['requested', 'completed'] as const
const CLAIM_TYPES = ['cancel', 'return', 'exchange'] as const
const CLAIM_STATUSES = ['requested', 'processing', 'completed', 'rejected', 'withdrawn'] as const

export async function POST(req: NextRequest) {
  if (isManualCsRegistrationPaused()) {
    return NextResponse.json(
      { error: '수기 등록이 일시 중지되었습니다.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  const { data: { user } } = await (await createClient()).auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'invalid JSON' }, { status: 400 })
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'invalid JSON' }, { status: 400 })
  }

  const source = body.source
  if (source !== 'inquiry' && source !== 'claim') {
    return NextResponse.json({ error: '유효하지 않은 등록 구분입니다.' }, { status: 400 })
  }

  try {
    await assertMenuEdit(source === 'inquiry' ? '/cs/inquiries' : '/orders/claims')
  } catch (err) {
    const message = err instanceof Error ? err.message : '이 메뉴의 수정 권한이 없습니다.'
    return NextResponse.json({ error: message }, { status: 403 })
  }

  const text = (key: string) => (typeof body[key] === 'string' ? (body[key] as string).trim() : '')
  const rawMarketplaceId = text('marketplaceId')
  const marketplaceId = normalizeBotMarketplaceId(rawMarketplaceId) ?? rawMarketplaceId
  const referenceId = text('referenceId')
  const orderNumber = text('orderNumber')
  const originalText = text('originalText')
  const type = text('type')
  const status = text('status')

  if (
    !marketplaceId || marketplaceId.length > 50 ||
    !referenceId || referenceId.length > 200 ||
    orderNumber.length > 255 ||
    (source === 'claim' && !orderNumber) ||
    !originalText || !type || !status
  ) {
    return NextResponse.json({ error: '모든 항목을 입력해주세요.' }, { status: 400 })
  }

  const userId = await getWorkspaceUserId(user.id)
  const now = new Date()

  if (
    source === 'inquiry' &&
    (INQUIRY_TYPES as readonly string[]).includes(type) &&
    (INQUIRY_STATUSES as readonly string[]).includes(status)
  ) {
    const validatedSourceUrl = validateAndNormalizeInquirySourceUrl(
      body.sourceUrl ?? body.source_url ?? body.chatUrl ?? null,
    )
    if (!validatedSourceUrl.ok) {
      return NextResponse.json({ error: validatedSourceUrl.error }, { status: 400 })
    }
    const channelName = extractInquiryChannelName({
      marketplaceId,
      rawData: {
        channelName: text('channelName') || undefined,
        subChannel: text('subChannel') || undefined,
        kakaoChannel: text('kakaoChannel') || undefined,
      },
      question: originalText,
      marketplaceInquiryId: referenceId,
    })

    const rows = await db
      .insert(inquiries)
      .values({
        userId,
        marketplaceId,
        marketplaceInquiryId: referenceId,
        marketplaceOrderId: orderNumber || null,
        inquiryType: type,
        question: originalText,
        answeredAt: status === 'completed' ? now : null,
        requestedAt: now,
        rawData: {
          source: 'manual',
          marketplaceOrderId: orderNumber || null,
          originalText,
          originalStatus: status,
          ...(channelName ? { channelName } : {}),
          ...(validatedSourceUrl.url ? { sourceUrl: validatedSourceUrl.url } : {}),
        },
      })
      .onConflictDoNothing()
      .returning({ id: inquiries.id })
    return rows.length
      ? NextResponse.json(rows[0], { status: 201 })
      : NextResponse.json({ error: '이미 등록된 원본번호입니다.' }, { status: 409 })
  }

  if (
    source === 'claim' &&
    (CLAIM_TYPES as readonly string[]).includes(type) &&
    (CLAIM_STATUSES as readonly string[]).includes(status)
  ) {
    const productName = text('productName').slice(0, 300)
    const optionName = text('optionName').slice(0, 300)
    const processingMemo = (text('processingMemo') || text('memo') || text('adminMemo')).slice(0, MAX_CLAIM_MEMO_LENGTH)
    const rawImagesInput = body.images ?? body.imageUrls ?? body.attachments
    const validatedImages = validateAndNormalizeClaimImages(rawImagesInput)
    if (!validatedImages.ok) {
      return NextResponse.json({ error: validatedImages.error }, { status: 400 })
    }

    const rows = await db
      .insert(claims)
      .values({
        userId,
        orderId: null,
        marketplaceId,
        marketplaceClaimId: referenceId,
        claimType: type as (typeof CLAIM_TYPES)[number],
        claimStatus: status as (typeof CLAIM_STATUSES)[number],
        reason: originalText,
        rawData: {
          source: 'manual-cs',
          marketplaceOrderId: orderNumber,
          originalText,
          originalStatus: status,
          ...(productName ? { productName } : {}),
          ...(optionName ? { optionName } : {}),
          ...(processingMemo ? { processingMemo } : {}),
          ...(validatedImages.urls.length > 0 ? { images: validatedImages.urls } : { images: [] }),
        },
        requestedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: claims.id })
    return rows.length
      ? NextResponse.json(rows[0], { status: 201 })
      : NextResponse.json({ error: '이미 등록된 원본번호입니다.' }, { status: 409 })
  }

  return NextResponse.json({ error: '유효하지 않은 유형 또는 상태입니다.' }, { status: 400 })
}
