import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { calculatePurchaseCosts } from './purchase-costs'
import { calculateSsjDirectDeposit, calculateSsjRemittance, splitSsjDirectDeposit, type SsjDepositConversion } from './ssj-remittance'

type Executor = Pick<typeof db, 'execute'>
type Kind = 'opening' | 'advance' | 'remittance' | 'other'
type EventRow = {
  event_id: string
  kind: Kind
  account_cents: string
  debt_cents: string
  occurred_at: string
  memo: string | null
  opening_unpaid_keys: string[]
  remittance_conversion: SsjDepositConversion | null
}
type PurchaseRow = {
  id: string
  status: string
  sku: string
  product_name: string
  purchase_management_code: string | null
  requested_quantity: number
  actual_purchase_quantity: number | null
  special: string | null
  normal: string | null
  bulk_payment_pending: boolean
  bulk_payment_due_date: string | null
  bulk_payment_deposit_cny: string
  bulk_payment_deposit_paid_at: string | null
  payment_paid_at: string | null
  payment_status: string | null
}
type DebitLine = {
  sourcePurchaseItemId?: string
  purchaseManagementCode?: string
  sku?: string
  totalCostYuan?: number | null
}
type DebitRow = {
  occurred_on: string
  created_at: string
  details: { lines?: DebitLine[] } | null
}

function outstandingAdvanceCents(events: EventRow[]) {
  return events.reduce((sum, event) =>
    sum + (event.kind === 'remittance' ? -1 : 1) * Number(event.debt_cents), 0)
}

const cents = (amount: number) => Math.round(amount * 100)
const dayInKorea = (timestamp: string) => new Date(new Date(timestamp).getTime() + 9 * 3600000).toISOString().slice(0, 10)
const identity = (code: string | null | undefined, sku: string | undefined, id: string | undefined) =>
  code?.trim() && sku?.trim() ? JSON.stringify([code.trim(), sku.trim()]) : id ?? null
const rowKey = (row: PurchaseRow) => identity(row.purchase_management_code, row.sku, row.id)!
const lineKey = (line: DebitLine) => identity(line.purchaseManagementCode, line.sku, line.sourcePurchaseItemId)

async function loadPurchases(executor: Executor, userId: string, ids?: string[]) {
  return executor.execute<PurchaseRow>(sql`
    SELECT i.id, i.status, i.sku, i.product_name, i.purchase_management_code,
      i.requested_quantity, i.actual_purchase_quantity,
      p.metadata->'esa009m'->>'특가(元)' AS special,
      p.metadata->'esa009m'->>'신규원가(元)' AS normal,
      i.bulk_payment_pending, i.bulk_payment_due_date, i.bulk_payment_deposit_cny,
      i.bulk_payment_deposit_paid_at, i.payment_paid_at, i.payment_status
    FROM purchase_request_items i
    LEFT JOIN products p ON p.user_id = i.user_id AND p.internal_sku = i.sku
    WHERE i.user_id = ${userId}::uuid AND i.status <> 'requested'
      AND (i.status = 'purchased' OR i.bulk_payment_pending OR i.payment_status = 'paid')
      ${ids ? sql`AND i.id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})` : sql``}
  `)
}

function purchaseAmount(row: PurchaseRow) {
  const total = calculatePurchaseCosts({
    requestedQuantity: row.actual_purchase_quantity ?? row.requested_quantity,
    specialPriceCny: row.special,
    newCostCny: row.normal,
  }).totalCostYuan
  return total === null ? null : Math.max(0, cents(total) - cents(Number(row.bulk_payment_deposit_cny || 0)))
}

function depositSinceOpening(row: PurchaseRow, openingDay: string | null) {
  return openingDay && row.bulk_payment_deposit_paid_at && row.bulk_payment_deposit_paid_at > openingDay
    ? cents(Number(row.bulk_payment_deposit_cny || 0)) : 0
}

function paidAmount(row: PurchaseRow, openingDay: string | null) {
  const remaining = purchaseAmount(row)
  return remaining === null ? null : remaining + depositSinceOpening(row, openingDay)
}

