import { NextRequest, NextResponse } from 'next/server'
import { and, eq, sql } from 'drizzle-orm'
import { createClient } from '@/lib/auth/server'
import { assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { db } from '@/lib/db'
import { claims } from '@/lib/db/schema'
import { parseClaimWorkflow } from '@/lib/cs/claim-workflow'

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { data: { user } } = await (await createClient()).auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    await assertMenuEdit('/orders/claims')
  } catch (err) {
    const message = err instanceof Error ? err.message : '이 메뉴의 수정 권한이 없습니다.'
    return NextResponse.json({ error: message }, { status: 403 })
  }
  const workspace = await getWorkspaceUserId(user.id)
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const values = parseClaimWorkflow(body)
  if (!values) {
    return NextResponse.json({ error: '처리 단계와 결과 확인 근거를 확인해주세요.' }, { status: 400 })
  }
  const revision = typeof body?.revision === 'string' ? body.revision : ''
  const condition = revision
    ? sql`COALESCE(${claims.rawData}, '{}'::jsonb)->'_csWorkflow'->>'revision' = ${revision}`
    : sql`NOT (COALESCE(${claims.rawData}, '{}'::jsonb) ? '_csWorkflow')`
  const workflow = {
    ...values,
    revision: crypto.randomUUID(),
    updatedBy: user.id,
    updatedAt: new Date().toISOString(),
  }
  const { id } = await params
  const rows = await db
    .update(claims)
    .set({
      rawData: sql`jsonb_set(COALESCE(${claims.rawData}, '{}'::jsonb), '{_csWorkflow}', ${JSON.stringify(workflow)}::jsonb, true)`,
      updatedAt: new Date(),
    })
    .where(and(eq(claims.id, id), eq(claims.userId, workspace), condition))
    .returning({ id: claims.id })
  if (!rows.length) {
    return NextResponse.json(
      { error: '다른 사용자가 변경했거나 클레임을 찾을 수 없습니다. 새로고침 후 확인하세요.' },
      { status: 409 },
    )
  }
  return NextResponse.json({ workflow })
}
