import { NextRequest, NextResponse } from 'next/server'
import { and, eq, sql } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/auth/server'
import { assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { db } from '@/lib/db'
import { inquiries, userProfiles } from '@/lib/db/schema'
import {
  extractInquiryAttachments,
  type InquiryMediaType,
} from '@/lib/cs/inquiry-attachments'
import {
  buildInquiryDetailUrl,
  notifyOrcaInquiryMediaShareRequested,
} from '@/lib/cs/orca-inquiry-media-webhook'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }

async function resolveRequesterLabel(userId: string, fallbackEmail?: string | null): Promise<string> {
  try {
    const [profile] = await db
      .select({ displayName: userProfiles.displayName, email: userProfiles.email })
      .from(userProfiles)
      .where(eq(userProfiles.id, userId))
      .limit(1)
    if (profile?.displayName?.trim()) return profile.displayName.trim()
    if (profile?.email?.trim()) return profile.email.trim()
  } catch {
    // Fallback for minimal schemas
  }
  return fallbackEmail?.trim() || 'CS 담당자'
}

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: '로그인이 필요합니다.' }, { status: 401, headers: NO_STORE })
  }

  try {
    await assertMenuEdit('/cs/inquiries')
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '문의 메뉴 수정 권한이 없습니다.' },
      { status: 403, headers: NO_STORE },
    )
  }

  const { id } = await params
  const workspaceUserId = await getWorkspaceUserId(user.id)

  const [row] = await db
    .select({
      id: inquiries.id,
      marketplaceId: inquiries.marketplaceId,
      marketplaceInquiryId: inquiries.marketplaceInquiryId,
      question: inquiries.question,
      rawData: inquiries.rawData,
    })
    .from(inquiries)
    .where(and(eq(inquiries.id, id), eq(inquiries.userId, workspaceUserId)))
    .limit(1)

  if (!row) {
    return NextResponse.json({ error: '문의를 찾을 수 없습니다.' }, { status: 404, headers: NO_STORE })
  }

  const attachments = extractInquiryAttachments(row.rawData, row.question)
  if (attachments.length === 0) {
    return NextResponse.json(
      { error: '공유할 첨부 사진·영상이 없는 문의입니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const mediaTypes = Array.from(new Set<InquiryMediaType>(attachments.map((a) => a.type)))
  const now = new Date()
  const requestedAt = now.toISOString()
  const requestedBy = await resolveRequesterLabel(user.id, user.email)

  const webhookSent = await notifyOrcaInquiryMediaShareRequested({
    event: 'inquiry.media_share_requested',
    inquiryId: row.id,
    marketplaceId: row.marketplaceId,
    externalId: row.marketplaceInquiryId,
    mediaCount: attachments.length,
    mediaTypes,
    detailUrl: buildInquiryDetailUrl(row.id),
    requestedBy,
    requestedAt,
  })

  const rawPatch = {
    mediaShareRequestedAt: requestedAt,
    mediaShareRequestedBy: requestedBy,
    mediaShareWebhookSent: webhookSent,
  }

  await db
    .update(inquiries)
    .set({
      rawData: sql`COALESCE(${inquiries.rawData}, '{}'::jsonb) || ${JSON.stringify(rawPatch)}::jsonb`,
      updatedAt: now,
    })
    .where(and(eq(inquiries.id, row.id), eq(inquiries.userId, workspaceUserId)))

  revalidatePath('/cs/inquiries')

  return NextResponse.json(
    {
      ok: true,
      inquiryId: row.id,
      webhookSent,
      mediaShareRequestedAt: requestedAt,
      mediaShareRequestedBy: requestedBy,
      mediaCount: attachments.length,
      mediaTypes,
      message: webhookSent
        ? '종석 과장님(피클/오카)께 사진·영상 확인 공유 요청을 전송했습니다.'
        : '공유 요청 시각을 기록했습니다. (ORCA_INQUIRY_WEBHOOK_URL 미설정 또는 응답 대기 초과)',
    },
    { status: 200, headers: NO_STORE },
  )
}
