import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  assertMenuAccess: vi.fn(),
  getWorkspaceUserId: vi.fn(),
  parse: vi.fn(),
  snapshot: vi.fn(),
  save: vi.fn(),
  revalidatePath: vi.fn(),
}))

vi.mock('@/lib/auth/server', () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser } }) }))
vi.mock('@/lib/auth/menu-access', () => ({ assertMenuAccess: mocks.assertMenuAccess }))
vi.mock('@/lib/admin-accounts/queries', () => ({ getWorkspaceUserId: mocks.getWorkspaceUserId }))
vi.mock('@/lib/analytics/short-meeting-upload-parser', () => ({ parseShortMeetingWorkbook: mocks.parse }))
vi.mock('@/lib/analytics/short-meeting', () => ({ buildShortMeetingSnapshot: mocks.snapshot }))
vi.mock('@/lib/db', () => ({ db: {} }))
vi.mock('@/lib/analytics/short-meeting-uploads', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/analytics/short-meeting-uploads')>(),
  saveShortMeetingUpload: mocks.save,
}))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))

import { POST } from './route'
import { ExcelWorkbookPasswordInvalidError, ExcelWorkbookPasswordRequiredError } from '@/lib/orders/excel-workbook-buffer'
import { DuplicateShortMeetingRoundFileError } from '@/lib/analytics/short-meeting-uploads'

const parsed = {
  rowCount: 2, productCount: 1, totalQuantity: 5, warnings: ['3행: 제외'],
  items: [{ sku: '123-0001', productName: '상품', optionName: '옵션', quantity: 5 }],
  rawData: { headers: ['주문자명', '상품코드'], rows: [{ rowNumber: 2, cells: ['가상 주문자', '123-0001'], excludedReason: null }] },
}
const snapshot = { rows: [], sheetStatus: 'available', summary: { productCount: 1, todayOutbound: 5, outOfStockCount: 0, riskCount: 0 }, capturedAt: '2026-11-12T02:00:00Z' }

function request(action = 'preview', meetingDate = '2026-11-12', filePassword?: string, round: string | null = '1') {
  const file = new File(['test'], '주문서.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  // jsdom's File does not implement arrayBuffer.
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new Uint8Array([1, 2, 3]).buffer })
  const values: Record<string, unknown> = { file, action, meetingDate, filePassword, round }
  return { formData: async () => ({ get: (key: string) => values[key] ?? null }) } as never
}

