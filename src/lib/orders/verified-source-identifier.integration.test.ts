import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { getTableColumns, getTableName } from 'drizzle-orm'
import { claims, inventory, mappingCodes, mappingComponents, mappingSources, marketplaceConnections, orderChangeLogs, orderItems, orderItemSourceIdentifiers, orders, products, productVariants, shipments } from '@/lib/db/schema'

const state = vi.hoisted(() => ({ db: null as unknown, allowed: true, workspace: '00000000-0000-4000-8000-000000000001' }))
vi.mock('@/lib/db', () => ({ get db() { return state.db } }))
vi.mock('@/lib/auth/current-user', () => ({ getCurrentUser: async () => ({ id: '00000000-0000-4000-8000-000000000010', mustChangePassword: false }) }))
vi.mock('@/lib/auth/menu-access', () => ({ getUserMenuAccess: async () => state.allowed ? { superAdmin: true, allowedMenus: null } : null }))
vi.mock('@/lib/admin-accounts/queries', () => ({ getWorkspaceUserId: async () => state.workspace }))
vi.mock('@/lib/orders/legacy-funtastic-20261228', () => ({ isApprovedLegacyItem: (input: { orderId: string; itemId: string; orderNumber: string; sourceItemId: string; marketplaceProductId: string }) => input.orderId === '00000000-0000-4000-8000-000000000002' && input.itemId === '00000000-0000-4000-8000-000000000003' && input.orderNumber === 'fictional-1' && input.sourceItemId === 'source-line-1' && input.marketplaceProductId === '123' }))
import { POST } from '@/app/api/orders/verified-source-identifier/route'
import { POST as findCandidate } from '@/app/api/orders/name-mapping-candidate/route'
import { safeRematchOrders } from './manual-mapping'

const client = new PGlite()
const workspace = state.workspace
const orderId = '00000000-0000-4000-8000-000000000002'
const itemId = '00000000-0000-4000-8000-000000000003'
const codeId = '00000000-0000-4000-8000-000000000004'
const input = { orderId, itemId, orderNumber: 'fictional-1', marketplaceId: 'funtastic-b2b', productName: 'fixture product', optionText: 'blue', quantity: 2, marketplaceProductId: '123', sourceItemId: 'source-line-1', sourceAccount: 'fixture-account', sourceItems: [{ sourceItemId: 'source-line-1', productName: 'fixture product', optionText: 'blue', quantity: 2, marketplaceProductId: '123' }] }
async function post(data: object) { return POST(new Request('http://localhost/api/orders/verified-source-identifier', { method: 'POST', body: JSON.stringify(data) })) }
async function candidate() { return findCandidate(new Request('http://localhost/api/orders/name-mapping-candidate', { method: 'POST', body: JSON.stringify({ orderId, itemId }) })) }

