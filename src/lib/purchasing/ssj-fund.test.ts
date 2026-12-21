import { readFile } from 'node:fs/promises'
import { beforeAll, afterAll, expect, it, vi } from 'vitest'

const memory = vi.hoisted(() => ({ client: null as unknown as import('@electric-sql/pglite').PGlite }))
vi.mock('@/lib/db', async () => {
  const { PGlite } = await import('@electric-sql/pglite')
  const { drizzle } = await import('drizzle-orm/pglite')
  memory.client = new PGlite()
  const database = drizzle(memory.client)
  return { db: {
    execute: async (query: Parameters<typeof database.execute>[0]) => (await database.execute(query)).rows,
    transaction: (callback: (tx: { execute: typeof database.execute; update: typeof database.update }) => Promise<unknown>) =>
      database.transaction((tx) => callback({
        execute: (async (query: Parameters<typeof database.execute>[0]) => (await tx.execute(query)).rows) as unknown as typeof database.execute,
        update: tx.update.bind(tx),
      })),
  } }
})

import { db } from '@/lib/db'
import { addSsjFundEvent, getSsjFundData, recordSsjBulkPayments, voidSsjFundEvent } from './ssj-fund'
import { voidUnpurchasedFundDebit } from './purchase-fund-ledger'

const workspace = '00000000-0000-4000-8000-000000000001'
const bulk = '00000000-0000-4000-8000-000000000002'
const regular = '00000000-0000-4000-8000-000000000003'
const event = (tail: string) => '00000000-0000-4000-8000-0000000000' + tail
const actor = { userId: workspace, actorId: workspace, memo: null }

