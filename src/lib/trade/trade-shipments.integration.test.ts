import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'
const BOT_TOKEN = 'test-trade-pipeline-bot-token'

const mocks = vi.hoisted(() => ({
  db: null as unknown,
  authUser: null as { id: string; email: string } | null,
}))

vi.mock('@/lib/db', () => ({
  get db() {
    return mocks.db
  },
}))
vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({
        data: { user: mocks.authUser },
        error: null,
      }),
    },
  }),
}))
vi.mock('@/lib/auth/menu-access', () => ({
  assertMenuAccess: async () => ({ superAdmin: true, allowedMenus: null }),
  assertMenuEdit: async () => ({ superAdmin: true, allowedMenus: null }),
  getUserMenuAccess: async () => ({ superAdmin: false, allowedMenus: ['/orders'] }),
}))
vi.mock('@/lib/auth/proxy-user', () => ({
  getProxyUser: async () => ({ id: 'staff-1', mustChangePassword: false }),
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async () => WORKSPACE_USER_ID,
}))
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}))

import { GET as shipmentsGet, POST as shipmentsPost } from '@/app/api/bot/trade/shipments/route'
import { POST as dispatchResultPost } from '@/app/api/bot/trade/shipments/[id]/dispatch-result/route'
import { POST as unipassSyncPost } from '@/app/api/bot/trade/shipments/[id]/unipass-sync/route'
import { proxy } from '@/proxy'
import { canAccessApi } from '@/lib/auth/menu-permissions'
import { maskPhoneNumber, maskPhoneNumbersInText } from '@/lib/trade/phone-mask'
import {
  TRADE_CUSTOMS_STATUSES,
  TRADE_DISPATCH_STATUSES,
  TRADE_LOADING_TYPES,
  TRADE_PICKLE_CALL_STATUSES,
  TRADE_SOURCES,
} from '@/lib/trade/trade-shipments'
import { parseUnipassXmlResponse, UNIPASS_NOT_CONFIGURED_MESSAGE } from '@/lib/trade/unipass'

const pg = new PGlite()
const migrationsDir = path.resolve(process.cwd(), 'src/lib/db/migrations')

function readMigration(filename: string): string {
  return fs.readFileSync(path.join(migrationsDir, filename), 'utf8')
}

function botHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    authorization: `Bearer ${BOT_TOKEN}`,
    'content-type': 'application/json',
    'x-bot-id': 'orca-trade-bot',
    ...extra,
  }
}