function pendingPurchases(rows: PurchaseRow[]) {
  const pending = new Map<string, PurchaseRow>()
  for (const row of rows) {
    if (row.payment_status === 'paid' || (!row.bulk_payment_pending && row.status !== 'purchased')) continue
    const key = rowKey(row)
    if (!pending.has(key) || row.bulk_payment_pending) pending.set(key, row)
  }
  return [...pending.values()]
}

async function loadEvents(executor: Executor, userId: string) {
  return executor.execute<EventRow>(sql`
    SELECT event_id, kind, account_cents, debt_cents, occurred_at, memo, opening_unpaid_keys, remittance_conversion
    FROM public.ssj_fund_events WHERE workspace_id = ${userId}::uuid AND voided_at IS NULL
    ORDER BY created_at, event_id
  `)
}

export async function getSsjFundData(userId: string, options: { useEcount?: boolean } = {}) {
  const [events, purchases, debits, bulkPayments] = await db.transaction((tx) => Promise.all([
    loadEvents(tx, userId),
    loadPurchases(tx, userId),
    options.useEcount ? [] : tx.execute<DebitRow>(sql`
      SELECT occurred_on, created_at, details FROM purchase_fund_entries
      WHERE user_id = ${userId}::uuid AND entry_type = 'purchase_debit' AND voided_at IS NULL
      ORDER BY created_at, id
    `),
    tx.execute<{ purchase_key: string; amount_cents: string | null; paid_at: string }>(sql`
      SELECT purchase_key, amount_cents, paid_at FROM public.ssj_fund_bulk_payments
      WHERE workspace_id = ${userId}::uuid
    `),
  ]), { isolationLevel: 'repeatable read', accessMode: 'read only' })
  const opening = events.find((event) => event.kind === 'opening')
  const cutoff = opening ? new Date(opening.occurred_at).getTime() : null
  const openingDay = opening ? dayInKorea(opening.occurred_at) : null
  const openingKeys = new Set(opening?.opening_unpaid_keys ?? [])
  const pending = pendingPurchases(purchases)
  const pendingKeys = new Set(pending.map(rowKey))
  const paid = new Map(purchases.filter((row) => row.payment_status === 'paid' && row.payment_paid_at
    && cutoff !== null && new Date(row.payment_paid_at).getTime() > cutoff)
    .map((row) => [rowKey(row), row]))
  const paidBulk = new Map(bulkPayments.filter((row) => cutoff !== null && new Date(row.paid_at).getTime() > cutoff)
    .map((row) => [row.purchase_key, {
      day: dayInKorea(row.paid_at), amount: row.amount_cents === null ? null : Number(row.amount_cents),
    }]))
  const fundingByMonth = new Map<string, {
    month: string; remittanceKrw: number; unknownRemittanceKrw: number; advanceCents: number
    directGrossCents?: number; directFeeCents?: number
  }>()
  for (const event of events) {
    if (event.kind === 'opening' || event.kind === 'other') continue
    const month = dayInKorea(event.occurred_at).slice(0, 7)
    const funding = fundingByMonth.get(month) ?? { month, remittanceKrw: 0, unknownRemittanceKrw: 0, advanceCents: 0 }
    const conversion = event.remittance_conversion
    if (conversion && 'currency' in conversion) {
      funding.directGrossCents = (funding.directGrossCents ?? 0) + conversion.grossCents
      funding.directFeeCents = (funding.directFeeCents ?? 0) + conversion.feeCents
    } else if (event.kind === 'remittance') {
      if (conversion && 'amountKrw' in conversion) funding.remittanceKrw += conversion.amountKrw
      else funding.unknownRemittanceKrw++
    } else {
      funding.advanceCents += Number(event.account_cents)
    }
    fundingByMonth.set(month, funding)
  }
  const debitedKeys = new Set<string>()
  let debitCents = pending.reduce((sum, row) => sum + depositSinceOpening(row, openingDay), 0)
  let unknownDebits = 0
  for (const debit of debits) {
    for (const line of debit.details?.lines ?? []) {
      const key = lineKey(line)
      if (cutoff === null || !key || pendingKeys.has(key) || paidBulk.has(key) || debitedKeys.has(key)) continue
      const postCloseDate = openingDay !== null && String(debit.occurred_on).slice(0, 10) > openingDay
      const representsOpeningOrder = openingKeys.has(key) && (
        new Date(debit.created_at).getTime() > cutoff || paid.has(key)
      )
      if (!postCloseDate && !representsOpeningOrder) continue
      debitedKeys.add(key)
      const paidRow = paid.get(key)
      const amount = paidRow ? paidAmount(paidRow, openingDay) : line.totalCostYuan == null ? null : cents(line.totalCostYuan)
      if (amount === null) unknownDebits++
      else debitCents += amount
    }
  }
  for (const { amount } of paidBulk.values()) {
    if (amount === null) unknownDebits++
    else debitCents += amount
  }
  for (const [key, row] of paid) {
    if (!openingKeys.has(key) || paidBulk.has(key) || debitedKeys.has(key)) continue
    const amount = paidAmount(row, openingDay)
    if (amount === null) unknownDebits++
    else debitCents += amount
  }
  const asOf = dayInKorea(new Date().toISOString())
  const ecount = options.useEcount
    ? await (await import('./ssj-ecount-fund')).getSsjEcountPurchasing(userId, asOf, openingDay, paidBulk)
    : null
  const pendingDetails = pending.map((row) => ({
    key: rowKey(row), name: row.product_name, code: row.purchase_management_code,
    bulk: row.bulk_payment_pending, due: row.bulk_payment_due_date, amountCents: purchaseAmount(row),
  }))
  const bulkPending = pendingDetails.filter((row) => row.bulk)
  const bulkKeys = new Set(bulkPending.map((row) => row.key))
  return {
    openingAt: opening?.occurred_at ?? null,
    asOf,
    calculationBasis: options.useEcount ? 'ecount' as const : 'ledger' as const,
    balanceCents: opening && (!options.useEcount || ecount)
      ? events.reduce((sum, event) => sum + Number(event.account_cents), 0) - (ecount?.debitCents ?? debitCents) : null,
    debtCents: opening ? outstandingAdvanceCents(events) : null,
    unknownDebits: options.useEcount ? (ecount?.unknownDebits ?? 0) : unknownDebits,
    pending: options.useEcount
      ? [...(ecount?.pending ?? []).filter((row) => !bulkKeys.has(row.key)), ...bulkPending]
      : pendingDetails,
    monthlyPayments: ecount?.monthlyPayments ?? [],
    monthlyFunding: [...fundingByMonth.values()].sort((a, b) => b.month.localeCompare(a.month)),
    events: [...events].reverse().slice(0, 100).map((event) => ({
      id: event.event_id, kind: event.kind, accountCents: Number(event.account_cents),
      debtCents: Number(event.debt_cents), occurredAt: new Date(event.occurred_at).toISOString(), memo: event.memo,
      remittanceConversion: event.remittance_conversion,
    })),
  }
}

