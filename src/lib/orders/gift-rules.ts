import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { giftRules, inventory, orderChangeLogs, orderItems, orders } from '@/lib/db/schema'

export type GiftConditionType = 'amount' | 'sku' | 'marketplaceProductCode'
export interface GiftRuleCondition {
  type: GiftConditionType
  value: string
}

export interface GiftRuleInput {
  name: string
  marketplaceId?: string | null
  conditionType: GiftConditionType
  minAmount?: string | null
  triggerSku?: string | null
  conditions?: GiftRuleCondition[]
  giftSku: string
  giftQuantity: number
  isActive?: boolean
}

export interface GiftRulePatchInput {
  name?: string
  isActive?: boolean
  giftQuantity?: number
}

export interface GiftRulesSummary {
  totalGiftOrders: number
  preShipmentGiftOrders: number
  shippedGiftOrders: number
  byRuleId: Record<string, { orderCount: number; totalGiftQuantity: number }>
  recentLogs: Array<{
    id: string
    orderId: string
    internalNo: string
    marketplaceId: string
    marketplaceOrderId: string
    action: string
    title: string
    description: string | null
    createdAt: Date | string
  }>
}

export async function ensureGiftRulesTable() {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "gift_rules" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "user_id" uuid NOT NULL,
      "name" varchar(200) NOT NULL,
      "marketplace_id" varchar(50),
      "condition_type" varchar(20) NOT NULL,
      "min_amount" numeric(12, 2),
      "trigger_sku" varchar(100),
      "conditions" jsonb DEFAULT '[]'::jsonb NOT NULL,
      "gift_sku" varchar(100) NOT NULL,
      "gift_quantity" integer DEFAULT 1 NOT NULL,
      "is_active" boolean DEFAULT true NOT NULL,
      "created_at" timestamp with time zone DEFAULT now() NOT NULL,
      "updated_at" timestamp with time zone DEFAULT now() NOT NULL
    )
  `)
  await db.execute(sql`ALTER TABLE "gift_rules" ADD COLUMN IF NOT EXISTS "conditions" jsonb DEFAULT '[]'::jsonb NOT NULL`)
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "gift_rules_user_active" ON "gift_rules" ("user_id", "is_active")`)
  await db.execute(sql`CREATE INDEX IF NOT EXISTS "gift_rules_user_marketplace" ON "gift_rules" ("user_id", "marketplace_id")`)
}

export async function listGiftRules(userId: string) {
  await ensureGiftRulesTable()
  return db
    .select({
      id: giftRules.id,
      name: giftRules.name,
      marketplaceId: giftRules.marketplaceId,
      conditionType: giftRules.conditionType,
      minAmount: giftRules.minAmount,
      triggerSku: giftRules.triggerSku,
      conditions: giftRules.conditions,
      giftSku: giftRules.giftSku,
      giftQuantity: giftRules.giftQuantity,
      isActive: giftRules.isActive,
      giftProductName: sql<string | null>`(
        SELECT MAX(${inventory.productName})
        FROM ${inventory}
        WHERE ${inventory.userId} = ${giftRules.userId}
          AND ${inventory.sku} = ${giftRules.giftSku}
      )`,
      giftOptionName: sql<string | null>`(
        SELECT MAX(${inventory.optionName})
        FROM ${inventory}
        WHERE ${inventory.userId} = ${giftRules.userId}
          AND ${inventory.sku} = ${giftRules.giftSku}
      )`,
      createdAt: giftRules.createdAt,
      updatedAt: giftRules.updatedAt,
    })
    .from(giftRules)
    .where(eq(giftRules.userId, userId))
    .orderBy(sql`${giftRules.updatedAt} DESC`)
}

