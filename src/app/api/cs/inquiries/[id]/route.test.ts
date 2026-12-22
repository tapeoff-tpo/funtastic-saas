import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { PgDialect } from 'drizzle-orm/pg-core'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  edit: vi.fn(),
  update: vi.fn(),
  set: vi.fn(),
  where: vi.fn(),
  returning: vi.fn(),
}))
vi.mock('@/lib/auth/server', () => ({ createClient: async () => ({ auth: { getUser: mocks.auth } }) }))
vi.mock('@/lib/auth/menu-access', () => ({ assertMenuAccess: vi.fn(), assertMenuEdit: mocks.edit }))
vi.mock('@/lib/admin-accounts/queries', () => ({ getWorkspaceUserId: async () => '00000000-0000-0000-0000-000000000001' }))
vi.mock('@/lib/db', () => ({ db: { update: mocks.update } }))

import { POST } from './route'

const params = Promise.resolve({ id: '00000000-0000-0000-0000-000000000002' })
function request(body: object) {
  return new NextRequest('http://localhost/api/cs/inquiries/id', { method: 'POST', body: JSON.stringify(body) })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ data: { user: { id: 'actor' } } })
  mocks.edit.mockResolvedValue(undefined)
  mocks.update.mockReturnValue({ set: mocks.set })
  mocks.set.mockReturnValue({ where: mocks.where })
  mocks.where.mockReturnValue({ returning: mocks.returning })
  mocks.returning.mockResolvedValue([{ id: 'id' }])
})

describe('inquiry draft', () => {
  it('requires authentication and edit permission', async () => {
    mocks.auth.mockResolvedValueOnce({ data: { user: null } })
    expect((await POST(request({ action: 'save', text: '답변' }), { params })).status).toBe(401)
    expect(mocks.update).not.toHaveBeenCalled()

    mocks.edit.mockRejectedValueOnce(new Error('이 메뉴의 수정 권한이 없습니다.'))
    expect((await POST(request({ action: 'save', text: '답변' }), { params })).status).toBe(403)
    expect(mocks.update).not.toHaveBeenCalled()

    await POST(request({ action: 'save', text: '답변' }), { params })
    expect(mocks.edit).toHaveBeenCalledWith('/cs/inquiries')
  })

  it('saves with workspace, unanswered and revision guards', async () => {
    expect((await POST(request({ action: 'save', text: '답변', revision: 'old' }), { params })).status).toBe(200)
    const query = new PgDialect().sqlToQuery(mocks.where.mock.calls[0][0])
    expect(query.sql).toContain('"inquiries"."user_id"')
    expect(query.sql).toContain('"inquiries"."answered_at" IS NULL')
    expect(query.params).toContain('old')
  })

  it('binds approval to the saved text and reports stale writes', async () => {
    mocks.returning.mockResolvedValueOnce([])
    expect((await POST(request({ action: 'approve', text: '변경된 답변', revision: 'old' }), { params })).status).toBe(409)
    const query = new PgDialect().sqlToQuery(mocks.where.mock.calls[0][0])
    expect(query.params).toContain('변경된 답변')
    expect(query.params).toContain('old')
  })

  it('rejects empty drafts, placeholders on approve, and invalid actions', async () => {
    expect((await POST(request({ action: 'approve', text: '  ' }), { params })).status).toBe(400)
    expect((await POST(request({ action: 'approve', text: '안내 [확인 필요: 배송일]' }), { params })).status).toBe(400)
    expect((await POST(request({ action: 'publish', text: '답변' }), { params })).status).toBe(400)
    expect(mocks.update).not.toHaveBeenCalled()
  })
})