export type SsjFundData = Awaited<ReturnType<typeof getSsjFundData>>

export async function addSsjFundEvent(input: {
  userId: string; actorId: string; eventId: string; kind: Kind; amount: number;
  openingDebt?: number; openingAt?: string; memo: string | null
  remittance?: { referenceRate: number; feePercent: number } | { currency: 'CNY'; feePercent: number }
}) {
  return db.transaction(async (tx) => {
    if (input.kind === 'opening') {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'ecount-purchasing-sync:' + input.userId})::bigint)`)
    }
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'ssj-fund:' + input.userId}, 0))`)
    const events = await loadEvents(tx, input.userId)
    if (events.some((event) => event.event_id === input.eventId)) return
    const opening = events.find((event) => event.kind === 'opening')
    if (input.kind === 'opening' ? opening : !opening) {
      throw new Error(input.kind === 'opening' ? '이미 기초 정산값이 등록됐어요.' : '기초 정산값을 먼저 등록해 주세요.')
    }
    const conversion = input.kind === 'remittance' && input.remittance
      ? 'currency' in input.remittance
        ? calculateSsjDirectDeposit(input.amount, input.remittance.feePercent)
        : calculateSsjRemittance(input.amount, input.remittance.referenceRate, input.remittance.feePercent)
      : null
    if (input.kind === 'remittance' && (!conversion || conversion.netCents <= 0)) {
      throw new Error('계정에 반영할 입금액을 확인해 주세요.')
    }
    const repayment = conversion && 'currency' in conversion
      ? splitSsjDirectDeposit(conversion.netCents, outstandingAdvanceCents(events)) : null
    const account = repayment?.accountCents ?? conversion?.netCents ?? cents(input.amount)
    const debt = input.kind === 'opening' ? cents(input.openingDebt ?? 0)
      : input.kind === 'advance' ? account : repayment?.repaidCents ?? 0
    const openingKeys = input.kind === 'opening' ? pendingPurchases(await loadPurchases(tx, input.userId)).map(rowKey) : []
    await tx.execute(sql`
      INSERT INTO public.ssj_fund_events (
        workspace_id, event_id, kind, account_cents, debt_cents, occurred_at, created_by, memo, opening_unpaid_keys, remittance_conversion
      ) VALUES (
        ${input.userId}::uuid, ${input.eventId}::uuid, ${input.kind}, ${account}, ${debt},
        COALESCE(${input.openingAt ?? null}::timestamptz, now()), ${input.actorId}::uuid,
        ${input.memo}, ${JSON.stringify(openingKeys)}::jsonb, ${conversion ? JSON.stringify(conversion) : null}::jsonb
      )
      ON CONFLICT (workspace_id, event_id) DO NOTHING
    `)
  })
}

