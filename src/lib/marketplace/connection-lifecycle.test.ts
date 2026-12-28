import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => {
  const callOrder: string[] = []
  return {
    callOrder,
    dbSelectResults: [] as unknown[],
    dbUpdateSets: [] as Array<Record<string, unknown>>,
    dbInsertValues: [] as Array<Record<string, unknown>>,
    txSelectResults: [] as unknown[],
    txDeleteReturningResult: [] as unknown[],
    txDeleteError: null as unknown,
    deleteCredentialByName: vi.fn(async (name: string) => {
      callOrder.push(`vault:deleteByName:${name}`)
    }),
    deleteCredential: vi.fn(async (_m: string, _u: string, key: string) => {
      callOrder.push(`vault:delete:${key}`)
    }),
    removeSchedule: vi.fn(async (connectionId: string) => {
      callOrder.push(`bullmq:removeSchedule:${connectionId}`)
    }),
    scheduleAdd: vi.fn(async () => ({ id: 'job-1' })),
    revalidatePath: vi.fn(),
    updateTag: vi.fn(),
    workspaceUserId: '00000000-0000-4000-8000-000000000001',
    authUser: { id: '00000000-0000-4000-8000-000000000001' } as { id: string } | null,
  }
})

function createSelectChain(resultQueue: unknown[]) {
  const getResult = () => resultQueue.shift() ?? []
  const chain: Record<string, unknown> = {
    from: () => chain,
    where: () => chain,
    limit: () => Promise.resolve(getResult()),
    then: (resolve: (val: unknown) => unknown, reject?: (err: unknown) => unknown) =>
      Promise.resolve(getResult()).then(resolve, reject),
  }
  return chain
}

vi.mock('@/lib/db', () => ({
  db: {
    select: vi.fn(() => createSelectChain(mocks.dbSelectResults)),
    update: vi.fn(() => ({
      set: (values: Record<string, unknown>) => {
        mocks.dbUpdateSets.push(values)
        return {
          where: vi.fn(async () => {
            mocks.callOrder.push('db:update')
            return []
          }),
        }
      },
    })),
    insert: vi.fn(() => ({
      values: (values: Record<string, unknown>) => {
        mocks.dbInsertValues.push(values)
        mocks.callOrder.push('db:insert')
        return Promise.resolve([])
      },
    })),
    transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        select: vi.fn(() => createSelectChain(mocks.txSelectResults)),
        delete: vi.fn(() => ({
          where: vi.fn(() => ({
            returning: vi.fn(async () => {
              mocks.callOrder.push('db:tx:delete')
              if (mocks.txDeleteError) throw mocks.txDeleteError
              return mocks.txDeleteReturningResult
            }),
          })),
        })),
      }
      const res = await callback(tx)
      mocks.callOrder.push('db:tx:commit')
      return res
    }),
  },
}))

vi.mock('@/lib/auth/admin', () => ({
  storeCredential: vi.fn(),
  readCredential: vi.fn(),
  deleteCredential: mocks.deleteCredential,
  deleteCredentialByName: mocks.deleteCredentialByName,
}))

vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: mocks.authUser }, error: null }),
    },
  }),
}))

vi.mock('@/lib/auth/menu-access', () => ({
  assertMenuAccess: vi.fn(async () => undefined),
  assertMenuEdit: vi.fn(async () => undefined),
}))

vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async () => mocks.workspaceUserId,
}))

vi.mock('next/cache', () => ({
  revalidatePath: mocks.revalidatePath,
  updateTag: mocks.updateTag,
}))

vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    add = mocks.scheduleAdd
    getRepeatableJobs = vi.fn(async () => [])
    removeRepeatableByKey = vi.fn(async () => undefined)
  },
}))

vi.mock('@/lib/jobs/connection', () => ({
  getConnection: () => ({}),
}))

vi.mock('@/lib/jobs/queues', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/jobs/queues')>()
  return {
    ...actual,
    removeSchedule: mocks.removeSchedule,
  }
})

import {
  hideConnectionFromCollect,
  pauseConnectionApiToExcel,
  restoreConnectionVisibility,
  resumeConnectionApi,
  safeDeleteMarketplaceConnection,
} from './connection-lifecycle'
import {
  deleteMarketplaceConnection,
  registerExcelMarketplaceConnection,
} from '@/app/(auth)/settings/marketplaces/actions'
import { DELETE as deleteCredentialsRoute } from '@/app/api/marketplace/credentials/route'
import { POST as collectOrdersPost } from '@/app/api/orders/collect/route'
import { scheduleAllCollections } from '@/lib/jobs/queues'

