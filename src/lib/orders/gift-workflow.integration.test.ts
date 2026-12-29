// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { getTableColumns, getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { NextRequest } from 'next/server'
import * as schema from '@/lib/db/schema'
import {
  claims,
  giftRules,
  inquiries,
  inventory,
  mappingCodes,
  mappingComponents,
  mappingSources,
  marketplaceConnections,
  orderChangeLogs,
  orderItems,
  orderMemos,
  orders,
  products,
  productVariants,
  scanLogs,
  shipmentGroupOrders,
  shipmentGroups,
  shipmentItems,
  shipments,
} from '@/lib/db/schema'

const WORKSPACE_A_OWNER = '00000000-0000-4000-8000-0000000000a1'
const WORKSPACE_A_SUB_ADMIN = '00000000-0000-4000-8000-0000000000a2'
const WORKSPACE_B_OWNER = '00000000-0000-4000-8000-0000000000b1'

const SENTINEL_BUYER = '가명구매자테스트A'
const SENTINEL_RECIPIENT = '가명수령인테스트B'
const SENTINEL_PHONE = '010-0000-1234'
const SENTINEL_ADDR = '가명시 가명구 가명로 100'

const state = vi.hoisted(() => ({
  db: null as unknown,
  authUser: { id: '00000000-0000-4000-8000-0000000000a1' } as { id: string } | null,
  workspaceByActor: {
    '00000000-0000-4000-8000-0000000000a1': '00000000-0000-4000-8000-0000000000a1',
    '00000000-0000-4000-8000-0000000000a2': '00000000-0000-4000-8000-0000000000a1',
    '00000000-0000-4000-8000-0000000000b1': '00000000-0000-4000-8000-0000000000b1',
  } as Record<string, string>,
  allowAccess: true,
  allowEdit: true,
}))

vi.mock('@/lib/db', () => ({
  get db() {
    return state.db
  },
}))

vi.mock('@/lib/auth/server', () => ({
  createClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: state.authUser }, error: null }),
    },
  }),
}))

vi.mock('@/lib/auth/menu-access', () => ({
  assertMenuAccess: async () => {
    if (!state.allowAccess) throw new Error('이 메뉴에 접근할 권한이 없습니다.')
  },
  assertMenuEdit: async () => {
    if (!state.allowEdit) throw new Error('이 메뉴의 수정 권한이 없습니다.')
  },
}))

vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: async (userId: string) => state.workspaceByActor[userId] ?? userId,
}))

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  updateTag: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}))

import { GET as listGiftRulesGet, POST as createGiftRulePost } from '@/app/api/orders/gift-rules/route'
import {
  PATCH as patchGiftRule,
  DELETE as deleteGiftRuleRoute,
} from '@/app/api/orders/gift-rules/[id]/route'
import { POST as applyGiftsPost } from '@/app/api/orders/apply-gifts/route'
import { DELETE as deleteOrderItemRoute } from '@/app/api/orders/[id]/items/[itemId]/route'
import { buildOrderWhereClause, getOrderById, getOrders } from '@/lib/orders/queries'

const client = new PGlite()

const TABLES = [
  marketplaceConnections,
  orders,
  orderItems,
  orderMemos,
  orderChangeLogs,
  giftRules,
  claims,
  shipments,
  shipmentItems,
  shipmentGroups,
  shipmentGroupOrders,
  products,
  productVariants,
  inventory,
  mappingCodes,
  mappingSources,
  mappingComponents,
  inquiries,
  scanLogs,
] as const

const ENUM_SQL_TYPES = new Set([
  'auth_type',
  'connection_status',
  'product_status',
  'order_status',
  'upload_status',
  'claim_type',
  'claim_status',
  'shipment_group_status',
  'inquiry_status',
])

function assertNoPii(payload: unknown) {
  const serialized = JSON.stringify(payload)
  expect(serialized).not.toContain(SENTINEL_BUYER)
  expect(serialized).not.toContain(SENTINEL_RECIPIENT)
  expect(serialized).not.toContain(SENTINEL_PHONE)
  expect(serialized).not.toContain(SENTINEL_ADDR)
}

