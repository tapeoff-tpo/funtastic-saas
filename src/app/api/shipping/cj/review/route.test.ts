import { beforeEach, expect, it, vi } from 'vitest'
const auth = vi.hoisted(() => ({ getUser: vi.fn(), access: vi.fn() }))
vi.mock('@/lib/auth/server', () => ({ createClient: async () => ({ auth }) }))
vi.mock('@/lib/auth/menu-access', () => ({ assertMenuAccess: auth.access }))
import { POST } from './route'
beforeEach(() => { auth.getUser.mockReset(); auth.access.mockReset() })
it('blocks anonymous requests', async () => {
  auth.getUser.mockResolvedValue({ data: { user: null } })
  expect((await POST()).status).toBe(401)
})
it('blocks authenticated generation until dependencies are safe', async () => {
  auth.getUser.mockResolvedValue({ data: { user: { id: 'synthetic' } } })
  const response = await POST()
  expect(response.status).toBe(409)
  expect((await response.json()).error).toContain('아직 사용할 수 없습니다')
})

it('denies an authenticated user without order access', async () => {
  auth.getUser.mockResolvedValue({ data: { user: { id: 'synthetic' } } })
  auth.access.mockRejectedValue(new Error('denied'))
  expect((await POST()).status).toBe(403)
})
