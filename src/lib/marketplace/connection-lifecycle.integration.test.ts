import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { eq } from 'drizzle-orm'
import * as schema from '@/lib/db/schema'

const dbUrl = process.env.PRESERVE_API_TEST_DATABASE_URL ?? process.env.AIVEN_TEST_DATABASE_URL

function isSafeLocalPostgresUrl(url: string | undefined): url is string {
  if (!url) return false
  try {
    const parsed = new URL(url)
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'
  } catch {
    return false
  }
}

const enabled = isSafeLocalPostgresUrl(dbUrl)
const run = enabled ? describe : describe.skip

const state = vi.hoisted(() => ({
  db: null as unknown,
  sql: null as unknown,
  removeSchedule: vi.fn(async () => undefined),
  scheduleAdd: vi.fn(async () => ({ id: 'job-1' })),
}))

vi.mock('@/lib/db', () => ({
  get db() {
    return state.db
  },
  get client() {
    return state.sql
  },
}))

vi.mock('@/lib/db/connection-lifecycle', () => ({
  DATABASE_IDLE_SECONDS: 60,
  keepDatabaseAliveUntilIdle: vi.fn(),
}))

vi.mock('bullmq', () => ({
  Queue: class MockQueue {
    add = state.scheduleAdd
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
    removeSchedule: state.removeSchedule,
  }
})

import {
  hideConnectionFromCollect,
  pauseConnectionApiToExcel,
  restoreConnectionVisibility,
  resumeConnectionApi,
  safeDeleteMarketplaceConnection,
} from './connection-lifecycle'
import { readCredential, storeCredential } from '@/lib/auth/admin'
import { scheduleAllCollections } from '@/lib/jobs/queues'

run('PG18.6 integration: preservative API pause/resume/hide/restore and FK-safe DELETE', () => {
  const client = postgres(dbUrl!, { max: 5, prepare: false })
  const testDb = drizzle(client, { schema })
  const userId = '00000000-0000-4000-8000-000000009901'
  const createdConnectionIds: string[] = []
  const createdOrderIds: string[] = []
  const createdVaultNames: string[] = []

  beforeAll(() => {
    state.db = testDb
    state.sql = client
  })

  afterAll(async () => {
    for (const orderId of createdOrderIds) {
      await testDb.delete(schema.orders).where(eq(schema.orders.id, orderId)).catch(() => undefined)
    }
    for (const connId of createdConnectionIds) {
      await testDb
        .delete(schema.marketplaceConnections)
        .where(eq(schema.marketplaceConnections.id, connId))
        .catch(() => undefined)
    }
    for (const name of createdVaultNames) {
      await client`SELECT public.delete_marketplace_credential(${name})`.catch(() => undefined)
    }
    await client.end()
  })

  it('blocks DELETE with real orders.connection_id FK without deleting Vault secrets, preserves everything on pause/resume/hide/restore, and deletes safely when 0 orders exist', async () => {
    const aliasWithOrder = 'it_fk_guard_alias'
    const secretKey = `client_id_${aliasWithOrder}`
    const secretName = `mkt_${userId}_naver_${secretKey}`
    createdVaultNames.push(secretName)
    await storeCredential('naver', userId, secretKey, 'SUPER_SECRET_PRESERVED_VALUE')

    const originalMeta = {
      systemMarketplaceName: '네이버 통합테스트몰',
      salesExportMarketplaceId: 'NAVER_IT_01',
      salesFeePercent: 7.25,
    }

    const [connWithOrder] = await testDb
      .insert(schema.marketplaceConnections)
      .values({
        userId,
        marketplaceId: 'naver',
        storeAlias: aliasWithOrder,
        displayName: `네이버 스마트스토어 (${aliasWithOrder})`,
        authType: 'oauth2',
        status: 'error',
        vaultSecretNames: [secretName],
        lastErrorMessage: 'Simulated auth error',
        metadata: originalMeta,
        isManual: false,
      })
      .returning()
    createdConnectionIds.push(connWithOrder.id)

    const [linkedOrder] = await testDb
      .insert(schema.orders)
      .values({
        internalNo: 'IT990001',
        userId,
        connectionId: connWithOrder.id,
        marketplaceId: 'naver',
        marketplaceOrderId: 'IT-NAVER-ORDER-990001',
        status: 'new',
        buyerName: '테스트주문자',
        recipientName: '테스트수취인',
        orderedAt: new Date('2026-12-22T01:00:00Z'),
        totalAmount: '15000.00',
      })
      .returning()
    createdOrderIds.push(linkedOrder.id)

    // 1. DELETE must be blocked BEFORE touching Vault
    const deleteBlocked = await safeDeleteMarketplaceConnection(userId, {
      connectionId: connWithOrder.id,
    })
    expect(deleteBlocked.ok).toBe(false)
    expect(deleteBlocked.status).toBe(409)
    expect(deleteBlocked.code).toBe('has_orders')
    expect(deleteBlocked.linkedOrderCount).toBe(1)

    // Verify row and actual Vault secret are 100% intact
    expect(await readCredential('naver', userId, secretKey)).toBe('SUPER_SECRET_PRESERVED_VALUE')
    const [stillExists] = await testDb
      .select()
      .from(schema.marketplaceConnections)
      .where(eq(schema.marketplaceConnections.id, connWithOrder.id))
    expect(stillExists).toBeDefined()
    expect(stillExists.vaultSecretNames).toEqual([secretName])

    // 2. Pause API -> Excel-only preserves Vault secret, vaultSecretNames, metadata, and order FK
    const paused = await pauseConnectionApiToExcel(userId, connWithOrder.id)
    expect(paused.ok).toBe(true)

    const [afterPause] = await testDb
      .select()
      .from(schema.marketplaceConnections)
      .where(eq(schema.marketplaceConnections.id, connWithOrder.id))
    expect(afterPause.status).toBe('disconnected')
    expect(afterPause.isManual).toBe(false)
    expect(afterPause.vaultSecretNames).toEqual([secretName])
    expect(afterPause.metadata).toMatchObject({
      ...originalMeta,
      apiPausedExcel: true,
      hiddenFromCollect: false,
    })
    expect(await readCredential('naver', userId, secretKey)).toBe('SUPER_SECRET_PRESERVED_VALUE')

    // 3. scheduleAllCollections must NOT schedule paused or manual connections
    state.scheduleAdd.mockClear()
    await scheduleAllCollections()
    const scheduledIds = state.scheduleAdd.mock.calls.map(
      (call) => (call[1] as { connectionId?: string })?.connectionId,
    )
    expect(scheduledIds).not.toContain(connWithOrder.id)

    // 4. Hide from collect -> Restore visibility returns to paused_excel safely
    const hidden = await hideConnectionFromCollect(userId, connWithOrder.id)
    expect(hidden.ok).toBe(true)
    const [afterHide] = await testDb
      .select()
      .from(schema.marketplaceConnections)
      .where(eq(schema.marketplaceConnections.id, connWithOrder.id))
    expect(afterHide.status).toBe('disconnected')
    expect(afterHide.metadata).toMatchObject({
      ...originalMeta,
      apiPausedExcel: false,
      hiddenFromCollect: true,
      hiddenFromPausedExcel: true,
    })

    const restored = await restoreConnectionVisibility(userId, connWithOrder.id)
    expect(restored.ok).toBe(true)
    const [afterRestore] = await testDb
      .select()
      .from(schema.marketplaceConnections)
      .where(eq(schema.marketplaceConnections.id, connWithOrder.id))
    expect(afterRestore.status).toBe('disconnected')
    expect(afterRestore.metadata).toMatchObject({
      ...originalMeta,
      apiPausedExcel: true,
      hiddenFromCollect: false,
    })

    // 5. Resume API restores connected status & original metadata & Vault secret
    const resumed = await resumeConnectionApi(userId, connWithOrder.id)
    expect(resumed.ok).toBe(true)
    const [afterResume] = await testDb
      .select()
      .from(schema.marketplaceConnections)
      .where(eq(schema.marketplaceConnections.id, connWithOrder.id))
    expect(afterResume.status).toBe('connected')
    expect(afterResume.vaultSecretNames).toEqual([secretName])
    expect(afterResume.metadata).toEqual(originalMeta)
    expect(await readCredential('naver', userId, secretKey)).toBe('SUPER_SECRET_PRESERVED_VALUE')

    // 6. Connection with 0 orders deletes DB row AND Vault secret cleanly
    const zeroOrderAlias = 'it_zero_order_alias'
    const zeroKey = `api_key_${zeroOrderAlias}`
    const zeroSecretName = `mkt_${userId}_elevenst_${zeroKey}`
    createdVaultNames.push(zeroSecretName)
    await storeCredential('elevenst', userId, zeroKey, 'DELETE_ME_SECRET')

    const [zeroOrderConn] = await testDb
      .insert(schema.marketplaceConnections)
      .values({
        userId,
        marketplaceId: 'elevenst',
        storeAlias: zeroOrderAlias,
        displayName: `11번가 (${zeroOrderAlias})`,
        authType: 'api_key',
        status: 'error',
        vaultSecretNames: [zeroSecretName],
        isManual: false,
      })
      .returning()
    createdConnectionIds.push(zeroOrderConn.id)

    const deleted = await safeDeleteMarketplaceConnection(userId, {
      connectionId: zeroOrderConn.id,
    })
    expect(deleted.ok).toBe(true)

    const remainingZero = await testDb
      .select()
      .from(schema.marketplaceConnections)
      .where(eq(schema.marketplaceConnections.id, zeroOrderConn.id))
    expect(remainingZero).toHaveLength(0)
    expect(await readCredential('elevenst', userId, zeroKey)).toBeNull()
  })
})
