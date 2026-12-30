import ExcelJS from 'exceljs'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'

const WORKSPACE_USER_ID = '00000000-0000-4000-8000-000000000001'
const ACTOR_USER_ID = '00000000-0000-4000-8000-000000000010'
const ORDER_ID = '00000000-0000-4000-8000-000000000100'
const CLAIM_EXCHANGE_ID = '00000000-0000-4000-8000-000000000201'
const CLAIM_ORDERLESS_ID = '00000000-0000-4000-8000-000000000202'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/db', () => ({ get db() { return state.db } }))

import { saveClaimInspection } from '@/lib/cs/claim-inspection-service'
import {
  applyOutboundReflectionBatch,
  claimTypeFromText,
  CS_RESHIP_ALREADY_DEDUCTED_MESSAGE,
  getOutboundReflectionLines,
  importOutboundReflectionBatch,
} from './outbound-reflection'

const client = new PGlite()

async function createSabangnetWorkbookBuffer(rows: Array<Record<string, string | number>>): Promise<ArrayBuffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Sheet1')
  const headers = Object.keys(rows[0] ?? {})
  sheet.addRow(headers)
  for (const row of rows) {
    sheet.addRow(headers.map((header) => row[header] ?? ''))
  }
  const buffer = await workbook.xlsx.writeBuffer()
  return buffer instanceof ArrayBuffer
    ? buffer
    : Uint8Array.from(buffer as Uint8Array).buffer
}

beforeAll(async () => {
  await client.exec(`
    CREATE TABLE marketplace_connections (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      marketplace_id text NOT NULL,
      display_name text NOT NULL,
      metadata jsonb
    );
    CREATE TABLE products (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      internal_sku text NOT NULL,
      status text NOT NULL DEFAULT 'active'
    );
    CREATE TABLE product_variants (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      product_id uuid NOT NULL REFERENCES products(id),
      sku text NOT NULL,
      is_active boolean NOT NULL DEFAULT true
    );
    CREATE TABLE orders (
      id uuid PRIMARY KEY,
      internal_no text NOT NULL,
      user_id uuid NOT NULL,
      marketplace_id text NOT NULL,
      marketplace_order_id text NOT NULL,
      status text NOT NULL,
      raw_data jsonb,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE order_memos (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL,
      user_id uuid NOT NULL,
      content text NOT NULL,
      memo_type text NOT NULL DEFAULT 'general',
      attachments jsonb NOT NULL DEFAULT '[]'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE claims (
      id uuid PRIMARY KEY,
      order_id uuid,
      user_id uuid NOT NULL,
      marketplace_id text NOT NULL,
      marketplace_claim_id text NOT NULL,
      claim_type text NOT NULL,
      claim_status text NOT NULL,
      reason text,
      raw_data jsonb,
      requested_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE inventory (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      sku text NOT NULL,
      product_name text NOT NULL,
      warehouse_zone text,
      sector_code text,
      option_name text,
      packaging_unit text,
      total_stock integer NOT NULL DEFAULT 0,
      reserved_stock integer NOT NULL DEFAULT 0,
      available_stock integer NOT NULL DEFAULT 0,
      defective_stock integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE inventory_history (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      inventory_id uuid NOT NULL REFERENCES inventory(id),
      user_id uuid NOT NULL,
      adjustment_reason text NOT NULL,
      delta integer NOT NULL,
      previous_total integer NOT NULL,
      new_total integer NOT NULL,
      note text,
      order_id uuid,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE outbound_reflection_batches (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id uuid NOT NULL,
      source_file_name varchar(255) NOT NULL,
      file_hash varchar(64) NOT NULL,
      apply_inventory boolean NOT NULL DEFAULT true,
      total_rows integer NOT NULL DEFAULT 0,
      ready_rows integer NOT NULL DEFAULT 0,
      blocked_rows integer NOT NULL DEFAULT 0,
      applied_rows integer NOT NULL DEFAULT 0,
      excluded_rows integer NOT NULL DEFAULT 0,
      total_quantity integer NOT NULL DEFAULT 0,
      total_sales numeric(16, 4) NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now(),
      applied_at timestamptz,
      UNIQUE (user_id, file_hash)
    );
    CREATE TABLE outbound_reflection_lines (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      batch_id uuid NOT NULL REFERENCES outbound_reflection_batches(id) ON DELETE CASCADE,
      user_id uuid NOT NULL,
      row_number integer NOT NULL,
      source_key varchar(500) NOT NULL,
      source_order_number varchar(200) NOT NULL,
      shipment_date date NOT NULL,
      marketplace_name text,
      marketplace_id varchar(50),
      sku varchar(100),
      product_name text,
      option_text text,
      quantity integer NOT NULL DEFAULT 0,
      sales_amount numeric(16, 4) NOT NULL DEFAULT 0,
      shipping_fee numeric(16, 4),
      marketplace_fee numeric(16, 4),
      profit_amount numeric(16, 4),
      claim_type varchar(30),
      reflection_status varchar(30) NOT NULL DEFAULT 'blocked',
      issue_codes jsonb NOT NULL DEFAULT '[]'::jsonb,
      issue_messages jsonb NOT NULL DEFAULT '[]'::jsonb,
      raw_data jsonb NOT NULL DEFAULT '{}'::jsonb,
      applied_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (batch_id, row_number)
    );
  `)
  state.db = drizzle(client)
})