export async function voidSsjFundEvent(input: { userId: string; actorId: string; eventId: string }) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'ssj-fund:' + input.userId}, 0))`)
    const events = await loadEvents(tx, input.userId)
    const target = events.find((event) => event.event_id === input.eventId)
    if (!target) return
    if (target.kind === 'opening') return '기초 정산은 거래내역에서 삭제할 수 없어요.'

    let debtCents = 0
    for (const event of events) {
      if (event.event_id === input.eventId) continue
      debtCents += (event.kind === 'remittance' ? -1 : 1) * Number(event.debt_cents)
      if (debtCents < 0) return '이 거래를 삭제하면 기존 SSJ 상환액이 선충전 잔액을 초과해요.'
    }
    await tx.execute(sql`
      UPDATE public.ssj_fund_events
      SET voided_at = now(), voided_by = ${input.actorId}::uuid
      WHERE workspace_id = ${input.userId}::uuid AND event_id = ${input.eventId}::uuid
        AND voided_at IS NULL AND kind <> 'opening'
    `)
  })
}

export async function recordSsjBulkPayments(executor: Executor, userId: string, ids: string[]) {
  if (ids.length === 0) return
  // Non-production databases without the release migration can still use the existing payment workflow.
  const [schema] = await executor.execute<{ ready: boolean }>(sql`
    SELECT to_regclass('public.ssj_fund_bulk_payments') IS NOT NULL AS ready
  `)
  if (!schema?.ready) return
  const [opening] = await executor.execute<{ occurred_at: string }>(sql`
    SELECT occurred_at FROM public.ssj_fund_events WHERE workspace_id = ${userId}::uuid AND kind = 'opening' AND voided_at IS NULL
  `)
  if (!opening) return
  const cutoff = new Date(opening.occurred_at).getTime()
  for (const row of await loadPurchases(executor, userId, ids)) {
    if (!row.payment_paid_at || new Date(row.payment_paid_at).getTime() <= cutoff) continue
    await executor.execute(sql`
      INSERT INTO public.ssj_fund_bulk_payments (workspace_id, purchase_key, amount_cents, paid_at)
      VALUES (${userId}::uuid, ${rowKey(row)}, ${paidAmount(row, dayInKorea(opening.occurred_at))}, ${row.payment_paid_at}::timestamptz)
      ON CONFLICT (workspace_id, purchase_key) DO NOTHING
    `)
  }
}