describe('marketplace connection lifecycle & delete safety', () => {
  const baseConnection = {
    id: '11111111-1111-4111-8111-111111111111',
    userId: mocks.workspaceUserId,
    marketplaceId: 'naver',
    storeAlias: 'main-store',
    displayName: '네이버 스마트스토어 (main-store)',
    authType: 'oauth2' as const,
    status: 'error' as const,
    vaultSecretNames: [
      `mkt_${mocks.workspaceUserId}_naver_client_id_main-store`,
      `mkt_${mocks.workspaceUserId}_naver_client_secret_main-store`,
    ],
    lastCheckedAt: new Date('2026-12-20T00:00:00Z'),
    lastSuccessAt: null,
    lastErrorMessage: 'Invalid client credentials',
    expiresAt: null,
    metadata: {
      systemMarketplaceName: '네이버 본점',
      salesExportMarketplaceId: 'NAVER_01',
      salesFeePercent: 6.2,
    },
    isManual: false,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-12-20T00:00:00Z'),
  }

  beforeEach(() => {
    mocks.callOrder.length = 0
    mocks.dbSelectResults.length = 0
    mocks.dbUpdateSets.length = 0
    mocks.dbInsertValues.length = 0
    mocks.txSelectResults.length = 0
    mocks.txDeleteReturningResult = []
    mocks.txDeleteError = null
    mocks.authUser = { id: mocks.workspaceUserId }
    vi.clearAllMocks()
  })

  it('pauses an errored API connection to Excel-only while preserving vaultSecretNames and metadata', async () => {
    mocks.dbSelectResults.push([baseConnection])

    const result = await pauseConnectionApiToExcel(mocks.workspaceUserId, baseConnection.id)

    expect(result.ok).toBe(true)
    expect(mocks.dbUpdateSets).toHaveLength(1)
    const updatePayload = mocks.dbUpdateSets[0]
    expect(updatePayload.status).toBe('disconnected')
    expect(updatePayload.vaultSecretNames).toBeUndefined()
    expect(updatePayload.isManual).toBeUndefined()
    expect(updatePayload.metadata).toMatchObject({
      systemMarketplaceName: '네이버 본점',
      salesExportMarketplaceId: 'NAVER_01',
      salesFeePercent: 6.2,
      apiPausedExcel: true,
      apiPausedPreviousStatus: 'error',
      hiddenFromCollect: false,
    })
    expect(mocks.deleteCredentialByName).not.toHaveBeenCalled()
    expect(mocks.deleteCredential).not.toHaveBeenCalled()
    expect(mocks.removeSchedule).toHaveBeenCalledWith(baseConnection.id)
  })

  it('resumes a paused API connection with preserved secrets, and blocks resume when vaultSecretNames is empty', async () => {
    const pausedConn = {
      ...baseConnection,
      status: 'disconnected' as const,
      metadata: {
        ...baseConnection.metadata,
        apiPausedExcel: true,
        apiPausedPreviousStatus: 'error',
        hiddenFromCollect: false,
      },
    }
    mocks.dbSelectResults.push([pausedConn])

    const resumed = await resumeConnectionApi(mocks.workspaceUserId, pausedConn.id)
    expect(resumed.ok).toBe(true)
    expect(mocks.dbUpdateSets[0]).toMatchObject({
      status: 'connected',
      metadata: baseConnection.metadata,
    })

    // Missing vaultSecretNames must be rejected with clear guidance
    mocks.dbUpdateSets.length = 0
    mocks.dbSelectResults.push([{ ...pausedConn, vaultSecretNames: [] }])
    const blocked = await resumeConnectionApi(mocks.workspaceUserId, pausedConn.id)
    expect(blocked.ok).toBe(false)
    expect(blocked.code).toBe('missing_credentials')
    expect(blocked.error).toContain('vaultSecretNames')
    expect(mocks.dbUpdateSets).toHaveLength(0)
  })

  it('hides and restores a connection without deleting vault secrets or metadata', async () => {
    mocks.dbSelectResults.push([baseConnection])
    const hidden = await hideConnectionFromCollect(mocks.workspaceUserId, baseConnection.id)
    expect(hidden.ok).toBe(true)
    expect(mocks.dbUpdateSets[0].status).toBe('disconnected')
    expect(mocks.dbUpdateSets[0].metadata).toMatchObject({
      ...baseConnection.metadata,
      apiPausedExcel: false,
      hiddenFromCollect: true,
      hiddenPreviousStatus: 'error',
      hiddenFromPausedExcel: false,
    })
    expect(mocks.removeSchedule).toHaveBeenCalledWith(baseConnection.id)

    const hiddenConn = {
      ...baseConnection,
      status: 'disconnected' as const,
      metadata: mocks.dbUpdateSets[0].metadata as Record<string, unknown>,
    }
    mocks.dbSelectResults.push([hiddenConn])
    const restored = await restoreConnectionVisibility(mocks.workspaceUserId, hiddenConn.id)
    expect(restored.ok).toBe(true)
    expect(mocks.dbUpdateSets[1]).toMatchObject({
      status: 'error',
      metadata: baseConnection.metadata,
    })
  })

  it('blocks DELETE before touching Vault when orders reference connection_id', async () => {
    mocks.txSelectResults.push([baseConnection], [{ count: 14 }])

    const result = await safeDeleteMarketplaceConnection(mocks.workspaceUserId, {
      connectionId: baseConnection.id,
    })

    expect(result.ok).toBe(false)
    expect(result.status).toBe(409)
    expect(result.code).toBe('has_orders')
    expect(result.linkedOrderCount).toBe(14)
    expect(result.error).toContain('14건')
    expect(result.error).toContain('API 중지 (엑셀 전용)')
    expect(result.error).toContain('목록 숨김')
    expect(mocks.deleteCredentialByName).not.toHaveBeenCalled()
    expect(mocks.deleteCredential).not.toHaveBeenCalled()
    expect(mocks.removeSchedule).not.toHaveBeenCalled()
    expect(mocks.callOrder).not.toContain('db:tx:delete')
  })

  it('does not touch Vault when concurrent FK violation (23503) aborts DB delete', async () => {
    mocks.txSelectResults.push([baseConnection], [{ count: 0 }])
    mocks.txDeleteError = Object.assign(new Error('fk violation'), { code: '23503' })

    const result = await safeDeleteMarketplaceConnection(mocks.workspaceUserId, {
      connectionId: baseConnection.id,
    })

    expect(result.ok).toBe(false)
    expect(result.status).toBe(409)
    expect(result.code).toBe('has_orders')
    expect(mocks.deleteCredentialByName).not.toHaveBeenCalled()
    expect(mocks.deleteCredential).not.toHaveBeenCalled()
    expect(mocks.removeSchedule).not.toHaveBeenCalled()
  })

  it('deletes DB row inside transaction BEFORE deleting Vault secrets and removing BullMQ schedule when 0 orders exist', async () => {
    mocks.txSelectResults.push([baseConnection], [{ count: 0 }])
    mocks.txDeleteReturningResult = [baseConnection]

    const fd = new FormData()
    fd.set('connection_id', baseConnection.id)
    const actionRes = await deleteMarketplaceConnection(null, fd)

    expect(actionRes.success).toBe(true)
    expect(mocks.callOrder).toEqual([
      'db:tx:delete',
      'db:tx:commit',
      `vault:deleteByName:${baseConnection.vaultSecretNames[0]}`,
      `vault:deleteByName:${baseConnection.vaultSecretNames[1]}`,
      `bullmq:removeSchedule:${baseConnection.id}`,
    ])
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/orders/collect')
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/settings/marketplaces')
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/dashboard')
  })

  it('DELETE /api/marketplace/credentials returns 409 without touching Vault when orders exist, and revalidates when deleted', async () => {
    // 1. Blocked by linked orders
    mocks.txSelectResults.push([baseConnection], [{ count: 3 }])
    const blockedReq = new NextRequest(
      `http://localhost:3107/api/marketplace/credentials?connectionId=${baseConnection.id}`,
      { method: 'DELETE' },
    )
    const blockedRes = await deleteCredentialsRoute(blockedReq)
    expect(blockedRes.status).toBe(409)
    const blockedJson = await blockedRes.json()
    expect(blockedJson.code).toBe('has_orders')
    expect(blockedJson.linkedOrderCount).toBe(3)
    expect(mocks.deleteCredentialByName).not.toHaveBeenCalled()

    // 2. Allowed when 0 orders
    mocks.txSelectResults.push([baseConnection], [{ count: 0 }])
    mocks.txDeleteReturningResult = [baseConnection]
    const okReq = new NextRequest(
      `http://localhost:3107/api/marketplace/credentials?marketplaceId=naver&storeAlias=main-store`,
      { method: 'DELETE' },
    )
    const okRes = await deleteCredentialsRoute(okReq)
    expect(okRes.status).toBe(200)
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/orders/collect')
    expect(mocks.removeSchedule).toHaveBeenCalledWith(baseConnection.id)
  })

  it('blocks registerExcelMarketplaceConnection from overwriting an existing API connection with the same store_alias', async () => {
    mocks.dbSelectResults.push([baseConnection])
    const fd = new FormData()
    fd.set('marketplace_id', 'naver')
    fd.set('display_name', '네이버 엑셀')
    fd.set('store_alias', 'main-store')

    const res = await registerExcelMarketplaceConnection(null, fd)

    expect(res.success).toBeUndefined()
    expect(res.error).toContain('덮어쓰지 않았습니다')
    expect(res.error).toContain('API 중지 (엑셀 전용)')
    expect(mocks.dbUpdateSets).toHaveLength(0)
    expect(mocks.dbInsertValues).toHaveLength(0)
  })

  it('preserves existing sales metadata when updating an existing pure manual Excel connection', async () => {
    const manualConn = {
      ...baseConnection,
      id: '22222222-2222-4222-8222-222222222222',
      storeAlias: 'excel',
      isManual: true,
      vaultSecretNames: [],
      status: 'connected' as const,
      metadata: {
        integrationMethod: 'excel',
        systemMarketplaceName: '네이버 엑셀몰',
        salesFeePercent: 4.5,
      },
    }
    mocks.dbSelectResults.push([manualConn])
    const fd = new FormData()
    fd.set('marketplace_id', 'naver')
    fd.set('display_name', '네이버 엑셀 리네임')
    fd.set('store_alias', 'excel')

    const res = await registerExcelMarketplaceConnection(null, fd)

    expect(res.success).toBe(true)
    expect(mocks.dbUpdateSets).toHaveLength(1)
    expect(mocks.dbUpdateSets[0].metadata).toEqual({
      integrationMethod: 'excel',
      systemMarketplaceName: '네이버 엑셀몰',
      salesFeePercent: 4.5,
    })
  })

  it('scheduleAllCollections excludes manual, paused_excel, and disconnected connections', async () => {
    // Even if DB returned a mixed set, isEligibleForAutoSchedule filters out manual/paused/disconnected
    mocks.dbSelectResults.push([
      {
        id: 'conn-active',
        marketplaceId: 'naver',
        userId: mocks.workspaceUserId,
        status: 'connected',
        isManual: false,
        metadata: {},
      },
      {
        id: 'conn-manual',
        marketplaceId: 'manual-1',
        userId: mocks.workspaceUserId,
        status: 'connected',
        isManual: true,
        metadata: { integrationMethod: 'excel' },
      },
      {
        id: 'conn-paused-flag',
        marketplaceId: 'coupang',
        userId: mocks.workspaceUserId,
        status: 'connected',
        isManual: false,
        metadata: { apiPausedExcel: true },
      },
    ])

    await scheduleAllCollections()

    expect(mocks.scheduleAdd).toHaveBeenCalledTimes(1)
    expect(mocks.scheduleAdd).toHaveBeenCalledWith(
      'collect-naver',
      expect.objectContaining({ connectionId: 'conn-active' }),
      expect.objectContaining({ jobId: 'collect-conn-active' }),
    )
  })

  it('POST /api/orders/collect rejects paused_excel and manual connections', async () => {
    const pausedConn = {
      ...baseConnection,
      status: 'disconnected' as const,
      metadata: { ...baseConnection.metadata, apiPausedExcel: true, hiddenFromCollect: false },
    }
    mocks.dbSelectResults.push([pausedConn])

    const req = new NextRequest('http://localhost:3107/api/orders/collect', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ connectionIds: [pausedConn.id] }),
    })

    const res = await collectOrdersPost(req)
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error).toContain('API 중지(엑셀 전용)')
  })
})
