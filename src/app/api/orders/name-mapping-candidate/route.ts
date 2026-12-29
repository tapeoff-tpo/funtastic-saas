import { catalogCandidateFilter } from '@/lib/orders/catalog-candidate-filter'
import { NextResponse } from 'next/server'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { db } from '@/lib/db'
import { inventory, marketplaceConnections, orderItems, orders, products, productVariants } from '@/lib/db/schema'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canEditMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { normalizeCatalogMatchKey } from '@/lib/orders/verified-source-identifier'

const requestSchema = z.object({ orderId: z.string().uuid(), itemId: z.string().uuid() }).strict()
const response = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })

// Read-only candidate: no rule, order item, or shipping snapshot is written.
export async function POST(request: Request) {
  const actor = await getCurrentUser()
  if (!actor || actor.mustChangePassword) return response({ error: 'Unauthorized' }, 401)
  if (!canEditMenu(await getUserMenuAccess(actor.id, actor), '/orders')) return response({ error: 'Forbidden' }, 403)
  let body: unknown
  try { body = await request.json() } catch { return response({ error: 'Invalid request' }, 400) }
  const parsed = requestSchema.safeParse(body)
  if (!parsed.success) return response({ error: 'Invalid request' }, 400)
  const workspaceId = await getWorkspaceUserId(actor.id)
  const [item] = await db.select({ name: orderItems.productName, option: orderItems.optionText, status: orders.status, mappedAt: orders.mappedAt, account: marketplaceConnections.storeAlias })
    .from(orderItems).innerJoin(orders, eq(orders.id, orderItems.orderId))
    .leftJoin(marketplaceConnections, and(eq(marketplaceConnections.id, orders.connectionId), eq(marketplaceConnections.userId, orders.userId), eq(marketplaceConnections.marketplaceId, orders.marketplaceId)))
    .where(and(eq(orders.id, parsed.data.orderId), eq(orderItems.id, parsed.data.itemId), eq(orders.userId, workspaceId), eq(orders.marketplaceId, 'funtastic-b2b')))
  if (!item || item.status !== 'new' || item.mappedAt || !item.option?.trim()) return response({ error: 'Order not eligible' }, 409)
  const targetNameKey = normalizeCatalogMatchKey(item.name)
  const targetOptionKey = normalizeCatalogMatchKey(item.option)
  const [stock, variants] = await Promise.all([
    db.select({ sku: inventory.sku, name: inventory.productName, option: inventory.optionName }).from(inventory).where(and(eq(inventory.userId, workspaceId), catalogCandidateFilter(inventory.productName, targetNameKey), catalogCandidateFilter(inventory.optionName, targetOptionKey))),
    db.select({ sku: productVariants.sku, name: products.name, option: productVariants.optionName }).from(productVariants).innerJoin(products, eq(products.id, productVariants.productId)).where(and(eq(products.userId, workspaceId), catalogCandidateFilter(products.name, targetNameKey), catalogCandidateFilter(productVariants.optionName, targetOptionKey))),
  ])
  const skus = [...new Set([...stock, ...variants]
    .filter(row => targetNameKey && targetOptionKey && normalizeCatalogMatchKey(row.name) === targetNameKey && normalizeCatalogMatchKey(row.option) === targetOptionKey)
    .map(row => row.sku.trim()).filter(Boolean))]
  return response({ candidate: skus.length === 1 ? skus[0] : null, candidateCount: skus.length, accountVerified: !!item.account, canApply: false, reason: !item.account ? 'ACCOUNT_UNVERIFIED' : skus.length !== 1 ? 'CANDIDATE_NOT_UNIQUE' : 'SOURCE_AND_PRICE_EVIDENCE_REQUIRED' })
}