beforeAll(async () => {
  for (const table of [orders, orderItems, shipments, orderChangeLogs, claims, mappingCodes, mappingSources, mappingComponents, marketplaceConnections, inventory, products, productVariants, orderItemSourceIdentifiers]) {
    const columns = Object.values(getTableColumns(table)).map(col => {
      let type = col.getSQLType()
      if (['order_status', 'upload_status', 'claim_type', 'claim_status', 'product_status', 'auth_type', 'connection_status'].includes(type)) type = 'text'
      return `"${col.name}" ${type}${col.name === 'id' ? ' DEFAULT gen_random_uuid()' : ''}`
    })
    await client.exec(`CREATE TABLE "${getTableName(table)}" (${columns.join(', ')})`)
  }
  await client.exec('CREATE UNIQUE INDEX evidence_item ON order_item_source_identifiers(order_item_id); CREATE UNIQUE INDEX evidence_source ON order_item_source_identifiers(user_id, marketplace_id, source_account, source_item_id)')
  state.db = drizzle(client)
})
beforeEach(async () => {
  state.workspace = workspace; state.allowed = true
  await client.exec(`TRUNCATE orders, order_items, shipments, order_change_logs, claims, mapping_codes, mapping_sources, mapping_components, marketplace_connections, inventory, products, product_variants, order_item_source_identifiers;
    INSERT INTO marketplace_connections (id,user_id,marketplace_id,store_alias,status) VALUES ('00000000-0000-4000-8000-000000000009','${workspace}','funtastic-b2b','fixture-account','connected');
    INSERT INTO orders (id, user_id, connection_id, marketplace_id, marketplace_order_id, status, is_copy, recipient_name, raw_data) VALUES ('${orderId}', '${workspace}', '00000000-0000-4000-8000-000000000009', 'funtastic-b2b', 'fictional-1', 'new', true, 'private fixture', '{"itemSplit":{"partIndex":2}}');
    INSERT INTO order_items (id, order_id, product_name, option_text, quantity, unit_price, sku_multiplier) VALUES ('${itemId}', '${orderId}', 'fixture product', 'blue', 2, 100, 1);
    INSERT INTO mapping_codes (id, user_id, code, name, is_active) VALUES ('${codeId}', '${workspace}', 'CODE', 'fixture product', true);
    INSERT INTO mapping_sources (id, user_id, marketplace_id, marketplace_product_id, marketplace_option_id, mapping_code_id, product_name_snapshot, option_name_snapshot) VALUES (gen_random_uuid(), '${workspace}', 'funtastic-b2b', '123', 'blue', '${codeId}', 'fixture product', 'blue');
    INSERT INTO mapping_components (id, user_id, mapping_code_id, sku, quantity) VALUES (gen_random_uuid(), '${workspace}', '${codeId}', 'SKU-1', 1);
    INSERT INTO inventory (id, user_id, sku, product_name, option_name) VALUES (gen_random_uuid(), '${workspace}', 'SKU-1', 'fixture product', 'blue');`)
})
afterAll(async () => { await client.close() })

