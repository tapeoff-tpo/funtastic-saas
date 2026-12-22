import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import {
  detectRequestedEntityTypes,
  parseNaverSafeImportRequest,
  parseStrictTimestamp,
} from './naver-safe-ingest'

const routeState = vi.hoisted(() => ({
  authUser: { id: '11111111-1111-4111-8111-111111111101' } as { id: string } | null,
  allowAccess: true,
  allowEdit: true,
  ingestMock: vi.fn(),
}))

vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: routeState.authUser }, error: null }),
    },
  }),
}))

vi.mock('@/lib/auth/menu-access', () => ({
  assertMenuAccess: async () => {
    if (!routeState.allowAccess) throw new Error('이 메뉴에 접근할 권한이 없습니다.')
  },
  assertMenuEdit: async () => {
    if (!routeState.allowEdit) throw new Error('이 메뉴의 수정 권한이 없습니다.')
  },
}))

vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async (uid: string) => uid,
}))

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}))

vi.mock('@/lib/orders/naver-safe-ingest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./naver-safe-ingest')>()
  return {
    ...actual,
    runNaverSafeIngest: (...args: Parameters<typeof actual.runNaverSafeIngest>) =>
      routeState.ingestMock(...args),
  }
})

import { POST } from '@/app/api/orders/naver-safe-import/route'

describe('naver-safe-ingest parser and route auth guards', () => {
  beforeEach(() => {
    routeState.authUser = { id: '11111111-1111-4111-8111-111111111101' }
    routeState.allowAccess = true
    routeState.allowEdit = true
    routeState.ingestMock.mockReset()
    routeState.ingestMock.mockResolvedValue({
      dryRun: true,
      marketplaceId: 'naver',
      stores: [],
      summary: {
        totalRows: 0,
        readyToInsert: { total: 0, orders: 0, orderItems: 0, claims: 0, inquiries: 0 },
        inserted: { total: 0, orders: 0, orderItems: 0, splitOrderCopies: 0, claims: 0, inquiries: 0 },
        skippedExisting: { total: 0, orders: 0, claims: 0, inquiries: 0 },
        heldConflicts: { total: 0, orders: 0, claims: 0, inquiries: 0 },
        heldInsufficientData: { total: 0, orders: 0, claims: 0, inquiries: 0 },
      },
      readyToInsert: [],
      inserted: [],
      skippedExisting: [],
      heldConflicts: [],
      heldInsufficientData: [],
      heldItems: [],
    })
  })

  it('strictly parses { store, 기간, 조건, total, rows } and rejects malformed shapes without echoing values', () => {
    const valid = parseNaverSafeImportRequest({
      store: '일오삼공',
      기간: '2026-12-01~2026-12-20',
      조건: '전체주문',
      total: 1,
      rows: [{ order_id: 'ORD-1' }],
    })
    expect(valid.ok).toBe(true)
    if (valid.ok) {
      expect(valid.data.dryRun).toBe(true)
      expect(valid.data.batches).toHaveLength(1)
    }

    const bad = parseNaverSafeImportRequest({
      store: '',
      total: -5,
      rows: 'not-an-array',
      secretBuyer: '홍길동 010-9999-8888',
    })
    expect(bad.ok).toBe(false)
    if (!bad.ok) {
      const serialized = JSON.stringify(bad.issues)
      expect(serialized).not.toContain('홍길동')
      expect(serialized).not.toContain('010-9999-8888')
    }
  })

  it('rejects invalid timestamps without falling back to current date', () => {
    expect(parseStrictTimestamp('')).toBeNull()
    expect(parseStrictTimestamp('not-a-date')).toBeNull()
    expect(parseStrictTimestamp('2026-02-30 10:00:00')).toBeNull()
    expect(parseStrictTimestamp('2026-02-30T10:00:00+09:00')).toBeNull()
    expect(parseStrictTimestamp('2026-12-20 12:30:00')?.toISOString()).toBe('2026-12-20T03:30:00.000Z')
    expect(parseStrictTimestamp('2026-12-20T12:30:00+09:00')?.toISOString()).toBe('2026-12-20T03:30:00.000Z')
  })

  it('classifies real Naver bot order rows with claim_status key as order and claim rows as claim', () => {
    const orderTypes = detectRequestedEntityTypes([
      {
        store: '생활살림',
        기간: '2026-11-23~2026-12-22',
        조건: '전체주문',
        rows: [
          {
            product_order_id: '202612200001',
            order_id: '202612201001',
            ordered_at: '2026-12-20 10:00:00',
            status: '배송완료',
            claim_status: '',
            product_id: '90001',
            quantity: 1,
          },
        ],
      },
    ])
    expect(Array.from(orderTypes)).toEqual(['order'])

    const claimTypes = detectRequestedEntityTypes([
      {
        store: '생활살림',
        기간: '2026-11-23~2026-12-22',
        조건: '취소완료',
        rows: [
          {
            product_order_id: '202612200002',
            order_id: '202612201002',
            order_status: '결제완료',
            claim_status: '취소완료',
            paid_at: '2026-12-20 09:00:00',
            requested_at: '2026-12-20 10:00:00',
            completed_at: '2026-12-20 11:00:00',
            reason: '단순변심',
            product_id: '90002',
            quantity: 1,
          },
        ],
      },
    ])
    expect(Array.from(claimTypes)).toEqual(['claim'])
  })

  it('returns 401 when unauthenticated', async () => {
    routeState.authUser = null
    const res = await POST(
      new NextRequest('http://localhost/api/orders/naver-safe-import', {
        method: 'POST',
        body: JSON.stringify({ store: '일오삼공', rows: [] }),
      }),
    )
    expect(res.status).toBe(401)
    expect(routeState.ingestMock).not.toHaveBeenCalled()
  })

  it('returns 403 when user lacks menu access (dryRun) or menu edit permission (commit)', async () => {
    routeState.allowAccess = false
    const dryRes = await POST(
      new NextRequest('http://localhost/api/orders/naver-safe-import', {
        method: 'POST',
        body: JSON.stringify({ dryRun: true, store: '일오삼공', rows: [] }),
      }),
    )
    expect(dryRes.status).toBe(403)
    expect(routeState.ingestMock).not.toHaveBeenCalled()

    routeState.allowAccess = true
    routeState.allowEdit = false
    const commitRes = await POST(
      new NextRequest('http://localhost/api/orders/naver-safe-import', {
        method: 'POST',
        body: JSON.stringify({
          dryRun: false,
          store: '일오삼공',
          rows: [{ recordType: 'order', order_id: 'ORD-1' }],
        }),
      }),
    )
    expect(commitRes.status).toBe(403)
    expect(routeState.ingestMock).not.toHaveBeenCalled()
  })

  it('returns 400 on invalid JSON or schema mismatch without leaking PII', async () => {
    const malformed = await POST(
      new NextRequest('http://localhost/api/orders/naver-safe-import', {
        method: 'POST',
        body: '{invalid-json',
      }),
    )
    expect(malformed.status).toBe(400)

    const schemaErr = await POST(
      new NextRequest('http://localhost/api/orders/naver-safe-import', {
        method: 'POST',
        body: JSON.stringify({
          store: '일오삼공',
          rows: 'invalid-홍길동-010-1234-5678',
        }),
      }),
    )
    expect(schemaErr.status).toBe(400)
    const bodyText = await schemaErr.text()
    expect(bodyText).not.toContain('홍길동')
    expect(bodyText).not.toContain('010-1234-5678')
  })
})
