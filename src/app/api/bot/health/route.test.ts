import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  getUserMenuAccess: vi.fn(),
  fetchDatabaseStorageHealth: vi.fn(),
  fetchTopDatabaseTables: vi.fn(),
}))

vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({ auth: { getUser: mocks.getUser } }),
}))
vi.mock('@/lib/auth/menu-access', () => ({
  getUserMenuAccess: mocks.getUserMenuAccess,
}))
vi.mock('@/lib/db/storage-health', () => ({
  fetchDatabaseStorageHealth: mocks.fetchDatabaseStorageHealth,
  fetchTopDatabaseTables: mocks.fetchTopDatabaseTables,
}))

import { GET } from './route'

const originalBotToken = process.env.BOT_INGEST_API_TOKEN

describe('GET /api/bot/health', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.BOT_INGEST_API_TOKEN = 'test-health-bot-token'
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null })
    mocks.getUserMenuAccess.mockResolvedValue(null)
    mocks.fetchDatabaseStorageHealth.mockResolvedValue({
      usedBytes: 327923391,
      usedMb: 312.73,
      tablespaceUsedBytes: 352409164,
      tablespaceUsedMb: 336.08,
      limitMb: 1024,
      usagePercent: 30.54,
      tablespaceUsagePercent: 32.82,
      status: 'ok',
      warningThresholdMb: 700,
      criticalThresholdMb: 820,
      readOnly: false,
    })
    mocks.fetchTopDatabaseTables.mockResolvedValue([
      {
        tableName: 'outbound_reflection_lines',
        totalBytes: 38000000,
        totalMb: 36.24,
        heapMb: 17.88,
        indexMb: 18.32,
        liveTuples: 56744,
        deadTuples: 0,
      },
    ])
  })

  afterEach(() => {
    if (originalBotToken === undefined) {
      delete process.env.BOT_INGEST_API_TOKEN
    } else {
      process.env.BOT_INGEST_API_TOKEN = originalBotToken
    }
  })

  it('returns HTTP 401 JSON when unauthenticated (no redirect)', async () => {
    const res = await GET(new NextRequest('https://app.example/api/bot/health'))
    expect(res.status).toBe(401)
    expect(res.headers.get('location')).toBeNull()
    const body = await res.json()
    expect(body.ok).toBe(false)
    expect(mocks.fetchDatabaseStorageHealth).not.toHaveBeenCalled()
  })

  it('returns HTTP 401 JSON for an invalid bot token', async () => {
    const res = await GET(
      new NextRequest('https://app.example/api/bot/health', {
        headers: { authorization: 'Bearer wrong-token' },
      }),
    )
    expect(res.status).toBe(401)
    expect(mocks.fetchDatabaseStorageHealth).not.toHaveBeenCalled()
  })

  it('returns database storage health with Bearer token without topTables by default', async () => {
    const res = await GET(
      new NextRequest('https://app.example/api/bot/health', {
        headers: { authorization: 'Bearer test-health-bot-token' },
      }),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.database).toMatchObject({
      usedMb: 312.73,
      tablespaceUsedMb: 336.08,
      limitMb: 1024,
      status: 'ok',
      warningThresholdMb: 700,
      criticalThresholdMb: 820,
      readOnly: false,
    })
    expect(body.topTables).toBeUndefined()
    expect(mocks.fetchTopDatabaseTables).not.toHaveBeenCalled()
  })

  it('includes topTables when includeTopTables=true with X-Bot-Token', async () => {
    const res = await GET(
      new NextRequest('https://app.example/api/bot/health?includeTopTables=true', {
        headers: { 'x-bot-token': 'test-health-bot-token' },
      }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.topTables).toHaveLength(1)
    expect(mocks.fetchTopDatabaseTables).toHaveBeenCalledWith(10)
  })

  it('allows authenticated admin session', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: 'admin-1' } }, error: null })
    mocks.getUserMenuAccess.mockResolvedValue({ superAdmin: true, allowedMenus: null })

    const res = await GET(new NextRequest('https://app.example/api/bot/health'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
  })
})
