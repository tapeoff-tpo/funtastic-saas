import { NextRequest, NextResponse } from 'next/server'
import { and, eq, sql } from 'drizzle-orm'
import { createClient } from '@/lib/auth/server'
import { assertMenuAccess, assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getInquiryDraftDetails } from '@/lib/cs/queries'
import { db } from '@/lib/db'
import { inquiries } from '@/lib/db/schema'

async function identity(edit: boolean): Promise<
  | { ok: false; error: NextResponse }
  | { ok: true; user: { id: string }; workspace: string }
> {
  const { data: { user } } = await (await createClient()).auth.getUser()
  if (!user) return { ok: false, error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  try {
    if (edit) await assertMenuEdit('/cs/inquiries')
    else await assertMenuAccess('/cs/inquiries')
  } catch (err) {
    const message = err instanceof Error ? err.message : '이 메뉴의 권한이 없습니다.'
    return { ok: false, error: NextResponse.json({ error: message }, { status: 403 }) }
  }
  return { ok: true, user, workspace: await getWorkspaceUserId(user.id) }
}

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await identity(false)
  if (!auth.ok) return auth.error
  const { id } = await params
  const details = await getInquiryDraftDetails(auth.workspace, id)
  if (!details) return NextResponse.json({ error: '문의를 찾을 수 없습니다.' }, { status: 404 })
  return NextResponse.json(details)
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await identity(true)
  if (!auth.ok) return auth.error
  const body = (await req.json().catch(() => null)) as {
    text?: unknown
    revision?: unknown
    action?: unknown
  } | null
  const text = typeof body?.text === 'string' ? body.text.trim() : ''
  const revision = typeof body?.revision === 'string' ? body.revision : ''
  if (!text || text.length > 10000 || !['save', 'approve'].includes(String(body?.action))) {
    return NextResponse.json({ error: '초안과 작업을 확인해주세요.' }, { status: 400 })
  }
  if (body?.action === 'approve' && /\[확인 필요[^\]]*\]/.test(text)) {
    return NextResponse.json({ error: '확인 필요 항목을 작성한 뒤 승인해주세요.' }, { status: 400 })
  }
  const { id } = await params
  const nextRevision = crypto.randomUUID()
  const draft = {
    text,
    revision: nextRevision,
    status: body?.action === 'approve' ? 'approved' : 'draft',
    updatedAt: new Date().toISOString(),
    updatedBy: auth.user.id,
  }
  const condition = revision
    ? sql`COALESCE(${inquiries.rawData}, '{}'::jsonb)->'_csDraft'->>'revision' = ${revision}`
    : sql`NOT (COALESCE(${inquiries.rawData}, '{}'::jsonb) ? '_csDraft')`
  // Approval is bound to the exact saved text; an edited or stale draft must be saved first.
  const approvalCondition =
    body?.action === 'approve'
      ? sql`COALESCE(${inquiries.rawData}, '{}'::jsonb)->'_csDraft'->>'text' = ${text}`
      : sql`true`
  const rows = await db
    .update(inquiries)
    .set({
      rawData: sql`jsonb_set(COALESCE(${inquiries.rawData}, '{}'::jsonb), '{_csDraft}', ${JSON.stringify(draft)}::jsonb, true)`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(inquiries.id, id),
        eq(inquiries.userId, auth.workspace),
        sql`${inquiries.answeredAt} IS NULL`,
        condition,
        approvalCondition,
      ),
    )
    .returning({ id: inquiries.id })
  if (!rows.length) {
    return NextResponse.json(
      { error: '초안이 변경되었거나 이미 답변된 문의입니다. 다시 불러와 확인해주세요.' },
      { status: 409 },
    )
  }
  return NextResponse.json({ draft })
}