beforeAll(async () => {
  process.env.BOT_INGEST_API_TOKEN = BOT_TOKEN
  process.env.BOT_INGEST_WORKSPACE_USER_ID = WORKSPACE_USER_ID
  delete process.env.UNIPASS_API_KEY
  delete process.env.UNIPASS_CARGO_API_KEY

  mocks.db = drizzle(pg, { schema })

  // Create roles matching Supabase/Aiven hardening checks and base china outbound schema
  await pg.exec(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated;
      END IF;
    END $$;

    CREATE TABLE IF NOT EXISTS user_profiles (
      id uuid PRIMARY KEY,
      email text NOT NULL,
      display_name text,
      role text NOT NULL DEFAULT 'admin',
      deactivated_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `)

  // Apply real China outbound migrations sequentially (prerequisite for 0080 FK)
  const chinaMigrations = [
    '0049_saas_china_outbound.sql',
    '0051_china_outbound_shipment_display_name.sql',
    '0052_china_outbound_box_split_status.sql',
    '0053_china_outbound_package_completion_status.sql',
    '0055_saas_china_inventory_archive.sql',
    '0056_saas_china_inventory_item_category.sql',
    '0057_saas_china_inventory_active_identity.sql',
    '0058_saas_china_outbound_warehouse_management.sql',
    '0063_china_outbound_pallet_tare_weight.sql',
  ]
  for (const file of chinaMigrations) {
    // PGlite natively supports gen_random_uuid() without the pgcrypto extension.
    const sqlText = readMigration(file).replace(/CREATE EXTENSION IF NOT EXISTS pgcrypto;/gi, '')
    await pg.exec(sqlText)
  }

  // Apply 0080_trade_shipment_pipeline.sql verbatim TWICE to verify 100% idempotency!
  const sql0080 = readMigration('0080_trade_shipment_pipeline.sql')
  await pg.exec(sql0080)
  await pg.exec(sql0080)
})

afterAll(async () => {
  await pg.close()
})

beforeEach(async () => {
  mocks.authUser = null
  await pg.exec('DELETE FROM trade_shipments; DELETE FROM china_outbound_boxes; DELETE FROM china_outbound_shipments;')
})

describe('0080_trade_shipment_pipeline migration & security hardening', () => {
  it('enables RLS and grants zero privileges to PUBLIC, anon, and authenticated', async () => {
    const rls = await pg.query<{ rowsecurity: boolean }>(
      `SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = 'trade_shipments'`,
    )
    expect(rls.rows[0]?.rowsecurity).toBe(true)

    const grants = await pg.query<{ bad: boolean }>(`
      SELECT (
        has_table_privilege('public', 'trade_shipments', 'SELECT,INSERT,UPDATE,DELETE')
        OR has_table_privilege('anon', 'trade_shipments', 'SELECT,INSERT,UPDATE,DELETE')
        OR has_table_privilege('authenticated', 'trade_shipments', 'SELECT,INSERT,UPDATE,DELETE')
      ) AS bad
    `)
    expect(grants.rows[0]?.bad).toBe(false)
  })

  it('allows every code enum value in CHECK constraints without DB errors', async () => {
    for (const loadingType of TRADE_LOADING_TYPES) {
      for (const customsStatus of TRADE_CUSTOMS_STATUSES) {
        const res = await pg.query<{ id: string }>(
          `INSERT INTO trade_shipments (user_id, title, loading_type, customs_status) VALUES ($1, $2, $3, $4) RETURNING id`,
          [WORKSPACE_USER_ID, `chk-${loadingType}-${customsStatus}`, loadingType, customsStatus],
        )
        expect(res.rows[0]?.id).toBeTruthy()
      }
    }
    for (const dispatchStatus of TRADE_DISPATCH_STATUSES) {
      const res = await pg.query<{ id: string }>(
        `INSERT INTO trade_shipments (user_id, title, dispatch_status) VALUES ($1, $2, $3) RETURNING id`,
        [WORKSPACE_USER_ID, `chk-dispatch-${dispatchStatus}`, dispatchStatus],
      )
      expect(res.rows[0]?.id).toBeTruthy()
    }
    for (const pickleCallStatus of TRADE_PICKLE_CALL_STATUSES) {
      const res = await pg.query<{ id: string }>(
        `INSERT INTO trade_shipments (user_id, title, pickle_call_status) VALUES ($1, $2, $3) RETURNING id`,
        [WORKSPACE_USER_ID, `chk-pickle-${pickleCallStatus}`, pickleCallStatus],
      )
      expect(res.rows[0]?.id).toBeTruthy()
    }
    for (const source of TRADE_SOURCES) {
      const res = await pg.query<{ id: string }>(
        `INSERT INTO trade_shipments (user_id, title, source) VALUES ($1, $2, $3) RETURNING id`,
        [WORKSPACE_USER_ID, `chk-source-${source}`, source],
      )
      expect(res.rows[0]?.id).toBeTruthy()
    }
  })
})

describe('Trade Shipment Bot APIs (UNI-PASS, Freight24 competitive dispatch, Pickle call)', () => {
  it('supports dryRun, creates a bulk_manual 24.5 CBM B/L voyage, and preserves all specs on partial UNI-PASS customs update', async () => {
    // 1. Dry-run should not write to DB
    const dryRes = await shipmentsPost(
      new NextRequest('https://app.example/api/bot/trade/shipments', {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify({
          dryRun: true,
          title: '2026-12-31 위해 24.5CBM 무파레트 항차',
          blNumber: 'WH-261231-001',
          departureDate: '2026-12-28',
          expectedArrivalDate: '2026-12-31',
          cartonCount: 420,
          cbm: 24.5,
          grossWeightKg: 3850.5,
          loadingType: 'bulk_manual',
        }),
      }),
    )
    expect(dryRes.status).toBe(200)
    const dryJson = await dryRes.json()
    expect(dryJson.dryRun).toBe(true)
    expect(dryJson.summary.inserted).toBe(1)

    const countAfterDry = await pg.query<{ c: number }>('SELECT count(*)::int AS c FROM trade_shipments')
    expect(countAfterDry.rows[0]?.c).toBe(0)

    // 2. Real insert
    const createRes = await shipmentsPost(
      new NextRequest('https://app.example/api/bot/trade/shipments', {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify({
          title: '2026-12-31 위해 24.5CBM 무파레트 항차',
          blNumber: 'WH-261231-001',
          departureDate: '2026-12-28',
          expectedArrivalDate: '2026-12-31',
          cartonCount: 420,
          cbm: 24.5,
          grossWeightKg: 3850.5,
          loadingType: 'bulk_manual',
          forwarderName: '위해포워더',
        }),
      }),
    )
    expect(createRes.status).toBe(200)
    const created = await createRes.json()
    expect(created.summary).toEqual({ received: 1, inserted: 1, updated: 0 })
    expect(created.shipment.loadingType).toBe('bulk_manual')
    expect(created.shipment.cbm).toBe(24.5)
    expect(created.shipment.cartonCount).toBe(420)
    expect(created.shipment.customsStatus).toBe('pending')

    // 3. Partial UNI-PASS customs clearance push by normalized B/L (without hyphens!)
    const customsRes = await shipmentsPost(
      new NextRequest('https://app.example/api/bot/trade/shipments', {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify({
          blNumber: 'WH261231001',
          customsStatus: 'cleared',
          customsClearedAt: '2026-12-31T09:15:00+09:00',
          cargoMtNo: '26WH0012345678',
          customsProgressSummary: '수입신고수리 · 인천 항동7가 보세창고',
        }),
      }),
    )
    expect(customsRes.status).toBe(200)
    const customsJson = await customsRes.json()
    expect(customsJson.summary).toEqual({ received: 1, inserted: 0, updated: 1 })
    expect(customsJson.shipment.id).toBe(created.shipment.id)
    expect(customsJson.shipment.customsStatus).toBe('cleared')
    expect(customsJson.shipment.cargoMtNo).toBe('26WH0012345678')
    // Previously saved specs must be 100% preserved
    expect(customsJson.shipment.loadingType).toBe('bulk_manual')
    expect(customsJson.shipment.cbm).toBe(24.5)
    expect(customsJson.shipment.cartonCount).toBe(420)
    expect(customsJson.shipment.grossWeightKg).toBe(3850.5)
    expect(customsJson.shipment.forwarderName).toBe('위해포워더')
  })

  it('records 20CBM+ Freight24 competitive dispatch (by UUID) and preserves 100% of it on separate Pickle call update (by blNumber) with strict phone masking', async () => {
    const createRes = await shipmentsPost(
      new NextRequest('https://app.example/api/bot/trade/shipments', {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify({
          title: '2026-12-31 경합배차 테스트 항차',
          blNumber: 'WH-261231-COMP',
          cartonCount: 480,
          cbm: 26.2,
          grossWeightKg: 4120,
          loadingType: 'bulk_manual',
          customsStatus: 'cleared',
        }),
      }),
    )
    const { shipment } = await createRes.json()
    const shipmentId = shipment.id as string

    // Step A: Freight24 competitive dispatch via UUID (5t single adopted + 2.5t pair cancelled)
    const dispatchRes = await dispatchResultPost(
      new NextRequest(`https://app.example/api/bot/trade/shipments/${shipmentId}/dispatch-result`, {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify({
          dispatchStatus: 'assigned',
          freight24OrderIds: [
            {
              orderId: 'F24-5T-1001',
              strategy: '5t_single',
              tonnage: '5톤 축',
              vehicleType: '윙바디',
              status: 'registered',
              fareKrw: 380000,
            },
            {
              orderId: 'F24-25T-2001',
              strategy: '2_5t_pair',
              tonnage: '2.5톤(1호)',
              vehicleType: '카고',
              status: 'registered',
              fareKrw: 240000,
            },
            {
              orderId: 'F24-25T-2002',
              strategy: '2_5t_pair',
              tonnage: '2.5톤(2호)',
              vehicleType: '카고',
              status: 'registered',
              fareKrw: 240000,
            },
          ],
          adoptedOrderId: 'F24-5T-1001',
          cancelledOrderIds: [
            { orderId: 'F24-25T-2001', cancelReason: '5톤 선배차 채택으로 경합 취소' },
            { orderId: 'F24-25T-2002', cancelReason: '5톤 선배차 채택으로 경합 취소' },
          ],
          confirmedTonnage: '5톤 축',
          confirmedVehicleType: '윙바디',
          initialFareKrw: 380000,
          agreedFareKrw: 420000,
          driverName: '김운송',
          vehicleNumber: '경기88바1234',
          driverPhone: '010-1234-5678',
        }),
      }),
      { params: Promise.resolve({ id: shipmentId }) },
    )
    expect(dispatchRes.status).toBe(200)
    const dispatchJson = await dispatchRes.json()
    expect(dispatchJson.matchedBy).toBe('id')
    expect(dispatchJson.shipment.dispatchStatus).toBe('assigned')
    expect(dispatchJson.shipment.initialFareKrw).toBe(380000)
    expect(dispatchJson.shipment.agreedFareKrw).toBe(420000)
    expect(dispatchJson.shipment.fareDeltaKrw).toBe(40000)
    expect(dispatchJson.shipment.driverPhoneMasked).toBe('010-****-5678')
    expect(dispatchJson.shipment.freight24OrderIds).toHaveLength(3)
    expect(
      dispatchJson.shipment.freight24OrderIds.find((o: { orderId: string }) => o.orderId === 'F24-5T-1001')?.status,
    ).toBe('adopted')
    expect(
      dispatchJson.shipment.freight24OrderIds.find((o: { orderId: string }) => o.orderId === 'F24-25T-2001')?.status,
    ).toBe('cancelled_competing')

    // Step B: Pickle driver call result 5 minutes later via URL-encoded blNumber!
    const encodedBl = encodeURIComponent('WH-261231-COMP')
    const pickleRes = await dispatchResultPost(
      new NextRequest(`https://app.example/api/bot/trade/shipments/${encodedBl}/dispatch-result`, {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify({
          pickleCallStatus: 'completed',
          bulkManualConfirmed: true,
          pickupEta: '2026-12-31 14:00',
          arrivalEta: '2026-12-31 17:30',
          callSummary:
            '김운송 기사님(010-9876-5432 / 예비 01011112222) 무파레트 까대기 수락 완료, 인천 항동7가 14시 상차 후 광주 직동창고 17시30분 도착 예정',
        }),
      }),
      { params: Promise.resolve({ id: encodedBl }) },
    )
    expect(pickleRes.status).toBe(200)
    const pickleJson = await pickleRes.json()
    expect(pickleJson.matchedBy).toBe('blNumber')
    expect(pickleJson.shipment.pickleCallStatus).toBe('completed')
    expect(pickleJson.shipment.bulkManualConfirmed).toBe(true)
    expect(pickleJson.shipment.pickupLocation).toBe('인천 항동7가')
    expect(pickleJson.shipment.arrivalLocation).toBe('광주 직동창고')
    expect(pickleJson.shipment.pickupEta).toBeTruthy()
    expect(pickleJson.shipment.arrivalEta).toBeTruthy()

    // Verify 100% preservation of Step A Freight24 data
    expect(pickleJson.shipment.dispatchStatus).toBe('assigned')
    expect(pickleJson.shipment.freight24OrderIds).toHaveLength(3)
    expect(pickleJson.shipment.confirmedTonnage).toBe('5톤 축')
    expect(pickleJson.shipment.confirmedVehicleType).toBe('윙바디')
    expect(pickleJson.shipment.initialFareKrw).toBe(380000)
    expect(pickleJson.shipment.agreedFareKrw).toBe(420000)
    expect(pickleJson.shipment.driverName).toBe('김운송')
    expect(pickleJson.shipment.vehicleNumber).toBe('경기88바1234')
    expect(pickleJson.shipment.driverPhoneMasked).toBe('010-****-5678')

    // Verify ZERO raw phone number leakage in API response AND DB row!
    const serializedResponse = JSON.stringify(pickleJson)
    expect(serializedResponse).not.toContain('010-1234-5678')
    expect(serializedResponse).not.toContain('01012345678')
    expect(serializedResponse).not.toContain('010-9876-5432')
    expect(serializedResponse).not.toContain('01011112222')
    expect(pickleJson.shipment.callSummary).toContain('010-****-5432')
    expect(pickleJson.shipment.callSummary).toContain('010-****-2222')

    const dbRows = await pg.query(
      'SELECT driver_phone_masked, call_summary FROM trade_shipments WHERE id = $1',
      [shipmentId],
    )
    const rawDbStr = JSON.stringify(dbRows.rows)
    expect(rawDbStr).not.toContain('010-1234-5678')
    expect(rawDbStr).not.toContain('010-9876-5432')
    expect(rawDbStr).not.toContain('01011112222')
    expect(dbRows.rows[0]).toMatchObject({
      driver_phone_masked: '010-****-5678',
    })

    // Verify GET filter query
    const getRes = await shipmentsGet(
      new NextRequest(
        'https://app.example/api/bot/trade/shipments?customsStatus=cleared&dispatchStatus=assigned',
        { headers: botHeaders() },
      ),
    )
    expect(getRes.status).toBe(200)
    const getJson = await getRes.json()
    expect(getJson.count).toBe(1)
    expect(getJson.shipments[0].blNumber).toBe('WH-261231-COMP')
    expect(getJson.unipassConfigured).toBe(false)
  })

  it('normalizes simple string array freight24OrderIds and seamlessly surfaces existing china_outbound_shipments', async () => {
    // Seed an existing china_outbound_shipments row (simulating live production row)
    const chinaId = '3250743f-c2b3-4094-8285-7ad83d1129c3'
    await pg.query(
      `INSERT INTO china_outbound_shipments (id, user_id, shipment_no, display_name, status, destination_name, planned_outbound_date)
       VALUES ($1, $2, 'CN-20261209-2D7F72', '2026-12-09 중국출고', 'dispatched', '인천', '2026-12-09')`,
      [chinaId, WORKSPACE_USER_ID],
    )

    const listRes = await shipmentsGet(
      new NextRequest('https://app.example/api/bot/trade/shipments', { headers: botHeaders() }),
    )
    const listJson = await listRes.json()
    expect(listJson.count).toBe(1)
    expect(listJson.shipments[0].shipmentCode).toBe('CN-20261209-2D7F72')
    expect(listJson.shipments[0].chinaOutboundShipmentId).toBe(chinaId)

    // Pushing dispatch-result with simple string array freight24OrderIds auto-materializes linked trade_shipments row
    const res = await dispatchResultPost(
      new NextRequest(`https://app.example/api/bot/trade/shipments/${chinaId}/dispatch-result`, {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify({
          dispatchStatus: 'registered',
          freight24OrderIds: ['F24-SIMPLE-1', 'F24-SIMPLE-2'],
        }),
      }),
      { params: Promise.resolve({ id: chinaId }) },
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.matchedBy).toBe('chinaOutbound')
    expect(body.shipment.chinaOutboundShipmentId).toBe(chinaId)
    expect(body.shipment.freight24OrderIds).toHaveLength(2)
    expect(body.shipment.freight24OrderIds[0].orderId).toBe('F24-SIMPLE-1')
  })

  it('handles UNI-PASS sync gracefully when API key is unset and parses UNI-PASS XML accurately', async () => {
    const createRes = await shipmentsPost(
      new NextRequest('https://app.example/api/bot/trade/shipments', {
        method: 'POST',
        headers: botHeaders(),
        body: JSON.stringify({ title: '유니패스 테스트', blNumber: 'WH-UNIPASS-01' }),
      }),
    )
    const { shipment } = await createRes.json()

    const syncRes = await unipassSyncPost(
      new NextRequest(`https://app.example/api/bot/trade/shipments/${shipment.id}/unipass-sync`, {
        method: 'POST',
        headers: botHeaders(),
      }),
      { params: Promise.resolve({ id: shipment.id }) },
    )
    expect(syncRes.status).toBe(200)
    const syncJson = await syncRes.json()
    expect(syncJson.ok).toBe(true)
    expect(syncJson.configured).toBe(false)
    expect(syncJson.message).toBe(UNIPASS_NOT_CONFIGURED_MESSAGE)

    // XML parser unit verification
    const parsedXml = parseUnipassXmlResponse(`
      <cargCsclPrgsInfoQryRtnVo>
        <tCnt>1</tCnt>
        <cargCsclPrgsInfoQryVo>
          <cargMtNo>26WH9999888877</cargMtNo>
          <csclPrgsStts>수입신고수리</csclPrgsStts>
          <prcsDttm>20261231093000</prcsDttm>
          <shedNm>인천 항동7가 보세장치장</shedNm>
          <etprDt>20261230</etprDt>
        </cargCsclPrgsInfoQryVo>
      </cargCsclPrgsInfoQryRtnVo>
    `)
    expect(parsedXml.found).toBe(true)
    expect(parsedXml.customsStatus).toBe('cleared')
    expect(parsedXml.cargoMtNo).toBe('26WH9999888877')
    expect(parsedXml.customsClearedAt).toBeTruthy()
    expect(parsedXml.customsProgressSummary).toContain('수입신고수리')
  })

  it('passes proxy without 307 redirect and returns 401 JSON for unauthenticated callers', async () => {
    for (const urlPath of [
      '/api/bot/trade/shipments',
      '/api/bot/trade/shipments/WH-261231-001/dispatch-result',
      '/api/bot/trade/shipments/WH-261231-001/unipass-sync',
    ]) {
      const noCookieRes = await proxy(new NextRequest(`https://app.example${urlPath}`, { method: 'POST' }))
      expect(noCookieRes.headers.get('x-middleware-next')).toBe('1')
      expect(noCookieRes.headers.get('location')).toBeNull()

      const bearerRes = await proxy(
        new NextRequest(`https://app.example${urlPath}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${BOT_TOKEN}` },
        }),
      )
      expect(bearerRes.headers.get('x-middleware-next')).toBe('1')
      expect(bearerRes.headers.get('location')).toBeNull()
    }

    // Route handlers return 401 JSON without auth
    const unauthGet = await shipmentsGet(new NextRequest('https://app.example/api/bot/trade/shipments'))
    expect(unauthGet.status).toBe(401)
    expect((await unauthGet.json()).error).toBeTruthy()

    const unauthDispatch = await dispatchResultPost(
      new NextRequest('https://app.example/api/bot/trade/shipments/WH-1/dispatch-result', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dispatchStatus: 'assigned' }),
      }),
      { params: Promise.resolve({ id: 'WH-1' }) },
    )
    expect(unauthDispatch.status).toBe(401)

    // Menu permissions check: allowed for /purchasing/import-documents, denied for /orders-only user
    expect(canAccessApi({ superAdmin: false, allowedMenus: ['/purchasing/import-documents'] }, '/api/bot/trade/shipments', 'POST')).toBe(true)
    expect(canAccessApi({ superAdmin: false, allowedMenus: ['/orders'] }, '/api/bot/trade/shipments', 'POST')).toBe(false)
  })

  it('masks all Korean phone number formats consistently', () => {
    expect(maskPhoneNumber('010-1234-5678')).toBe('010-****-5678')
    expect(maskPhoneNumber('01012345678')).toBe('010-****-5678')
    expect(maskPhoneNumber('+82-10-1234-5678')).toBe('010-****-5678')
    expect(maskPhoneNumber('010-****-5678')).toBe('010-****-5678')
    expect(maskPhoneNumbersInText('연락처 010-5555-6666 및 01077778888')).toBe(
      '연락처 010-****-6666 및 010-****-8888',
    )
  })
})