beforeEach(async () => {
  await client.exec(`
    TRUNCATE outbound_reflection_lines, outbound_reflection_batches, order_memos, inventory_history, inventory, claims, orders, product_variants, products, marketplace_connections RESTART IDENTITY;

    INSERT INTO products (user_id, internal_sku, status)
    VALUES
      ('${WORKSPACE_USER_ID}', 'SKU-A', 'active'),
      ('${WORKSPACE_USER_ID}', 'SKU-B', 'active');

    INSERT INTO inventory (user_id, sku, product_name, warehouse_zone, total_stock, reserved_stock, available_stock, defective_stock)
    VALUES
      ('${WORKSPACE_USER_ID}', 'SKU-A', '상품 A', '1창고', 20, 0, 20, 0),
      ('${WORKSPACE_USER_ID}', 'SKU-B', '상품 B', '1창고', 15, 0, 15, 0);

    INSERT INTO orders (id, internal_no, user_id, marketplace_id, marketplace_order_id, status)
    VALUES ('${ORDER_ID}', 'INT-EX-1', '${WORKSPACE_USER_ID}', 'smartstore', 'ORD-EX-100', 'shipped');

    INSERT INTO claims (id, order_id, user_id, marketplace_id, marketplace_claim_id, claim_type, claim_status, reason, raw_data)
    VALUES
      ('${CLAIM_EXCHANGE_ID}', '${ORDER_ID}', '${WORKSPACE_USER_ID}', 'smartstore', 'ex:100', 'exchange', 'requested', '교환 요청', '{"marketplaceOrderId":"ORD-EX-100"}'),
      ('${CLAIM_ORDERLESS_ID}', NULL, '${WORKSPACE_USER_ID}', 'funtastic-b2b', 'ex:orderless-2', 'exchange', 'requested', '무상 재발송', '{"marketplaceOrderId":"ORD-ORDERLESS-200"}');
  `)
})

afterAll(async () => {
  await client.close()
})

