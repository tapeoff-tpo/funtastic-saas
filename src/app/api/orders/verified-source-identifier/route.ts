import { catalogCandidateFilter } from '@/lib/orders/catalog-candidate-filter'
import { NextResponse } from 'next/server'
import { and, eq, inArray } from 'drizzle-orm'
import { db } from '@/lib/db'
import { claims, inventory, mappingCodes, mappingComponents, mappingSources, marketplaceConnections, orderItems, orderItemSourceIdentifiers, orders, products, productVariants, shipments } from '@/lib/db/schema'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canEditMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { logOrderChange } from '@/lib/orders/change-log'
import { isMappingSourceSnapshotCompatible } from '@/lib/orders/mapping-match'
import { normalizeCatalogMatchKey, sourceEvidenceHash, sourceIdentifierEligible, sourceIdentifierToken, verifiedSourceRequest } from '@/lib/orders/verified-source-identifier'
import { isApprovedLegacyItem } from '@/lib/orders/legacy-funtastic-20261228'

const response = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })

// Operator-attested marketplace evidence. This endpoint does not collect orders or edit their source fields.
export async function POST(request: Request) {
  const actor = await getCurrentUser()
  if (!actor || actor.mustChangePassword) return response({ error: 'Unauthorized' }, 401)
  const access = await getUserMenuAccess(actor.id, actor)
  if (!canEditMenu(access, '/orders')) return response({ error: 'Forbidden' }, 403)
  let body: unknown
  try { body = await request.json() } catch { return response({ error: 'Invalid request' }, 400) }
  const parsed = verifiedSourceRequest.safeParse(body)
  if (!parsed.success) return response({ error: 'Invalid request' }, 400)
  const input = parsed.data
  const evidenceHash = sourceEvidenceHash(input)
  if (!evidenceHash) return response({ error: 'Source evidence is ambiguous or inconsistent' }, 409)
  const workspaceId = await getWorkspaceUserId(actor.id)
  try {
    const result = await db.transaction(async tx => {
      const [order] = await tx.select().from(orders).where(and(eq(orders.id, input.orderId), eq(orders.userId, workspaceId))).for('update')
      if (!order) throw new Error('ineligible')
      const connections = await tx.select({ id: marketplaceConnections.id, storeAlias: marketplaceConnections.storeAlias, status: marketplaceConnections.status }).from(marketplaceConnections).where(and(eq(marketplaceConnections.userId, workspaceId), eq(marketplaceConnections.marketplaceId, input.marketplaceId))).for('update')
      const sourceData = order.rawData && typeof order.rawData === 'object' ? order.rawData : null
      const split = sourceData?.itemSplit && typeof sourceData.itemSplit === 'object' && !Array.isArray(sourceData.itemSplit) ? sourceData.itemSplit as Record<string, unknown> : null
      const legacyBatch = !order.connectionId && input.ownerConfirmedSingleAccount
        && isApprovedLegacyItem(input)
        && input.sourceAccount === 'admin'
        && sourceData?.sourceFileName === '09_funtastic_b2b.xlsx'
        && sourceData?.collectionSource === 'order-excel'
        && typeof split?.splitAt === 'string' && (split.splitAt.startsWith('2026-12-28T03:15:59.') || split.splitAt.startsWith('2026-12-28T03:16:'))
      const connection = order.connectionId ? connections.find(c => c.id === order.connectionId) : null
      if (!legacyBatch && (!connection || connection.storeAlias !== input.sourceAccount)) throw new Error('account mismatch')
      const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id)).for('update')
      if (items.length !== 1) throw new Error('ineligible')
      const item = items[0]
      const [existing] = await tx.select().from(orderItemSourceIdentifiers).where(eq(orderItemSourceIdentifiers.orderItemId, input.itemId)).for('update')
      if (existing) {
        if (existing.userId !== workspaceId || existing.marketplaceId !== input.marketplaceId || order.marketplaceId !== input.marketplaceId || order.marketplaceOrderId !== input.orderNumber
          || item.id !== input.itemId || item.productName !== input.productName || item.optionText !== input.optionText || existing.marketplaceProductId !== input.marketplaceProductId
          || existing.productName !== input.productName || existing.optionText !== input.optionText
          || existing.sourceItemId !== input.sourceItemId || existing.sourceAccount !== input.sourceAccount
          || existing.evidenceHash !== evidenceHash || item.quantity !== input.quantity) throw new Error('conflict')
        return { applied: true, alreadyLinked: true }
      }
      if (!sourceIdentifierEligible(input, order, item, workspaceId)) throw new Error('ineligible')
      const [shipment, claim] = await Promise.all([
        tx.select({ id: shipments.id }).from(shipments).where(eq(shipments.orderId, order.id)).limit(1),
        tx.select({ id: claims.id }).from(claims).where(eq(claims.orderId, order.id)).limit(1),
      ])
      if (shipment.length || claim.length) throw new Error('ineligible')
      const [source] = await tx.select({ id: mappingSources.id, mappingCodeId: mappingSources.mappingCodeId, marketplaceId: mappingSources.marketplaceId, marketplaceProductId: mappingSources.marketplaceProductId, marketplaceOptionId: mappingSources.marketplaceOptionId, productNameSnapshot: mappingSources.productNameSnapshot, optionNameSnapshot: mappingSources.optionNameSnapshot })
        .from(mappingSources).innerJoin(mappingCodes, and(eq(mappingCodes.id, mappingSources.mappingCodeId), eq(mappingCodes.userId, workspaceId), eq(mappingCodes.isActive, true)))
        .where(and(eq(mappingSources.userId, workspaceId), eq(mappingSources.marketplaceId, input.marketplaceId), eq(mappingSources.marketplaceProductId, input.marketplaceProductId), eq(mappingSources.marketplaceOptionId, input.optionText))).for('update')
      if (!source || !isMappingSourceSnapshotCompatible(source, item.productName, item.optionText)) throw new Error('mapping conflict')
      const components = await tx.select({ sku: mappingComponents.sku, quantity: mappingComponents.quantity }).from(mappingComponents).where(and(eq(mappingComponents.userId, workspaceId), eq(mappingComponents.mappingCodeId, source.mappingCodeId))).for('update')
      if (components.length !== 1 || components[0].quantity !== 1) throw new Error('mapping conflict')
      const skus = components.map(c => c.sku)
      const [inventoryRows, productRows, variantRows] = await Promise.all([
        tx.select({ sku: inventory.sku }).from(inventory).where(and(eq(inventory.userId, workspaceId), inArray(inventory.sku, skus))).limit(1),
        tx.select({ sku: products.internalSku }).from(products).where(and(eq(products.userId, workspaceId), inArray(products.internalSku, skus))).limit(1),
        tx.select({ sku: productVariants.sku }).from(productVariants).innerJoin(products, eq(products.id, productVariants.productId)).where(and(eq(products.userId, workspaceId), inArray(productVariants.sku, skus))).limit(1),
      ])
      if (!inventoryRows.length && !productRows.length && !variantRows.length) throw new Error('invalid sku')
      const targetNameKey = normalizeCatalogMatchKey(item.productName)
      const targetOptionKey = normalizeCatalogMatchKey(input.optionText)
      const [stockRows, variantRowsForMatch] = await Promise.all([
        tx.select({ sku: inventory.sku, name: inventory.productName, option: inventory.optionName }).from(inventory).where(and(eq(inventory.userId, workspaceId), catalogCandidateFilter(inventory.productName, targetNameKey), catalogCandidateFilter(inventory.optionName, targetOptionKey))),
        tx.select({ sku: productVariants.sku, name: products.name, option: productVariants.optionName }).from(productVariants).innerJoin(products, eq(products.id, productVariants.productId)).where(and(eq(products.userId, workspaceId), catalogCandidateFilter(products.name, targetNameKey), catalogCandidateFilter(productVariants.optionName, targetOptionKey))),
      ])
      const matchedCatalogSkus = [...stockRows, ...variantRowsForMatch]
        .filter(row => normalizeCatalogMatchKey(row.name) === targetNameKey && normalizeCatalogMatchKey(row.option) === targetOptionKey)
        .map(row => row.sku.trim())
        .filter(Boolean)
      const exactSkus = [...new Set(matchedCatalogSkus)]
      if (!targetNameKey || !targetOptionKey || exactSkus.length !== 1 || exactSkus[0] !== components[0].sku) throw new Error('ambiguous product name or option')
      const token = sourceIdentifierToken(workspaceId, input, { status: order.status, mappedAt: order.mappedAt, connection: legacyBatch ? null : connection, item, source, components })
      if (!input.apply) return { applied: false, canApply: true, previewToken: token, sku: components[0].sku }
      if (token !== input.previewToken) throw new Error('concurrent change')
      await tx.insert(orderItemSourceIdentifiers).values({ orderItemId: item.id, userId: workspaceId, marketplaceId: input.marketplaceId, marketplaceProductId: input.marketplaceProductId, marketplaceOptionId: source.marketplaceOptionId, mappingCodeId: source.mappingCodeId, componentSku: components[0].sku, productName: item.productName, optionText: item.optionText, sourceItemId: input.sourceItemId, sourceAccount: input.sourceAccount, evidenceHash, verifiedBy: actor.id })
      await logOrderChange({ orderId: order.id, userId: workspaceId, actorId: actor.id, action: 'mapping.source_identifier_verified', title: '마켓 상품 식별자 근거 연결', metadata: { orderItemId: item.id, evidenceHash, sourceItemId: input.sourceItemId, ownerConfirmedSingleAccount: legacyBatch } }, tx)
      return { applied: true, alreadyLinked: false }
    })
    return response(result)
  } catch {
    return response({ error: 'Identifier rejected or concurrent change detected' }, 409)
  }
}