describe('POST /api/analytics/short-meeting/upload', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'actor' } }, error: null })
    mocks.assertMenuAccess.mockResolvedValue(undefined)
    mocks.getWorkspaceUserId.mockResolvedValue('workspace')
    mocks.parse.mockResolvedValue(parsed)
    mocks.save.mockResolvedValue(undefined)
    mocks.snapshot.mockResolvedValue(snapshot)
  })

  it('rejects unauthenticated users before processing', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null })
    const response = await POST(request())
    expect(response.status).toBe(401)
    expect(mocks.assertMenuAccess).not.toHaveBeenCalled()
    expect(mocks.parse).not.toHaveBeenCalled()
    expect(mocks.save).not.toHaveBeenCalled()
  })

  it('rejects users without access to the short meeting menu', async () => {
    mocks.assertMenuAccess.mockRejectedValue(new Error('denied'))
    const response = await POST(request())
    expect(response.status).toBe(403)
    expect(mocks.assertMenuAccess).toHaveBeenCalledWith('/analytics/short-meeting')
    expect(mocks.parse).not.toHaveBeenCalled()
    expect(mocks.save).not.toHaveBeenCalled()
  })

  it('previews parsed totals and warnings without saving or changing the workspace', async () => {
    const response = await POST(request('preview'))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({ success: true, meetingDate: '2026-11-12', rowCount: 2, totalQuantity: 5, warnings: parsed.warnings, preview: parsed.items })
    expect(body).not.toHaveProperty('rawData')
    expect(JSON.stringify(body)).not.toContain('가상 주문자')
    expect(mocks.parse).toHaveBeenCalledWith(Buffer.from([1, 2, 3]), undefined)
    expect(mocks.save).not.toHaveBeenCalled()
    expect(mocks.getWorkspaceUserId).not.toHaveBeenCalled()
    expect(mocks.revalidatePath).not.toHaveBeenCalled()
  })

  it('saves the applied snapshot under the shared workspace and refreshes the page', async () => {
    const response = await POST(request('apply'))
    expect(response.status).toBe(200)
    expect(mocks.getWorkspaceUserId).toHaveBeenCalledWith('actor')
    expect(mocks.save).toHaveBeenCalledWith({
      userId: 'workspace', actorId: 'actor', meetingDate: '2026-11-12', fileName: '주문서.xlsx',
      round: 1, snapshot, buffer: Buffer.from([1, 2, 3]), rowCount: 2, items: parsed.items, rawData: parsed.rawData,
    })
    expect(mocks.snapshot).toHaveBeenCalledWith('workspace', '2026-11-12', parsed.items)
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/analytics/short-meeting')
  })

  it('saves the second round separately', async () => {
    const response = await POST(request('apply', '2026-11-12', undefined, '2'))
    expect(response.status).toBe(200)
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ round: 2, snapshot }))
  })

  it.each([null, '', 'legacy', 'total', '3'])('rejects an invalid or missing round %s without parsing', async (round) => {
    const response = await POST(request('apply', '2026-11-12', undefined, round))
    expect(response.status).toBe(400)
    expect(mocks.parse).not.toHaveBeenCalled()
    expect(mocks.save).not.toHaveBeenCalled()
  })

  it('does not save any part of a round if the meeting snapshot cannot be built', async () => {
    mocks.snapshot.mockRejectedValue(new Error('database failure'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const response = await POST(request('apply'))
      expect(response.status).toBe(500)
      expect(mocks.save).not.toHaveBeenCalled()
    } finally { log.mockRestore() }
  })

  it('reports an identical file already applied to the other round', async () => {
    mocks.save.mockRejectedValue(new DuplicateShortMeetingRoundFileError())
    const response = await POST(request('apply', '2026-11-12', undefined, '2'))
    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ error: expect.stringContaining('이미 반영된') })
    expect(mocks.revalidatePath).not.toHaveBeenCalled()
  })

  it.each(['2026-02-30', '2026-13-01', '2026-11-1', ''])('rejects invalid date %s before parsing', async (date) => {
    const response = await POST(request('apply', date))
    expect(response.status).toBe(400)
    expect(mocks.parse).not.toHaveBeenCalled()
    expect(mocks.save).not.toHaveBeenCalled()
  })

  it('does not save a workbook the parser rejects', async () => {
    mocks.parse.mockRejectedValue(new Error('필수 열 누락'))
    const response = await POST(request('apply'))
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toEqual({ error: '필수 열 누락' })
    expect(mocks.save).not.toHaveBeenCalled()
  })

  it.each([
    [new ExcelWorkbookPasswordRequiredError(), 'excel_password_required'],
    [new ExcelWorkbookPasswordInvalidError(), 'excel_password_invalid'],
  ])('returns a distinct password error without saving', async (error, code) => {
    mocks.parse.mockRejectedValue(error)
    const response = await POST(request('apply', '2026-11-12', 'wrong'))
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ code, error: error.message })
    expect(mocks.save).not.toHaveBeenCalled()
  })

  it.each(['preview', 'apply'])('passes the password only to the parser for %s', async (action) => {
    const response = await POST(request(action, '2026-11-12', ' secret '))
    expect(response.status).toBe(200)
    expect(mocks.parse).toHaveBeenCalledWith(Buffer.from([1, 2, 3]), ' secret ')
    if (action === 'apply') {
      expect(mocks.save).toHaveBeenCalledOnce()
      expect(mocks.save.mock.calls[0][0]).not.toHaveProperty('filePassword')
      expect(mocks.save.mock.calls[0][0]).not.toHaveProperty('password')
    } else expect(mocks.save).not.toHaveBeenCalled()
  })
})
