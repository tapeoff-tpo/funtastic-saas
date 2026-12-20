import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { db } from '@/lib/db'
import { claims, inquiries } from '@/lib/db/schema'

export async function POST(req: NextRequest) {
  const { data: { user } } = await (await createClient()).auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  let body: Record<string, unknown>
  try { body = await req.json() } catch { return NextResponse.json({ error: 'invalid JSON' }, { status: 400 }) }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: 'invalid JSON' }, { status: 400 })
  const source = body.source
  await assertMenuEdit(source === 'inquiry' ? '/cs/inquiries' : '/orders/claims')
  const text = (key: string) => typeof body[key] === 'string' ? (body[key] as string).trim() : ''
  const marketplaceId = text('marketplaceId')
  const referenceId = text('referenceId')
  const orderNumber = text('orderNumber')
  const originalText = text('originalText')
  const type = text('type')
  const status = text('status')
  if (!marketplaceId || marketplaceId.length > 50 || !referenceId || referenceId.length > 200 || !orderNumber || orderNumber.length > 255 || !originalText || !type || !status) {
    return NextResponse.json({ error: '모든 항목을 입력해주세요.' }, { status: 400 })
  }
  const userId = await getWorkspaceUserId(user.id)
  const now = new Date()
  if (source === 'inquiry' && ['product', 'callcenter', 'online'].includes(type) && ['requested', 'completed'].includes(status)) {
    const rows = await db.insert(inquiries).values({ userId, marketplaceId, marketplaceInquiryId: referenceId, marketplaceOrderId: orderNumber, inquiryType: type, question: originalText, answeredAt: status === 'completed' ? now : null, requestedAt: now, rawData: { source: 'manual', originalText, originalStatus: status } }).onConflictDoNothing().returning({ id: inquiries.id })
    return rows.length ? NextResponse.json(rows[0], { status: 201 }) : NextResponse.json({ error: '이미 등록된 원본번호입니다.' }, { status: 409 })
  }
  if (source === 'claim' && ['cancel', 'return', 'exchange'].includes(type) && ['requested', 'processing', 'completed', 'rejected', 'withdrawn'].includes(status)) {
    const rows = await db.insert(claims).values({ userId, orderId: null, marketplaceId, marketplaceClaimId: referenceId, claimType: type as 'cancel' | 'return' | 'exchange', claimStatus: status as 'requested' | 'processing' | 'completed' | 'rejected' | 'withdrawn', reason: originalText, rawData: { source: 'manual-cs', marketplaceOrderId: orderNumber, originalText, originalStatus: status }, requestedAt: now }).onConflictDoNothing().returning({ id: claims.id })
    return rows.length ? NextResponse.json(rows[0], { status: 201 }) : NextResponse.json({ error: '이미 등록된 원본번호입니다.' }, { status: 409 })
  }
  return NextResponse.json({ error: '유효하지 않은 유형 또는 상태입니다.' }, { status: 400 })
}