describe('Gift workflow isolated PGlite integration', () => {
  beforeAll(async () => {
    for (const table of TABLES) {
      const columns = Object.values(getTableColumns(table)).map((col) => {
        let type = col.getSQLType()
        if (ENUM_SQL_TYPES.has(type)) type = 'text'
        const defaultClause =
          col.name === 'id'
            ? ' DEFAULT gen_random_uuid()'
            : col.name === 'created_at' || col.name === 'updated_at' || col.name === 'ordered_at' || col.name === 'requested_at' || col.name === 'scanned_at'
              ? ' DEFAULT now()'
              : col.name === 'is_copy' || col.name === 'is_held'
                ? ' DEFAULT false'
                : col.name === 'is_active'
                  ? ' DEFAULT true'
                  : col.name === 'sku_multiplier' || col.name === 'quantity' || col.name === 'gift_quantity'
                    ? ' DEFAULT 1'
                    : col.name === 'fulfillment_code'
                      ? " DEFAULT 'normal'"
                      : col.name === 'raw_data'
                        ? " DEFAULT '{}'::jsonb"
                        : col.name === 'conditions' || col.name === 'attachments'
                        ? " DEFAULT '[]'::jsonb"
                        : ''
        return `"${col.name}" ${type}${defaultClause}`
      })
      await client.exec(`CREATE TABLE IF NOT EXISTS "${getTableName(table)}" (${columns.join(', ')})`)
    }
    state.db = drizzle(client, { schema })
  })

  beforeEach(async () => {
    state.authUser = { id: WORKSPACE_A_OWNER }
    state.allowAccess = true
    state.allowEdit = true
    const names = TABLES.map((t) => `"${getTableName(t)}"`).join(', ')
    await client.exec(`TRUNCATE ${names};`)
  })

  afterAll(async () => {
    await client.close()
  })

  it('aligns gift-rules GET/POST/PATCH/DELETE with getWorkspaceUserId, enforces workspace boundaries, and returns 401/403', async () => {
    // Seed gift SKU inventory for Workspace A owner
    await client.exec(`
      INSERT INTO inventory (user_id, sku, product_name, option_name, total_stock, available_stock)
      VALUES ('${WORKSPACE_A_OWNER}', 'GIFT-SKU-001', '가명 미니 사은품 파우치', '핑크', 100, 100);
    `)

    // 1) Unauthenticated -> 401
    state.authUser = null
    expect((await listGiftRulesGet()).status).toBe(401)
    expect((await createGiftRulePost(new NextRequest('http://localhost/api/orders/gift-rules', {
      method: 'POST',
      body: JSON.stringify({ name: '차단규칙', conditions: [{ type: 'amount', value: '10000' }], giftSku: 'GIFT-SKU-001' }),
    }))).status).toBe(401)

    // 2) Forbidden menu access / edit -> 403
    state.authUser = { id: WORKSPACE_A_SUB_ADMIN }
    state.allowAccess = false
    expect((await listGiftRulesGet()).status).toBe(403)
    state.allowAccess = true
    state.allowEdit = false
    expect((await createGiftRulePost(new NextRequest('http://localhost/api/orders/gift-rules', {
      method: 'POST',
      body: JSON.stringify({ name: '차단규칙', conditions: [{ type: 'amount', value: '10000' }], giftSku: 'GIFT-SKU-001' }),
    }))).status).toBe(403)

    // 3) Secondary admin in Workspace A creates a rule -> stored under canonical WORKSPACE_A_OWNER
    state.allowEdit = true
    const createRes = await createGiftRulePost(new NextRequest('http://localhost/api/orders/gift-rules', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '3만원 이상 파우치 증정',
        marketplaceId: 'naver',
        conditions: [{ type: 'amount', value: '30000' }],
        giftSku: 'GIFT-SKU-001',
        giftQuantity: 2,
      }),
    }))
    expect(createRes.status).toBe(200)
    const { id: ruleId } = await createRes.json() as { id: string }
    expect(ruleId).toBeTruthy()

    // Canonical owner & secondary admin both see the rule with resolved inventory product/option name
    state.authUser = { id: WORKSPACE_A_OWNER }
    const ownerListRes = await listGiftRulesGet()
    expect(ownerListRes.status).toBe(200)
    const ownerList = await ownerListRes.json()
    expect(ownerList.rules).toHaveLength(1)
    expect(ownerList.rules[0]).toMatchObject({
      id: ruleId,
      name: '3만원 이상 파우치 증정',
      giftSku: 'GIFT-SKU-001',
      giftProductName: '가명 미니 사은품 파우치',
      giftOptionName: '핑크',
      giftQuantity: 2,
    })

    state.authUser = { id: WORKSPACE_A_SUB_ADMIN }
    const subAdminList = await (await listGiftRulesGet()).json()
    expect(subAdminList.rules).toHaveLength(1)
    expect(subAdminList.rules[0].id).toBe(ruleId)

    // 4) Workspace B user cannot view, update (PATCH), or delete (DELETE) Workspace A's rule
    state.authUser = { id: WORKSPACE_B_OWNER }
    const otherList = await (await listGiftRulesGet()).json()
    expect(otherList.rules).toEqual([])

    const crossPatchRes = await patchGiftRule(
      new NextRequest(`http://localhost/api/orders/gift-rules/${ruleId}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: '침해시도' }),
      }),
      { params: Promise.resolve({ id: ruleId }) },
    )
    expect(crossPatchRes.status).toBe(404)

    const crossDeleteRes = await deleteGiftRuleRoute(
      new NextRequest(`http://localhost/api/orders/gift-rules/${ruleId}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: ruleId }) },
    )
    expect(crossDeleteRes.status).toBe(404)

    // Rule in Workspace A remains intact; secondary admin in Workspace A can update & delete it
    state.authUser = { id: WORKSPACE_A_SUB_ADMIN }
    state.allowEdit = false
    expect((await deleteGiftRuleRoute(
      new NextRequest(`http://localhost/api/orders/gift-rules/${ruleId}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: ruleId }) },
    )).status).toBe(403)

    state.allowEdit = true
    const sameWorkspacePatch = await patchGiftRule(
      new NextRequest(`http://localhost/api/orders/gift-rules/${ruleId}`, {
        method: 'PATCH',
        body: JSON.stringify({ giftQuantity: 3 }),
      }),
      { params: Promise.resolve({ id: ruleId }) },
    )
    expect(sameWorkspacePatch.status).toBe(200)

    const sameWorkspaceDelete = await deleteGiftRuleRoute(
      new NextRequest(`http://localhost/api/orders/gift-rules/${ruleId}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: ruleId }) },
    )
    expect(sameWorkspaceDelete.status).toBe(200)
    expect((await sameWorkspaceDelete.json()).deleted).toBe(1)
  })

  it('applies gifts atomically, returns appliedItems without PII, logs gift.applied, preserves idempotency and multi-condition AND, and enriches detail/list queries', async () => {
    const orderMatchId = '00000000-0000-4000-8000-000000000101'
    const orderPartialConditionId = '00000000-0000-4000-8000-000000000102'
    const baseItemMatchId = '00000000-0000-4000-8000-000000000201'
    const baseItemPartialId = '00000000-0000-4000-8000-000000000202'

    await client.exec(`
      INSERT INTO products (id, user_id, internal_sku, name, status)
      VALUES ('00000000-0000-4000-8000-000000000301', '${WORKSPACE_A_OWNER}', 'MAIN-SKU-100', '가명 메인 풍선세트', 'active');

      INSERT INTO inventory (user_id, sku, product_name, option_name, total_stock, available_stock)
      VALUES
        ('${WORKSPACE_A_OWNER}', 'MAIN-SKU-100', '가명 메인 풍선세트', '기본', 50, 50),
        ('${WORKSPACE_A_OWNER}', 'GIFT-PUMP-01', '가명 사은품 핸드펌프', '랜덤컬러', 80, 80);

      INSERT INTO orders (
        id, internal_no, user_id, marketplace_id, marketplace_order_id, status,
        buyer_name, buyer_phone, recipient_name, recipient_phone, shipping_address,
        ordered_at, total_amount, mapped_at
      ) VALUES
        (
          '${orderMatchId}', '10000001', '${WORKSPACE_A_OWNER}', 'naver', 'ORD-GIFT-MATCH-01', 'new',
          '${SENTINEL_BUYER}', '${SENTINEL_PHONE}', '${SENTINEL_RECIPIENT}', '${SENTINEL_PHONE}',
          '{"zipCode":"12345","address1":"${SENTINEL_ADDR}"}'::jsonb,
          '2026-12-28T09:00:00Z', 35000, '2026-12-28T09:10:00Z'
        ),
        (
          '${orderPartialConditionId}', '10000002', '${WORKSPACE_A_OWNER}', 'naver', 'ORD-GIFT-SKIP-02', 'new',
          '${SENTINEL_BUYER}', '${SENTINEL_PHONE}', '${SENTINEL_RECIPIENT}', '${SENTINEL_PHONE}',
          '{"zipCode":"12345","address1":"${SENTINEL_ADDR}"}'::jsonb,
          '2026-12-28T09:05:00Z', 15000, '2026-12-28T09:10:00Z'
        );

      INSERT INTO order_items (id, order_id, marketplace_item_id, product_name, option_text, quantity, unit_price, sku, fulfillment_code)
      VALUES
        ('${baseItemMatchId}', '${orderMatchId}', 'MKT-ITEM-1', '풍선세트 본품', '기본', 1, 35000, 'MAIN-SKU-100', 'normal'),
        ('${baseItemPartialId}', '${orderPartialConditionId}', 'MKT-ITEM-2', '풍선세트 소형', '기본', 1, 15000, 'MAIN-SKU-100', 'normal');
    `)

    // Rule has 2 conditions (amount >= 30000 AND sku == MAIN-SKU-100): must preserve conditions.every(...)
    const createRuleRes = await createGiftRulePost(new NextRequest('http://localhost/api/orders/gift-rules', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '풍선세트 3만원이상 핸드펌프 증정',
        marketplaceId: 'naver',
        conditions: [
          { type: 'amount', value: '30000' },
          { type: 'sku', value: 'MAIN-SKU-100' },
        ],
        giftSku: 'GIFT-PUMP-01',
        giftQuantity: 1,
      }),
    }))
    const { id: ruleId } = await createRuleRes.json() as { id: string }

    // Apply gifts as secondary admin
    state.authUser = { id: WORKSPACE_A_SUB_ADMIN }
    const applyRes = await applyGiftsPost(new NextRequest('http://localhost/api/orders/apply-gifts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderIds: [orderMatchId, orderPartialConditionId] }),
    }))
    expect(applyRes.status).toBe(200)
    const applyBody = await applyRes.json()
    assertNoPii(applyBody)

    expect(applyBody.applied).toBe(1)
    expect(applyBody.skipped).toBe(1)
    expect(applyBody.appliedItems).toHaveLength(1)
    expect(applyBody.appliedItems[0]).toMatchObject({
      orderId: orderMatchId,
      internalNo: '10000001',
      marketplaceId: 'naver',
      marketplaceOrderId: 'ORD-GIFT-MATCH-01',
      ruleId,
      ruleName: '풍선세트 3만원이상 핸드펌프 증정',
      giftSku: 'GIFT-PUMP-01',
      giftProductName: '가명 사은품 핸드펌프',
      giftOptionName: '랜덤컬러',
      giftQuantity: 1,
    })
    const appliedGiftItemId = applyBody.appliedItems[0].itemId as string
    expect(appliedGiftItemId).toBeTruthy()

    // Audit log gift.applied recorded in order_change_logs with actor = sub-admin & user = workspace owner
    const logs = await client.query<{ action: string; user_id: string; actor_id: string; title: string }>(
      `SELECT action, user_id, actor_id, title FROM order_change_logs WHERE order_id = '${orderMatchId}'`,
    )
    expect(logs.rows).toEqual([
      {
        action: 'gift.applied',
        user_id: WORKSPACE_A_OWNER,
        actor_id: WORKSPACE_A_SUB_ADMIN,
        title: '사은품 적용',
      },
    ])

    // Re-running apply-gifts is idempotent (0 duplicate rows, 0 extra logs)
    const secondApply = await (await applyGiftsPost(new NextRequest('http://localhost/api/orders/apply-gifts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orderIds: [orderMatchId, orderPartialConditionId] }),
    }))).json()
    expect(secondApply).toEqual({
      applied: 0,
      skipped: 2,
      appliedItems: [],
    })

    // Verify hasGift filter SQL & getOrders behavior
    const dialect = new PgDialect()
    const withoutHasGiftSql = buildOrderWhereClause({ userId: WORKSPACE_A_OWNER })
      .map((c) => dialect.sqlToQuery(c).sql)
      .join(' AND ')
    expect(withoutHasGiftSql).not.toContain('fulfillment_code')

    const withHasGiftSql = buildOrderWhereClause({ userId: WORKSPACE_A_OWNER, hasGift: true })
      .map((c) => dialect.sqlToQuery(c).sql)
      .join(' AND ')
    expect(withHasGiftSql).toContain('"order_items"."fulfillment_code"')

    const allList = await getOrders({ userId: WORKSPACE_A_OWNER, includeMappingDetails: true })
    expect(allList.total).toBe(2)

    const giftOnlyList = await getOrders({
      userId: WORKSPACE_A_OWNER,
      hasGift: true,
      includeMappingDetails: true,
    })
    expect(giftOnlyList.total).toBe(1)
    expect(giftOnlyList.orders).toHaveLength(1)
    expect(giftOnlyList.orders[0].id).toBe(orderMatchId)
    // Gift SKU in inventory (even without a products row) keeps mappingStatus === 'mapped'
    expect(giftOnlyList.orders[0].mappingStatus).toBe('mapped')
    const giftRowInList = giftOnlyList.orders[0].items.find((i) => i.id === appliedGiftItemId)
    expect(giftRowInList).toMatchObject({
      fulfillmentCode: 'gift',
      sku: 'GIFT-PUMP-01',
      displayName: '가명 사은품 핸드펌프',
    })

    // Verify getOrderById resolves giftRuleName instead of raw gift:<uuid>
    const detail = await getOrderById(orderMatchId, WORKSPACE_A_OWNER)
    const detailGiftItem = detail?.items.find((i) => i.id === appliedGiftItemId)
    expect(detailGiftItem).toMatchObject({
      fulfillmentCode: 'gift',
      sku: 'GIFT-PUMP-01',
      giftRuleName: '풍선세트 3만원이상 핸드펌프 증정',
    })

    // Even if the rule is later deleted from gift_rules, getOrderById still resolves giftRuleName from changeLogs
    await deleteGiftRuleRoute(
      new NextRequest(`http://localhost/api/orders/gift-rules/${ruleId}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: ruleId }) },
    )
    const detailAfterRuleDelete = await getOrderById(orderMatchId, WORKSPACE_A_OWNER)
    expect(detailAfterRuleDelete?.items.find((i) => i.id === appliedGiftItemId)?.giftRuleName).toBe(
      '풍선세트 3만원이상 핸드펌프 증정',
    )
  })

  it('guards DELETE /api/orders/[id]/items/[itemId] against non-gift items, post-shipment statuses, cross-workspace access, and unauthorized users while logging gift.removed', async () => {
    const preShipOrderId = '00000000-0000-4000-8000-000000000401'
    const shippedOrderId = '00000000-0000-4000-8000-000000000402'
    const otherWorkspaceOrderId = '00000000-0000-4000-8000-000000000403'

    const normalItemId = '00000000-0000-4000-8000-000000000501'
    const preShipGiftItemId = '00000000-0000-4000-8000-000000000502'
    const shippedGiftItemId = '00000000-0000-4000-8000-000000000503'
    const otherWorkspaceGiftItemId = '00000000-0000-4000-8000-000000000504'
    const ruleId = '00000000-0000-4000-8000-000000000601'

    await client.exec(`
      INSERT INTO gift_rules (id, user_id, name, condition_type, gift_sku, gift_quantity, is_active)
      VALUES ('${ruleId}', '${WORKSPACE_A_OWNER}', '확인단계 사은품 규칙', 'amount', 'GIFT-SKU-01', 1, true);

      INSERT INTO orders (
        id, internal_no, user_id, marketplace_id, marketplace_order_id, status,
        buyer_name, recipient_name, ordered_at, total_amount
      ) VALUES
        ('${preShipOrderId}', '20000001', '${WORKSPACE_A_OWNER}', 'coupang', 'ORD-CONFIRMED-01', 'confirmed', '${SENTINEL_BUYER}', '${SENTINEL_RECIPIENT}', '2026-12-28T10:00:00Z', 25000),
        ('${shippedOrderId}', '20000002', '${WORKSPACE_A_OWNER}', 'coupang', 'ORD-SHIPPED-01', 'shipped', '${SENTINEL_BUYER}', '${SENTINEL_RECIPIENT}', '2026-12-28T10:00:00Z', 25000),
        ('${otherWorkspaceOrderId}', '20000003', '${WORKSPACE_B_OWNER}', 'coupang', 'ORD-OTHER-WS-01', 'new', '${SENTINEL_BUYER}', '${SENTINEL_RECIPIENT}', '2026-12-28T10:00:00Z', 25000);

      INSERT INTO order_items (id, order_id, marketplace_item_id, product_name, option_text, quantity, unit_price, sku, fulfillment_code)
      VALUES
        ('${normalItemId}', '${preShipOrderId}', 'CP-ITEM-01', '일반 본품', '화이트', 1, 25000, 'MAIN-01', 'normal'),
        ('${preShipGiftItemId}', '${preShipOrderId}', 'gift:${ruleId}', '사은품 스티커팩', '기본', 1, 0, 'GIFT-SKU-01', 'gift'),
        ('${shippedGiftItemId}', '${shippedOrderId}', 'gift:${ruleId}', '사은품 스티커팩', '기본', 1, 0, 'GIFT-SKU-01', 'gift'),
        ('${otherWorkspaceGiftItemId}', '${otherWorkspaceOrderId}', 'gift:${ruleId}', '타워크스페이스 사은품', '기본', 1, 0, 'GIFT-SKU-01', 'gift');
    `)

    const callDelete = (orderId: string, itemId: string) =>
      deleteOrderItemRoute(
        new NextRequest(`http://localhost/api/orders/${orderId}/items/${itemId}`, { method: 'DELETE' }),
        { params: Promise.resolve({ id: orderId, itemId }) },
      )

    // 1) Read-only user -> 403
    state.allowEdit = false
    expect((await callDelete(preShipOrderId, preShipGiftItemId)).status).toBe(403)
    state.allowEdit = true

    // 2) Non-gift normal order item -> 400 blocked!
    const nonGiftRes = await callDelete(preShipOrderId, normalItemId)
    expect(nonGiftRes.status).toBe(400)

    // 3) Already shipped order -> 409 blocked!
    const shippedRes = await callDelete(shippedOrderId, shippedGiftItemId)
    expect(shippedRes.status).toBe(409)

    // 4) Cross-workspace order -> 404 blocked!
    const crossWsRes = await callDelete(otherWorkspaceOrderId, otherWorkspaceGiftItemId)
    expect(crossWsRes.status).toBe(404)

    // Verify all 4 items still exist in DB after blocked attempts
    expect(
      (await client.query<{ cnt: number }>('SELECT count(*)::int AS cnt FROM order_items')).rows[0].cnt,
    ).toBe(4)

    // 5) Pre-shipment gift item deletion by secondary admin -> 200 OK + gift.removed log + zero PII
    state.authUser = { id: WORKSPACE_A_SUB_ADMIN }
    const okRes = await callDelete(preShipOrderId, preShipGiftItemId)
    expect(okRes.status).toBe(200)
    const okJson = await okRes.json()
    assertNoPii(okJson)
    expect(okJson).toEqual({
      deleted: true,
      orderId: preShipOrderId,
      itemId: preShipGiftItemId,
    })

    // Normal item remains intact; only the gift row was deleted
    const remainingPreShipItems = await client.query<{ id: string; fulfillment_code: string }>(
      `SELECT id, fulfillment_code FROM order_items WHERE order_id = '${preShipOrderId}'`,
    )
    expect(remainingPreShipItems.rows).toEqual([{ id: normalItemId, fulfillment_code: 'normal' }])

    // Audit log gift.removed recorded without PII
    const removeLogs = await client.query<{
      action: string
      title: string
      description: string
      user_id: string
      actor_id: string
      before: Record<string, unknown>
    }>(`SELECT action, title, description, user_id, actor_id, before FROM order_change_logs WHERE order_id = '${preShipOrderId}'`)
    expect(removeLogs.rows).toHaveLength(1)
    expect(removeLogs.rows[0]).toMatchObject({
      action: 'gift.removed',
      title: '사은품 삭제',
      user_id: WORKSPACE_A_OWNER,
      actor_id: WORKSPACE_A_SUB_ADMIN,
    })
    expect(removeLogs.rows[0].description).toContain('확인단계 사은품 규칙')
    assertNoPii(removeLogs.rows[0])
  })
})
