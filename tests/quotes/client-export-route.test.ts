import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(), getWorkspaceUserId: vi.fn(), assertMenuAccess: vi.fn(),
  listQuoteClientsForExport: vi.fn(), exportClientsToExcel: vi.fn(),
}))
vi.mock('@/lib/auth/server', () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser } }) }))
vi.mock('@/lib/admin-accounts/queries', () => ({ getWorkspaceUserId: mocks.getWorkspaceUserId }))
vi.mock('@/lib/auth/menu-access', () => ({ assertMenuAccess: mocks.assertMenuAccess }))
vi.mock('@/lib/quotes/store', () => ({ listQuoteClientsForExport: mocks.listQuoteClientsForExport }))
vi.mock('@/lib/quotes/client-export', () => ({ exportClientsToExcel: mocks.exportClientsToExcel, clientExportFilename: () => '거래처정보_20261203.xlsx' }))

import { GET } from '@/app/api/purchasing/quotes/clients/export/route'

describe('client Excel download route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'staff-user' } }, error: null })
    mocks.getWorkspaceUserId.mockResolvedValue('shared-owner')
    mocks.listQuoteClientsForExport.mockResolvedValue([{ id: 'matching-client' }])
    mocks.exportClientsToExcel.mockResolvedValue(new Uint8Array([80, 75, 3, 4]))
  })

  it('exports the entire group and search result under the shared workspace, without page limits', async () => {
    const response = await GET(new NextRequest('http://localhost/api/purchasing/quotes/clients/export?group=B2C%20%EC%82%AC%EC%9D%B4%ED%8A%B8&search=member&page=2&pageSize=30'))
    expect(response.status).toBe(200)
    expect(mocks.assertMenuAccess).toHaveBeenCalledWith('/operations/clients')
    expect(mocks.getWorkspaceUserId).toHaveBeenCalledWith('staff-user')
    expect(mocks.listQuoteClientsForExport).toHaveBeenCalledWith('shared-owner', { group: 'B2C 사이트', search: 'member' })
    expect(mocks.exportClientsToExcel).toHaveBeenCalledWith([{ id: 'matching-client' }])
    expect(response.headers.get('Content-Type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(decodeURIComponent(response.headers.get('Content-Disposition') ?? '')).toContain('거래처정보_20261203.xlsx')
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([80, 75, 3, 4]))
  })

  it('distinguishes an empty group from the all-group export', async () => {
    await GET(new NextRequest('http://localhost/api/purchasing/quotes/clients/export?group='))
    expect(mocks.listQuoteClientsForExport).toHaveBeenLastCalledWith('shared-owner', { group: '', search: null })
    await GET(new NextRequest('http://localhost/api/purchasing/quotes/clients/export'))
    expect(mocks.listQuoteClientsForExport).toHaveBeenLastCalledWith('shared-owner', { group: undefined, search: null })
  })

  it('does not read or generate a workbook when authentication is missing', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null })
    const response = await GET(new NextRequest('http://localhost/api/purchasing/quotes/clients/export'))
    expect(response.status).toBe(401)
    expect(mocks.getWorkspaceUserId).not.toHaveBeenCalled()
    expect(mocks.listQuoteClientsForExport).not.toHaveBeenCalled()
    expect(mocks.exportClientsToExcel).not.toHaveBeenCalled()
  })
})