describe('isolated verified source identifier', () => {
  it('preserves split source, is idempotent, and rematches using the same identifier for the locked snapshot', async () => {
    const before = (await client.query('SELECT * FROM orders')).rows[0]
    const preview = await (await post(input)).json()
    expect(preview).toMatchObject({ applied: false, canApply: true, sku: 'SKU-1' })
    expect(JSON.stringify(preview)).not.toContain('private fixture')
    expect((await post({ ...input, apply: true, previewToken: preview.previewToken })).status).toBe(200)
    expect(await (await post({ ...input, apply: true, previewToken: preview.previewToken })).json()).toMatchObject({ alreadyLinked: true })
    expect((await client.query('SELECT count(*)::int AS n FROM order_item_source_identifiers')).rows[0]).toEqual({ n: 1 })
    const result = await safeRematchOrders(workspace, workspace, [orderId])
    expect(result.matchedOrders).toBe(1)
    const after = (await client.query('SELECT * FROM orders')).rows[0] as Record<string, unknown>
    for (const field of ['id', 'status', 'is_copy', 'raw_data', 'recipient_name']) expect(after[field]).toEqual((before as Record<string, unknown>)[field])
    expect((await client.query('SELECT marketplace_item_id, product_name, option_text, quantity, locked_sku, locked_quantity FROM order_items')).rows[0]).toEqual({ marketplace_item_id: null, product_name: 'fixture product', option_text: 'blue', quantity: 2, locked_sku: 'SKU-1', locked_quantity: 2 })
  })
  it('blocks workspace, option, status, mapping, and stale preview conflicts without writes', async () => {
    state.workspace = '00000000-0000-4000-8000-000000000099'; expect((await post(input)).status).toBe(409); state.workspace = workspace
    state.allowed = false; expect((await post(input)).status).toBe(403); state.allowed = true
    expect((await post({ ...input, optionText: 'red' })).status).toBe(409)
    expect((await post({ ...input, sourceItems: [...input.sourceItems, input.sourceItems[0]] })).status).toBe(409)
    const preview = await (await post(input)).json()
    await client.exec(`UPDATE mapping_components SET quantity = 2`)
    expect((await post({ ...input, apply: true, previewToken: preview.previewToken })).status).toBe(409)
    await client.exec(`UPDATE mapping_components SET quantity = 1; UPDATE orders SET status = 'shipped'`)
    expect((await post(input)).status).toBe(409)
    expect((await client.query('SELECT count(*)::int AS n FROM order_item_source_identifiers')).rows[0]).toEqual({ n: 0 })
  })
  it('shows only a unique exact name and option without allowing unverified accounts to link', async () => {
    await client.exec('UPDATE orders SET connection_id = NULL')
    expect(await (await candidate()).json()).toMatchObject({ candidate: 'SKU-1', candidateCount: 1, accountVerified: false, canApply: false, reason: 'ACCOUNT_UNVERIFIED' })
    expect((await post(input)).status).toBe(409)
    await client.exec(`INSERT INTO inventory (id, user_id, sku, product_name, option_name) VALUES (gen_random_uuid(), '${workspace}', 'SKU-2', 'fixture product', 'blue')`)
    expect(await (await candidate()).json()).toMatchObject({ candidate: null, candidateCount: 2, canApply: false })
    await client.exec(`UPDATE orders SET connection_id = '00000000-0000-4000-8000-000000000009'`)
    expect((await post({ ...input, sourceAccount: 'another-account' })).status).toBe(409)
  })
  it('permits only the owner-confirmed Excel batch and does not depend on API status', async () => {
    await client.exec(`UPDATE orders SET connection_id = NULL, raw_data = '{"itemSplit":{"partIndex":2,"splitAt":"2026-12-28T03:15:58.999Z"},"sourceFileName":"09_funtastic_b2b.xlsx","collectionSource":"order-excel"}'`)
    const attested = { ...input, sourceAccount: 'admin', ownerConfirmedSingleAccount: true }
    expect((await post(attested)).status).toBe(409)
    await client.exec(`UPDATE orders SET raw_data = '{"itemSplit":{"partIndex":2,"splitAt":"2026-12-28T03:17:00.000Z"},"sourceFileName":"09_funtastic_b2b.xlsx","collectionSource":"order-excel"}'`)
    expect((await post(attested)).status).toBe(409)
    await client.exec(`UPDATE orders SET raw_data = '{"itemSplit":{"partIndex":2,"splitAt":"2026-12-28T03:15:59.434Z"},"sourceFileName":"09_funtastic_b2b.xlsx","collectionSource":"order-excel"}'`)
    expect((await post(attested)).status).toBe(200)
    await client.exec(`UPDATE orders SET connection_id = NULL, raw_data = '{"itemSplit":{"partIndex":2,"splitAt":"2026-12-28T03:16:30.000Z"},"sourceFileName":"09_funtastic_b2b.xlsx","collectionSource":"order-excel"}'`)
    expect((await post(input)).status).toBe(409)
    expect((await post({ ...attested, sourceItemId: 'other', sourceItems: [{ ...input.sourceItems[0], sourceItemId: 'other' }] })).status).toBe(409)
    expect((await post({ ...attested, orderNumber: 'other' })).status).toBe(409)
    const preview = await (await post(attested)).json()
    expect(preview.canApply).toBe(true)
    await client.exec("UPDATE marketplace_connections SET status = 'error'")
    expect((await post({ ...attested, apply: true, previewToken: preview.previewToken })).status).toBe(200)
    expect((await client.query('SELECT connection_id, raw_data FROM orders')).rows[0]).toEqual({ connection_id: null, raw_data: { itemSplit: { partIndex: 2, splitAt: '2026-12-28T03:16:30.000Z' }, sourceFileName: '09_funtastic_b2b.xlsx', collectionSource: 'order-excel' } })
  })
  it('blocks identifier attachment when exact name and option match multiple SKUs', async () => {
    await client.exec(`INSERT INTO inventory (id, user_id, sku, product_name, option_name) VALUES (gen_random_uuid(), '${workspace}', 'SKU-2', 'fixture product', 'blue')`)
    expect((await post(input)).status).toBe(409)
    expect((await client.query('SELECT count(*)::int AS n FROM order_item_source_identifiers')).rows[0]).toEqual({ n: 0 })
  })
  it('matches punctuation and internal suffix variants only when they resolve to one SKU', async () => {
    await client.exec(`
      UPDATE inventory SET product_name = 'fixture product_18제곱미터', option_name = 'blue<10개입>';
      UPDATE order_items SET product_name = 'fixture product', option_text = 'blue (10개입)';
      UPDATE mapping_sources SET product_name_snapshot = NULL, option_name_snapshot = 'blue (10개입)', marketplace_option_id = 'blue (10개입)';
    `)
    const variantInput = {
      ...input,
      productName: 'fixture product',
      optionText: 'blue (10개입)',
      sourceItems: [{ ...input.sourceItems[0], productName: 'fixture product', optionText: 'blue (10개입)' }],
    }
    const preview = await (await post(variantInput)).json()
    expect(preview).toMatchObject({ applied: false, canApply: true, sku: 'SKU-1' })

    // Different number must NOT match.
    await client.exec(`UPDATE inventory SET option_name = 'blue<20개입>'`)
    expect((await post(variantInput)).status).toBe(409)

    // Two SKUs normalizing to the same key must still fail closed.
    await client.exec(`
      UPDATE inventory SET product_name = 'fixture product_집정리', option_name = 'blue<10개입>';
      INSERT INTO inventory (id, user_id, sku, product_name, option_name) VALUES (gen_random_uuid(), '${workspace}', 'SKU-2', 'fixture product_재고관리용', 'blue(10개입)');
    `)
    expect((await post(variantInput)).status).toBe(409)
    expect((await client.query('SELECT count(*)::int AS n FROM order_item_source_identifiers')).rows[0]).toEqual({ n: 0 })
  })
  it('does not reuse evidence after the mapping component changes', async () => {
    const preview = await (await post(input)).json()
    expect((await post({ ...input, apply: true, previewToken: preview.previewToken })).status).toBe(200)
    await client.exec('UPDATE mapping_components SET quantity = 2')
    const result = await safeRematchOrders(workspace, workspace, [orderId])
    expect(result.matchedOrders).toBe(0)
    expect((await client.query('SELECT locked_sku FROM order_items')).rows[0]).toEqual({ locked_sku: null })
  })
  it('rejects a second item or a reused marketplace source line', async () => {
    await client.exec(`INSERT INTO order_items (id, order_id, product_name, option_text, quantity, unit_price) VALUES ('00000000-0000-4000-8000-000000000008', '${orderId}', 'other', 'red', 1, 100)`)
    expect((await post(input)).status).toBe(409)
    await client.exec("DELETE FROM order_items WHERE id = '00000000-0000-4000-8000-000000000008'")
    const preview = await (await post(input)).json()
    expect((await post({ ...input, apply: true, previewToken: preview.previewToken })).status).toBe(200)
    await client.exec(`INSERT INTO orders (id, user_id, connection_id, marketplace_id, marketplace_order_id, status, is_copy, raw_data) VALUES ('00000000-0000-4000-8000-000000000006', '${workspace}', '00000000-0000-4000-8000-000000000009', 'funtastic-b2b', 'fictional-2', 'new', true, '{"itemSplit":{"partIndex":3}}'); INSERT INTO order_items (id, order_id, product_name, option_text, quantity, unit_price) VALUES ('00000000-0000-4000-8000-000000000007', '00000000-0000-4000-8000-000000000006', 'fixture product', 'blue', 2, 100)`)
    const other = { ...input, orderId: '00000000-0000-4000-8000-000000000006', itemId: '00000000-0000-4000-8000-000000000007', orderNumber: 'fictional-2' }
    const otherPreview = await (await post(other)).json()
    expect((await post({ ...other, apply: true, previewToken: otherPreview.previewToken })).status).toBe(409)
    expect((await client.query('SELECT count(*)::int AS n FROM order_item_source_identifiers')).rows[0]).toEqual({ n: 1 })
  })
})