beforeAll(async () => {
  await memory.client.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE TABLE products (user_id uuid, internal_sku text, metadata jsonb);
    CREATE TABLE purchase_request_items (id uuid, user_id uuid, status text, sku text,
      product_name text, purchase_management_code text, requested_quantity integer,
      actual_purchase_quantity integer, bulk_payment_pending boolean, bulk_payment_due_date date,
      bulk_payment_deposit_cny numeric, bulk_payment_deposit_paid_at date, payment_paid_at timestamptz, payment_status text);
    CREATE TABLE purchase_fund_entries (id uuid, user_id uuid, entry_type text,
      occurred_on date, created_at timestamptz, details jsonb, voided_at timestamptz);
  `)
  await memory.client.exec(await readFile('supabase/migrations/20261130000000_ssj_fund_events.sql', 'utf8'))
  await memory.client.exec(await readFile('supabase/migrations/20261204021036_ssj_remittance_conversion.sql', 'utf8'))
  await memory.client.exec(await readFile('supabase/migrations/20261204025017_ssj_fund_event_voiding.sql', 'utf8'))
})

afterAll(async () => memory.client.close())

it('uses net CNY deposits to repay advances first and credits only the remainder', async () => {
  const userId = event('81')
  await addSsjFundEvent({ ...actor, userId, eventId: event('82'), kind: 'opening', amount: 100,
    openingDebt: 50, openingAt: '2026-11-30T17:30:00+09:00' })
  const input = { ...actor, userId, eventId: event('83'), kind: 'remittance' as const, amount: 10_000,
    remittance: { currency: 'CNY' as const, feePercent: 1.5 } }
  const partial = { ...input, eventId: event('84'), amount: 20 }
  await addSsjFundEvent(partial)
  const afterPartial = await getSsjFundData(userId)
  expect(afterPartial).toMatchObject({ balanceCents: 10_000, debtCents: 3_030 })
  expect(afterPartial.events.find(({ id }) => id === partial.eventId)).toMatchObject({ accountCents: 0, debtCents: 1_970 })

  await addSsjFundEvent(input)
  await addSsjFundEvent(input)
  const data = await getSsjFundData(userId)
  expect(data).toMatchObject({ balanceCents: 991_970, debtCents: 0 })
  expect(data.monthlyFunding[0]).toMatchObject({ directGrossCents: 1_002_000, directFeeCents: 15_030, remittanceKrw: 0 })
  expect(data.events.find(({ id }) => id === input.eventId)).toMatchObject({ accountCents: 981_970, debtCents: 3_030 })

  await addSsjFundEvent({ ...partial, eventId: event('85') })
  expect(await getSsjFundData(userId)).toMatchObject({ balanceCents: 993_940, debtCents: 0 })
  await voidSsjFundEvent({ ...actor, userId, eventId: input.eventId })
  expect(await getSsjFundData(userId)).toMatchObject({ balanceCents: 11_970, debtCents: 3_030 })
})

it('voids only orphaned, unpriced purchase debits and retains the audit record', async () => {
  await memory.client.exec(`ALTER TABLE purchase_fund_entries
    ADD COLUMN IF NOT EXISTS amount_cny numeric,
    ADD COLUMN IF NOT EXISTS amount_krw numeric DEFAULT 0,
    ADD COLUMN IF NOT EXISTS missing_cost_count integer DEFAULT 0,
    ADD COLUMN IF NOT EXISTS source_purchase_item_id uuid,
    ADD COLUMN IF NOT EXISTS voided_by uuid,
    ADD COLUMN IF NOT EXISTS updated_at timestamptz`)
  const userId = event('71')
  const entryId = event('72')
  const sourceId = event('73')
  await memory.client.query(`INSERT INTO purchase_fund_entries
    (id, user_id, entry_type, occurred_on, created_at, details, missing_cost_count, source_purchase_item_id)
    VALUES ($1, $2, 'purchase_debit', '2026-12-03', now(), $3, 1, $4)`,
    [entryId, userId, JSON.stringify({ lines: [{ sku: '112553-0013', sourcePurchaseItemId: sourceId, totalCostYuan: null }] }), sourceId])
  const input = { userId, actorId: workspace, entryId }
  await memory.client.query('INSERT INTO purchase_request_items (id, user_id) VALUES ($1, $2)', [sourceId, userId])
  expect(await voidUnpurchasedFundDebit(input)).toBeNull()
  await memory.client.query('DELETE FROM purchase_request_items WHERE id = $1', [sourceId])
  expect(await voidUnpurchasedFundDebit({ ...input, userId: workspace })).toBeNull()
  expect(await voidUnpurchasedFundDebit(input)).toEqual({ id: entryId })
  expect(await voidUnpurchasedFundDebit(input)).toBeNull()
  const audit = await memory.client.query('SELECT voided_by FROM purchase_fund_entries WHERE id = $1 AND voided_at IS NOT NULL', [entryId])
  expect(audit.rows).toEqual([{ voided_by: workspace }])
})

it('preserves old debits, charges an older carried request, and persists a bulk payment after the source is removed', async () => {
  await memory.client.query(`INSERT INTO products VALUES ($1, 'A', '{"esa009m":{"신규원가(元)":"25"}}')`, [workspace])
  await memory.client.query(`INSERT INTO purchase_request_items VALUES
    ($1,$3,'purchase_completed','A','테스트 상품','bulk',120,120,true,'2026-12-10',0,null,null,'pending'),
    ($2,$3,'purchased','A','테스트 상품','regular',1,null,false,null,0,null,null,'pending')
  `, [bulk, regular, workspace])
  const lines = (id: string, code: string, amount: number | null, quantity: number) => JSON.stringify({
    lines: [{ sourcePurchaseItemId: id, purchaseManagementCode: code, sku: 'A', productName: '테스트 상품', quantity, totalCostYuan: amount }],
  })
  await memory.client.query(`INSERT INTO purchase_fund_entries VALUES
    ($1,$2,'purchase_debit','2026-11-23','2026-11-23T00:00Z',$3,null),
    ($4,$2,'purchase_debit','2026-11-20','2026-11-20T00:00Z',$5,null)
  `, [event('11'), workspace, lines(bulk, 'bulk', 3000, 120), event('12'), lines(event('13'), 'old', 1000, 10)])

  expect((await getSsjFundData(workspace)).balanceCents).toBeNull()
  await addSsjFundEvent({ ...actor, eventId: event('10'), kind: 'opening', amount: 20_000, openingDebt: 60_000, openingAt: '2026-11-30T17:30:00+09:00' })
  expect((await getSsjFundData(workspace)).balanceCents).toBe(2_000_000)
  const add = { ...actor, eventId: event('20'), kind: 'advance' as const, amount: 30_000 }
  await addSsjFundEvent(add)
  await addSsjFundEvent(add)
  expect((await getSsjFundData(workspace)).debtCents).toBe(9_000_000)

  await memory.client.query("UPDATE purchase_request_items SET status='purchase_completed' WHERE id=$1", [regular])
  await memory.client.query(`INSERT INTO purchase_fund_entries VALUES
    ($1,$2,'purchase_debit','2026-11-29','2026-12-01T00:00Z',$3,null)
  `, [event('14'), workspace, lines(regular, 'regular', 25, 1)])
  expect((await getSsjFundData(workspace)).balanceCents).toBe(4_997_500)

  await memory.client.query(`INSERT INTO purchase_fund_entries VALUES
    ($1,$2,'purchase_debit','2026-12-03','2026-12-03T00:00Z',$3,null)
  `, [event('15'), workspace, lines(event('16'), 'missing', null, 30)])
  expect(await getSsjFundData(workspace)).toMatchObject({ balanceCents: 4_997_500, unknownDebits: 1 })

  await memory.client.query("UPDATE purchase_request_items SET bulk_payment_pending=false, payment_status='paid', payment_paid_at='2026-12-10T00:00Z' WHERE id=$1", [bulk])
  await recordSsjBulkPayments(db, workspace, [bulk])
  await memory.client.query('DELETE FROM purchase_request_items WHERE id=$1', [bulk])
  const settled = await getSsjFundData(workspace)
  expect(settled.pending).toHaveLength(0)
  expect(settled.balanceCents).toBe(4_697_500)
  const remittance = {
    ...actor, eventId: event('21'), kind: 'remittance' as const, amount: 21_000_000,
    remittance: { referenceRate: 200, feePercent: 1 },
  }
  await addSsjFundEvent(remittance)
  await addSsjFundEvent(remittance)
  const remitted = await getSsjFundData(workspace)
  expect(remitted.balanceCents).toBe(14_597_500)
  expect(remitted.debtCents).toBe(9_000_000)
  expect(remitted.events.find(({ id }) => id === event('21'))).toMatchObject({
    accountCents: 9_900_000, debtCents: 0,
    remittanceConversion: {
      amountKrw: 21_000_000, rateKrwPerYuan: 210, feePercent: 1,
      grossCents: 10_000_000, feeCents: 100_000, netCents: 9_900_000,
    },
  })
  expect(remitted.monthlyFunding[0].remittanceKrw).toBe(21_000_000)
  expect(await voidSsjFundEvent({ ...actor, eventId: event('10') })).toContain('기초 정산')
  await voidSsjFundEvent({ ...actor, userId: event('30'), eventId: event('21') })
  expect((await getSsjFundData(workspace)).balanceCents).toBe(14_597_500)
  await voidSsjFundEvent({ ...actor, eventId: event('21') })
  await voidSsjFundEvent({ ...actor, eventId: event('21') })
  await addSsjFundEvent(remittance)
  const afterDeletion = await getSsjFundData(workspace)
  expect(afterDeletion.balanceCents).toBe(4_697_500)
  expect(afterDeletion.monthlyFunding[0].remittanceKrw).toBe(0)
  expect(afterDeletion.events.some(({ id }) => id === event('21'))).toBe(false)
  const audit = await memory.client.query<{ voided_by: string }>(
    'SELECT voided_by FROM ssj_fund_events WHERE workspace_id = $1 AND event_id = $2 AND voided_at IS NOT NULL',
    [workspace, event('21')],
  )
  expect(audit.rows).toEqual([{ voided_by: workspace }])
})

it('groups all transfers by Korean calendar month and includes the repaid portion of remittances', async () => {
  const anotherWorkspace = event('30')
  await memory.client.query(`INSERT INTO ssj_fund_events
    (workspace_id, event_id, kind, account_cents, debt_cents, occurred_at, created_by)
    VALUES
      ($1, $2, 'opening', 1000, 3000, '2026-10-01T00:00Z', $1),
      ($1, $3, 'advance', 2500, 2500, '2026-11-30T14:59Z', $1),
      ($1, $4, 'remittance', 1500, 5500, '2026-11-30T15:00Z', $1),
      ($1, $5, 'remittance', 2000, 0, '2026-12-01T03:00Z', $1)
  `, [anotherWorkspace, event('31'), event('32'), event('33'), event('34')])
  expect((await getSsjFundData(anotherWorkspace)).monthlyFunding).toEqual([
    { month: '2026-12', remittanceKrw: 0, unknownRemittanceKrw: 2, advanceCents: 0 },
    { month: '2026-11', remittanceKrw: 0, unknownRemittanceKrw: 0, advanceCents: 2500 },
  ])
  expect(await voidSsjFundEvent({ userId: anotherWorkspace, actorId: anotherWorkspace, eventId: event('32') }))
    .toContain('SSJ 상환액')
})

it('adds registered bulk balances and due dates without double-counting the Ecount request', async () => {
  const userId = event('91')
  const id = event('92')
  await memory.client.query(`INSERT INTO products VALUES ($1, 'A', '{"esa009m":{"신규원가(元)":"25"}}')`, [userId])
  await memory.client.query(`INSERT INTO purchase_request_items VALUES
    ($1,$2,'purchase_completed','A','대량 상품','bulk',120,120,true,'2026-12-10',200,null,null,'pending')`,
  [id, userId])
  await addSsjFundEvent({ ...actor, userId, eventId: event('93'), kind: 'opening', amount: 10_000,
    openingAt: '2026-11-30T17:30:00+09:00' })
  const raw = await import('./ssj-ecount-fund')
  const rawData = vi.spyOn(raw, 'getSsjEcountPurchasing').mockResolvedValue({
    debitCents: 50_000, unknownDebits: 0, monthlyPayments: [],
    pending: [
      { key: '["bulk","A"]', name: '원본 대량 상품', code: 'bulk', bulk: false, due: null, amountCents: 300_000 },
      { key: '["regular","A"]', name: '일반 상품', code: 'regular', bulk: false, due: null, amountCents: 10_000 },
    ],
  })
  try {
    const data = await getSsjFundData(userId, { useEcount: true })
    expect(data.balanceCents).toBe(950_000)
    expect(data.pending).toEqual([
      expect.objectContaining({ code: 'regular', bulk: false, amountCents: 10_000 }),
      expect.objectContaining({ code: 'bulk', bulk: true, due: '2026-12-10', amountCents: 280_000 }),
    ])
  } finally {
    rawData.mockRestore()
  }
})

it('subtracts confirmed bulk payments in Ecount mode and replaces same-order estimated costs', async () => {
  const userId = event('94')
  const key = JSON.stringify(['20261123-110151-5', 'A'])
  await memory.client.query(`INSERT INTO products VALUES ($1, 'A', '{"esa009m":{"신규원가(元)":"25"}}')`, [userId])
  await addSsjFundEvent({ ...actor, userId, eventId: event('95'), kind: 'opening', amount: 40_000,
    openingAt: '2026-11-30T17:30:00+09:00' })
  await memory.client.query(`
    INSERT INTO ssj_fund_bulk_payments (workspace_id, purchase_key, amount_cents, paid_at)
    VALUES ($1, $2, 3080000, '2026-12-15T01:47Z')
  `, [userId, key])
  const files = await import('./ecount-raw-files')
  const rawFiles = vi.spyOn(files, 'getStoredEcountRawFiles').mockResolvedValue([
    { kind: 'purchaseRequest' },
  ] as Awaited<ReturnType<typeof files.getStoredEcountRawFiles>>)
  const sync = await import('./ecount-purchasing-sync')
  const snapshot = vi.spyOn(sync, 'parseEcountPurchasingSnapshot')
  try {
    for (const purchaseManagementCode of ['20261123-110151-5', '20261203-110151-5']) {
      snapshot.mockResolvedValue({
        activeRequests: [{ purchaseManagementCode: '20261123-110151-5', sku: 'A', requestedQuantity: 1 }],
        purchaseCompleted: [{ purchaseManagementCode, sku: 'A', quantity: 1, purchaseDate: '2026-12-01' }],
      } as Awaited<ReturnType<typeof sync.parseEcountPurchasingSnapshot>>)
      const data = await getSsjFundData(userId, { useEcount: true })
      expect(data.balanceCents).toBe(purchaseManagementCode.startsWith('202611') ? 920_000 : 917_500)
      expect(data.pending).toEqual([])
      expect(data.monthlyPayments).toEqual([{
        month: '2026-12',
        amountCents: purchaseManagementCode.startsWith('202611') ? 3_080_000 : 3_082_500,
        count: purchaseManagementCode.startsWith('202611') ? 1 : 2,
        unknown: 0,
      }])
    }

    await memory.client.query('UPDATE ssj_fund_bulk_payments SET purchase_key = $2 WHERE workspace_id = $1',
      [userId, JSON.stringify(['20261203-110151-5', 'A'])])
    expect((await getSsjFundData(userId, { useEcount: true })).balanceCents).toBe(920_000)
  } finally {
    snapshot.mockRestore()
    rawFiles.mockRestore()
  }
})

it.each([
  ['86', 60_000, 0, 6_000_000, 6_950_858],
  ['88', 150_000, 2_049_142, 12_950_858, 0],
])('applies a company USD remittance to advances first (%s)', async (tail, openingDebt, remainingDebt, repayment, credit) => {
  const userId = event(tail)
  await addSsjFundEvent({ ...actor, userId, eventId: event('90'), kind: 'opening', amount: 100, openingDebt })
  const incoming = {
    ...actor, userId, eventId: event('91'), kind: 'remittance' as const, amount: 26_904_000,
    remittance: { usdRates: { krwPerUsd: 1345.20, cnyPerUsd: 6.6857, chinaFeeCny: 200 }, feePercent: 3 },
  }
  await addSsjFundEvent(incoming)
  await addSsjFundEvent(incoming)
  const data = await getSsjFundData(userId)
  expect(data).toMatchObject({ debtCents: remainingDebt, balanceCents: 10_000 + credit })
  expect(data.events.find(({ id }) => id === incoming.eventId)).toMatchObject({
    accountCents: credit, debtCents: repayment, remittanceConversion: { netCents: 12_950_858 },
  })
  expect(data.monthlyFunding[0].remittanceKrw).toBe(26_904_000)
})