export async function getGiftRulesSummary(userId: string): Promise<GiftRulesSummary> {
  const [statusRows, ruleRows, logRows] = await Promise.all([
    db
      .select({
        totalGiftOrders: sql<number>`COUNT(DISTINCT ${orders.id})::int`,
        preShipmentGiftOrders: sql<number>`COUNT(DISTINCT CASE WHEN ${orders.status} IN ('new', 'confirmed', 'preparing', 'ready') THEN ${orders.id} END)::int`,
        shippedGiftOrders: sql<number>`COUNT(DISTINCT CASE WHEN ${orders.status} IN ('shipped', 'delivering', 'delivered') THEN ${orders.id} END)::int`,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orders.id, orderItems.orderId))
      .where(
        and(
          eq(orders.userId, userId),
          eq(orderItems.fulfillmentCode, 'gift'),
          ne(orders.status, 'cancelled'),
        ),
      ),
    db
      .select({
        marketplaceItemId: orderItems.marketplaceItemId,
        orderCount: sql<number>`COUNT(DISTINCT ${orders.id})::int`,
        totalGiftQuantity: sql<number>`COALESCE(SUM(${orderItems.quantity}), 0)::int`,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orders.id, orderItems.orderId))
      .where(
        and(
          eq(orders.userId, userId),
          eq(orderItems.fulfillmentCode, 'gift'),
          ne(orders.status, 'cancelled'),
        ),
      )
      .groupBy(orderItems.marketplaceItemId),
    db
      .select({
        id: orderChangeLogs.id,
        orderId: orderChangeLogs.orderId,
        internalNo: orders.internalNo,
        marketplaceId: orders.marketplaceId,
        marketplaceOrderId: orders.marketplaceOrderId,
        action: orderChangeLogs.action,
        title: orderChangeLogs.title,
        description: orderChangeLogs.description,
        createdAt: orderChangeLogs.createdAt,
      })
      .from(orderChangeLogs)
      .innerJoin(orders, eq(orders.id, orderChangeLogs.orderId))
      .where(
        and(
          eq(orderChangeLogs.userId, userId),
          inArray(orderChangeLogs.action, ['gift.applied', 'gift.removed']),
        ),
      )
      .orderBy(desc(orderChangeLogs.createdAt))
      .limit(20),
  ])

  const byRuleId: GiftRulesSummary['byRuleId'] = {}
  for (const row of ruleRows) {
    if (!row.marketplaceItemId?.startsWith('gift:')) continue
    const ruleId = row.marketplaceItemId.slice('gift:'.length).trim()
    if (!ruleId) continue
    byRuleId[ruleId] = {
      orderCount: row.orderCount ?? 0,
      totalGiftQuantity: row.totalGiftQuantity ?? 0,
    }
  }

  return {
    totalGiftOrders: statusRows[0]?.totalGiftOrders ?? 0,
    preShipmentGiftOrders: statusRows[0]?.preShipmentGiftOrders ?? 0,
    shippedGiftOrders: statusRows[0]?.shippedGiftOrders ?? 0,
    byRuleId,
    recentLogs: logRows,
  }
}

export async function createGiftRule(userId: string, input: GiftRuleInput) {
  await ensureGiftRulesTable()
  const [created] = await db
    .insert(giftRules)
    .values({
      userId,
      name: input.name,
      marketplaceId: input.marketplaceId || null,
      conditionType: input.conditionType,
      minAmount: input.conditionType === 'amount' ? input.minAmount ?? '0' : null,
      triggerSku: input.conditionType === 'sku' ? input.triggerSku ?? null : null,
      conditions: input.conditions ?? [],
      giftSku: input.giftSku,
      giftQuantity: input.giftQuantity,
      isActive: input.isActive ?? true,
    })
    .returning({ id: giftRules.id })
  return created
}

export async function updateGiftRule(userId: string, id: string, patch: GiftRulePatchInput) {
  await ensureGiftRulesTable()
  const updates: Partial<typeof giftRules.$inferInsert> = {
    updatedAt: new Date(),
  }
  if (typeof patch.name === 'string' && patch.name.trim()) {
    updates.name = patch.name.trim()
  }
  if (typeof patch.isActive === 'boolean') {
    updates.isActive = patch.isActive
  }
  if (typeof patch.giftQuantity === 'number' && Number.isInteger(patch.giftQuantity) && patch.giftQuantity >= 1) {
    updates.giftQuantity = patch.giftQuantity
  }
  const [updated] = await db
    .update(giftRules)
    .set(updates)
    .where(and(eq(giftRules.userId, userId), eq(giftRules.id, id)))
    .returning({
      id: giftRules.id,
      name: giftRules.name,
      isActive: giftRules.isActive,
      giftQuantity: giftRules.giftQuantity,
    })
  return updated ?? null
}

export async function deleteGiftRule(userId: string, id: string) {
  await ensureGiftRulesTable()
  const deleted = await db
    .delete(giftRules)
    .where(and(eq(giftRules.userId, userId), eq(giftRules.id, id)))
    .returning({ id: giftRules.id })
  return deleted.length
}