describe('Sabangnet 교환발송완료(022) classification and CS direct reship double-deduction prevention', () => {
  it('classifies 교환발송완료, 022, 교환발송완료(022) variants as exchange without false positives', () => {
    expect(claimTypeFromText('교환발송완료')).toBe('exchange')
    expect(claimTypeFromText('022')).toBe('exchange')
    expect(claimTypeFromText(' 022 ')).toBe('exchange')
    expect(claimTypeFromText('교환발송완료(022)')).toBe('exchange')
    expect(claimTypeFromText('교환 발송 완료 (022)')).toBe('exchange')
    expect(claimTypeFromText('[022]')).toBe('exchange')
    expect(claimTypeFromText('022:교환발송완료')).toBe('exchange')
    expect(claimTypeFromText('교환취소')).toBe('cancel')
    expect(claimTypeFromText('반품완료')).toBe('return')
    expect(claimTypeFromText('출고완료(004)')).toBeNull()
    expect(claimTypeFromText('ORD-20220101')).toBeNull()
  })

  it('blocks double deduction at import for CS direct-reshipped orderNumber and trackingNumber matches while allowing original sales and normal Sabangnet exchanges', async () => {
    // Step 1: CS direct reship deduction on linked exchange claim -> SKU-A stock 20 -> 19
    const csRes = await saveClaimInspection({
      workspaceUserId: WORKSPACE_USER_ID,
      actorId: ACTOR_USER_ID,
      claimId: CLAIM_EXCHANGE_ID,
      input: {
        verdict: 'damaged',
        faultParty: 'carrier',
        memo: '직접 재발송 완료',
        photos: [],
        inventoryAction: 'no_inventory',
        warehouseZone: null,
        quantities: [],
        reshipDeduction: {
          enabled: true,
          warehouseZone: '1창고',
          trackingNumber: '6985-1561-2840',
          items: [{ sku: 'SKU-A', quantity: 1 }],
        },
      },
    })
    expect(csRes.ok).toBe(true)

    // Step 2: Upload Sabangnet file with 4 distinct rows
    const fileBuffer = await createSabangnetWorkbookBuffer([
      {
        // Row 1: 교환발송완료(022) matching CS direct reship by marketplace order number (ORD-EX-100) + SKU-A
        '사방넷 주문번호': 'SBN-EX-1001',
        '쇼핑몰 주문번호': 'ORD-EX-100',
        '주문번호': 'ORD-EX-100',
        '쇼핑몰명': '스마트스토어',
        '주문자명': '테스트1',
        '수령자명': '테스트1',
        '수령자주소': '서울',
        '주문일시': '2026-12-25',
        '출고완료일자': '2026-12-26',
        '주문상태': '교환발송완료(022)',
        '사방넷 상품코드': 'SKU-A',
        '사방넷 상품명': '상품 A',
        '사방넷 옵션': '기본',
        '수량': 1,
        '금액(원)': 0,
        '송장번호': '',
      },
      {
        // Row 2: 022 code matching CS direct reship by tracking number (6985-1561-2840) + SKU-A even with new order id
        '사방넷 주문번호': 'SBN-EX-1002',
        '쇼핑몰 주문번호': 'ORD-NEW-999',
        '주문번호': 'ORD-NEW-999',
        '쇼핑몰명': '스마트스토어',
        '주문자명': '테스트2',
        '수령자명': '테스트2',
        '수령자주소': '서울',
        '주문일시': '2026-12-25',
        '출고완료일자': '2026-12-26',
        '주문상태': '022',
        '사방넷 상품코드': 'SKU-A',
        '사방넷 상품명': '상품 A',
        '사방넷 옵션': '기본',
        '수량': 1,
        '금액(원)': 0,
        '송장번호': '698515612840',
      },
      {
        // Row 3: Original normal sale on ORD-EX-100 (different tracking, 출고완료) -> MUST remain ready!
        '사방넷 주문번호': 'SBN-ORIG-100',
        '쇼핑몰 주문번호': 'ORD-EX-100',
        '주문번호': 'ORD-EX-100',
        '쇼핑몰명': '스마트스토어',
        '주문자명': '테스트1',
        '수령자명': '테스트1',
        '수령자주소': '서울',
        '주문일시': '2026-12-20',
        '출고완료일자': '2026-12-21',
        '주문상태': '출고완료',
        '사방넷 상품코드': 'SKU-A',
        '사방넷 상품명': '상품 A',
        '사방넷 옵션': '기본',
        '수량': 1,
        '금액(원)': 15000,
        '송장번호': '1111-2222-3333',
      },
      {
        // Row 4: Normal Sabangnet-routed exchange (022) with NO CS direct reship -> ready & deducts SKU-B!
        '사방넷 주문번호': 'SBN-EX-2001',
        '쇼핑몰 주문번호': 'ORD-NORMAL-EX',
        '주문번호': 'ORD-NORMAL-EX',
        '쇼핑몰명': '스마트스토어',
        '주문자명': '테스트3',
        '수령자명': '테스트3',
        '수령자주소': '서울',
        '주문일시': '2026-12-25',
        '출고완료일자': '2026-12-26',
        '주문상태': '022',
        '사방넷 상품코드': 'SKU-B',
        '사방넷 상품명': '상품 B',
        '사방넷 옵션': '기본',
        '수량': 1,
        '금액(원)': 0,
        '송장번호': '4444-5555-6666',
      },
    ])

    const imported = await importOutboundReflectionBatch({
      userId: WORKSPACE_USER_ID,
      fileName: 'sabangnet-exchange-check.xlsx',
      fileBuffer,
      applyInventory: true,
    })

    expect(imported.batchId).toBeTruthy()
    expect(imported.totalRows).toBe(4)
    expect(imported.readyRows).toBe(2) // Row 3 + Row 4 only!

    const lines = await getOutboundReflectionLines(WORKSPACE_USER_ID, imported.batchId!, { status: 'all' })
    expect(lines).toHaveLength(4)

    // Row 1 & Row 2 are excluded with explicit double-deduction prevention code/message
    expect(lines[0]).toMatchObject({
      sourceOrderNumber: 'SBN-EX-1001',
      claimType: 'exchange',
      reflectionStatus: 'excluded',
      issueCodes: ['cs_reship_already_deducted'],
      issueMessages: [CS_RESHIP_ALREADY_DEDUCTED_MESSAGE],
    })
    expect(lines[1]).toMatchObject({
      sourceOrderNumber: 'SBN-EX-1002',
      claimType: 'exchange',
      reflectionStatus: 'excluded',
      issueCodes: ['cs_reship_already_deducted'],
      issueMessages: [CS_RESHIP_ALREADY_DEDUCTED_MESSAGE],
    })
    // Row 3 is normal sale -> ready
    expect(lines[2]).toMatchObject({
      sourceOrderNumber: 'SBN-ORIG-100',
      claimType: null,
      reflectionStatus: 'ready',
    })
    // Row 4 is normal Sabangnet exchange -> ready with claimType='exchange'
    expect(lines[3]).toMatchObject({
      sourceOrderNumber: 'SBN-EX-2001',
      claimType: 'exchange',
      reflectionStatus: 'ready',
    })

    // Step 3: Apply batch -> ONLY Row 3 (SKU-A: 19->18) and Row 4 (SKU-B: 15->14) deduct!
    const applied = await applyOutboundReflectionBatch(WORKSPACE_USER_ID, imported.batchId!)
    expect(applied).toMatchObject({ applied: 2, excluded: 0, readyRows: 0, done: true })

    const stockRows = await client.query<{ sku: string; total_stock: number; available_stock: number }>(
      `SELECT sku, total_stock, available_stock FROM inventory ORDER BY sku ASC`,
    )
    expect(stockRows.rows).toEqual([
      { sku: 'SKU-A', total_stock: 18, available_stock: 18 },
      { sku: 'SKU-B', total_stock: 14, available_stock: 14 },
    ])
  })

  it('blocks double deduction at apply time when CS direct reship happens AFTER Sabangnet upload and BEFORE apply', async () => {
    // Step 1: Import Sabangnet file BEFORE CS direct reship
    const fileBuffer = await createSabangnetWorkbookBuffer([
      {
        '사방넷 주문번호': 'SBN-LATE-EX-1',
        '쇼핑몰 주문번호': 'ORD-ORDERLESS-200',
        '주문번호': 'ORD-ORDERLESS-200',
        '쇼핑몰명': '펀타스틱B2B',
        '주문자명': '테스트B2B',
        '수령자명': '테스트B2B',
        '수령자주소': '경기',
        '주문일시': '2026-12-26',
        '출고완료일자': '2026-12-27',
        '주문상태': '교환발송완료',
        '사방넷 상품코드': 'SKU-B',
        '사방넷 상품명': '상품 B',
        '사방넷 옵션': '기본',
        '수량': 2,
        '금액(원)': 0,
        '송장번호': '8888-9999-0000',
      },
    ])

    const imported = await importOutboundReflectionBatch({
      userId: WORKSPACE_USER_ID,
      fileName: 'sabangnet-before-cs.xlsx',
      fileBuffer,
      applyInventory: true,
    })
    expect(imported.readyRows).toBe(1)

    // Step 2: Now operator completes CS direct reship on orderless claim (SKU-B: 15 -> 13)
    const csRes = await saveClaimInspection({
      workspaceUserId: WORKSPACE_USER_ID,
      actorId: ACTOR_USER_ID,
      claimId: CLAIM_ORDERLESS_ID,
      input: {
        verdict: 'defective',
        faultParty: 'seller',
        memo: '직접 재발송',
        photos: [],
        inventoryAction: 'no_inventory',
        warehouseZone: null,
        quantities: [],
        reshipDeduction: {
          enabled: true,
          warehouseZone: '1창고',
          trackingNumber: '8888-9999-0000',
          items: [{ sku: 'SKU-B', quantity: 2 }],
        },
      },
    })
    expect(csRes.ok).toBe(true)

    // Step 3: Apply batch -> MUST detect CS direct reship in transaction and exclude without deducting!
    const applied = await applyOutboundReflectionBatch(WORKSPACE_USER_ID, imported.batchId!)
    expect(applied).toMatchObject({ applied: 0, excluded: 1, readyRows: 0, done: true })

    const lines = await getOutboundReflectionLines(WORKSPACE_USER_ID, imported.batchId!, { status: 'excluded' })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({
      sourceOrderNumber: 'SBN-LATE-EX-1',
      reflectionStatus: 'excluded',
      issueCodes: ['cs_reship_already_deducted'],
      issueMessages: [CS_RESHIP_ALREADY_DEDUCTED_MESSAGE],
    })

    const stockRow = await client.query<{ total_stock: number; available_stock: number }>(
      `SELECT total_stock, available_stock FROM inventory WHERE sku = 'SKU-B'`,
    )
    expect(stockRow.rows[0]).toEqual({ total_stock: 13, available_stock: 13 })
  })
})
