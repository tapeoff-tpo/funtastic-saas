import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { productChangeLogs, products, purchaseRequestItems } from '@/lib/db/schema'
import { PURCHASE_URL_HEADER } from './items'
import { ensureNewProductWorkflowTables } from '@/lib/new-products/workflow'
import { getPurchaseUrlReplacementSources, resolveOrderPurchaseUrls, syncWorkflowUrls } from './purchase-url-sync'
import { canonicalize1688OfferUrl, metadataWithPurchaseUrl, purchaseUrlFromMetadata, recordValue } from './purchase-url-values'
import { getPurchaseUrlVerificationHistory } from './purchase-url-verification-history'
export { canonicalize1688OfferUrl } from './purchase-url-values'

const MAX_QUEUE_ROWS = 2_000
export const PURCHASE_URL_VERIFICATION_BATCH_SIZE = 200
const VERIFIED_URL_FRESH_DAYS = 30
export type PurchaseUrlVerificationMode = 'due' | 'issues' | 'all'

// Use both flags, as older workbook imports only set the metadata flag.
function eligibleUrlProduct() {
  return sql`(COALESCE(${products.purchasingStatus}, 'active') <> 'discontinued'
    AND (${products.metadata}->'purchasingOutgoingMetrics'->>'isDiscontinued') IS DISTINCT FROM 'true')`
}

/** Keep new/unregistered products and groups with any non-discontinued option.
 * Only exact codes and explicit purchasing relations establish this identity.
 *
 * Preloads the workspace's `purchase_request_items` and discontinued `products`
 * once per query via CTEs and hash-joins them instead of running a correlated
 * full scan of `purchase_request_items` per `new_product_workflow_items` row.
 */
function eligibleWorkflowCte(
  userId: string,
  options: { workflowIds?: string[]; requireSourceUrl?: boolean } = {},
) {
  const idFilter = options.workflowIds?.length
    ? sql`AND item.id::text IN (${sql.join(options.workflowIds.map((id) => sql`${id}`), sql`, `)})`
    : sql``
  const sourceUrlFilter = options.requireSourceUrl
    ? sql`AND NULLIF(btrim(item.source_url), '') IS NOT NULL`
    : sql``

  return sql`
    WITH candidate_workflows AS (
      SELECT
        item.id,
        item.id::text AS id_text,
        COALESCE(NULLIF(item.registered_product_name, ''), item.product_name) AS "productName",
        item.source_url AS "sourceUrl",
        NULLIF(btrim(item.sabangnet_code), '') AS primary_sku,
        item.metadata->'purchaseLink'->>'requestId' AS linked_request_id,
        CASE
          WHEN jsonb_typeof(item.metadata->'optionDetails') = 'array'
            THEN item.metadata->'optionDetails'
          ELSE '[]'::jsonb
        END AS option_details
      FROM new_product_workflow_items item
      WHERE item.user_id = ${userId}::uuid
        ${sourceUrlFilter}
        ${idFilter}
    ),
    workspace_requests AS MATERIALIZED (
      SELECT
        request.id::text AS request_id,
        request.raw_data->'productWorkflow'->>'itemId' AS workflow_item_id,
        NULLIF(btrim(request.sku), '') AS sku
      FROM purchase_request_items request
      WHERE request.user_id = ${userId}::uuid
        AND NULLIF(btrim(request.sku), '') IS NOT NULL
    ),
    requests_by_id AS (
      SELECT request_id, sku
      FROM workspace_requests
    ),
    requests_by_workflow_item AS (
      SELECT workflow_item_id, sku
      FROM workspace_requests
      WHERE workflow_item_id IS NOT NULL
    ),
    discontinued_skus AS MATERIALIZED (
      SELECT ${products.internalSku} AS sku
      FROM ${products}
      WHERE ${products.userId} = ${userId}::uuid
      GROUP BY ${products.internalSku}
      HAVING bool_and(NOT ${eligibleUrlProduct()})
    ),
    workflow_related_skus AS (
      SELECT cw.id, cw.primary_sku AS sku
      FROM candidate_workflows cw
      WHERE cw.primary_sku IS NOT NULL
      UNION ALL
      SELECT cw.id, NULLIF(btrim(opt->>'sabangnetOptionCode'), '') AS sku
      FROM candidate_workflows cw
      CROSS JOIN LATERAL jsonb_array_elements(cw.option_details) opt
      WHERE NULLIF(btrim(opt->>'sabangnetOptionCode'), '') IS NOT NULL
      UNION ALL
      SELECT cw.id, rbi.sku
      FROM candidate_workflows cw
      JOIN requests_by_id rbi ON rbi.request_id = cw.linked_request_id
      WHERE cw.linked_request_id IS NOT NULL
      UNION ALL
      SELECT cw.id, rbw.sku
      FROM candidate_workflows cw
      JOIN requests_by_workflow_item rbw ON rbw.workflow_item_id = cw.id_text
    ),
    ineligible_workflows AS (
      SELECT wrs.id
      FROM workflow_related_skus wrs
      LEFT JOIN discontinued_skus ds ON ds.sku = wrs.sku
      GROUP BY wrs.id
      HAVING bool_and(ds.sku IS NOT NULL)
    ),
    eligible_workflows AS (
      SELECT cw.*
      FROM candidate_workflows cw
      LEFT JOIN ineligible_workflows iw ON iw.id = cw.id
      WHERE iw.id IS NULL
    )
  `
}

export type PurchaseUrlQueueItem = {
  requestId: string
  productId: string
  sku: string
  productName: string
  optionName: string | null
}

export type PurchaseUrlQueueOrder = {
  orderNumber: string
  items: PurchaseUrlQueueItem[]
}

export type PurchaseUrlCandidate = {
  url: string
  title?: string | null
}

export type PurchaseUrlVerificationLink = {
  url: string
  items: Array<{
    sku: string
    productName: string
  }>
}

export type PurchaseUrlAssignmentProduct = {
  productId: string
  sku: string
  productName: string
  currentUrl: string | null
}

export type PurchaseUrlAssignmentResolution =
  | {
    status: 'assign'
    assignments: Array<{ productId: string; url: string }>
    candidates: string[]
  }
  | {
    status: 'ambiguous' | 'already_set' | 'not_found'
    assignments: []
    candidates: string[]
  }

export function resolvePurchaseUrlAssignments(
  matchedProducts: PurchaseUrlAssignmentProduct[],
  candidateValues: Array<string | PurchaseUrlCandidate>,
): PurchaseUrlAssignmentResolution {
  const candidates = uniqueCanonicalUrls(candidateValues)
  if (candidates.length === 0) {
    return { status: 'not_found', assignments: [], candidates }
  }

  const missingProducts = matchedProducts.filter((product) => !product.currentUrl?.trim())
  if (missingProducts.length === 0) {
    return { status: 'already_set', assignments: [], candidates }
  }

  if (candidates.length === 1) {
    const exactGroup = resolveOrderPurchaseUrls(matchedProducts.map(product => ({
      id: product.productId, sku: product.sku, productName: product.productName, rawData: {},
    })), [{ url: candidates[0]! }])
    if (exactGroup.length !== matchedProducts.length) return { status: 'ambiguous', assignments: [], candidates }
    return {
      status: 'assign',
      assignments: missingProducts.map((product) => ({
        productId: product.productId,
        url: candidates[0]!,
      })),
      candidates,
    }
  }

  const knownUrls = new Set(
    matchedProducts
      .map((product) => canonicalize1688OfferUrl(product.currentUrl))
      .filter((url): url is string => Boolean(url)),
  )
  const remainingCandidates = candidates.filter((url) => !knownUrls.has(url))
  if (missingProducts.length === 1 && remainingCandidates.length === 1) {
    return {
      status: 'assign',
      assignments: [{ productId: missingProducts[0]!.productId, url: remainingCandidates[0]! }],
      candidates,
    }
  }

  return { status: 'ambiguous', assignments: [], candidates }
}

export async function getPurchaseUrlCollectionQueue(input: {
  userId: string
  orderPrefix?: string
  limit?: number
}) {
  const limit = Math.min(Math.max(input.limit ?? 200, 1), 300)
  const prefix = input.orderPrefix?.trim()
  const rows = await db
    .select({
      requestId: purchaseRequestItems.id,
      orderNumber: purchaseRequestItems.supplierOrderNumber,
      sku: purchaseRequestItems.sku,
      productName: purchaseRequestItems.productName,
      optionName: purchaseRequestItems.optionName,
      productId: products.id,
    })
    .from(purchaseRequestItems)
    .innerJoin(products, and(
      eq(products.userId, input.userId),
      eq(products.internalSku, purchaseRequestItems.sku),
    ))
    .where(and(
      eq(purchaseRequestItems.userId, input.userId),
      eligibleUrlProduct(),
      prefix
        ? sql`BTRIM(COALESCE(${purchaseRequestItems.supplierOrderNumber}, '')) LIKE ${`${prefix}%`}`
        : undefined,
      sql`NULLIF(BTRIM(COALESCE(${products.metadata}->'esa009m'->>${PURCHASE_URL_HEADER}, '')), '') IS NULL`,
    ))
    .orderBy(desc(purchaseRequestItems.updatedAt))
    .limit(MAX_QUEUE_ROWS)

  const ordersByNumber = new Map<string, PurchaseUrlQueueOrder>()
  let skippedInvalid = 0
  for (const row of rows) {
    const orderNumber = row.orderNumber?.trim() ?? ''
    if (!/^\d{10,40}$/.test(orderNumber)) {
      skippedInvalid += 1
      continue
    }

    const existing = ordersByNumber.get(orderNumber) ?? { orderNumber, items: [] }
    if (!existing.items.some((item) => item.productId === row.productId)) {
      existing.items.push({
        requestId: row.requestId,
        productId: row.productId,
        sku: row.sku,
        productName: row.productName,
        optionName: row.optionName,
      })
    }
    ordersByNumber.set(orderNumber, existing)
  }

  const allOrders = Array.from(ordersByNumber.values())
  const orders = allOrders.slice(0, limit)
  return {
    orders,
    totalItems: orders.reduce((sum, order) => sum + order.items.length, 0),
    skippedInvalid,
    hasMore: allOrders.length > limit || rows.length === MAX_QUEUE_ROWS,
  }
}

export async function getPurchaseUrlVerificationQueue(input: {
  userId: string
  limit?: number
  mode?: PurchaseUrlVerificationMode
  cursor?: string | null
}) {
  await ensureNewProductWorkflowTables(input.userId)
  const limit = Math.min(Math.max(Math.floor(input.limit ?? PURCHASE_URL_VERIFICATION_BATCH_SIZE), 1), PURCHASE_URL_VERIFICATION_BATCH_SIZE)
  const mode = input.mode ?? 'due'
  const cursor = canonicalize1688OfferUrl(input.cursor)
  const rows = await db
    .select({
      sku: products.internalSku,
      productName: products.name,
      purchaseUrl: sql<string | null>`${products.metadata}->'esa009m'->>${PURCHASE_URL_HEADER}`,
    })
    .from(products)
    .where(and(
      eq(products.userId, input.userId),
      eligibleUrlProduct(),
      sql`NULLIF(BTRIM(COALESCE(${products.metadata}->'esa009m'->>${PURCHASE_URL_HEADER}, '')), '') IS NOT NULL`,
    ))
    .orderBy(asc(products.internalSku))

  const linksByUrl = new Map<string, PurchaseUrlVerificationLink>()
  let skippedInvalid = 0
  for (const product of rows) {
    const url = canonicalize1688OfferUrl(product.purchaseUrl)
    if (!url) {
      skippedInvalid += 1
      continue
    }

    const link = linksByUrl.get(url) ?? { url, items: [] }
    if (!link.items.some((item) => item.sku === product.sku)) {
      link.items.push({ sku: product.sku, productName: product.productName })
    }
    linksByUrl.set(url, link)
  }

  const workflowRows = await db.execute<{ id: string; productName: string; sourceUrl: string }>(sql`
    ${eligibleWorkflowCte(input.userId, { requireSourceUrl: true })}
    SELECT ew.id_text AS id, ew."productName", ew."sourceUrl"
    FROM eligible_workflows ew
    ORDER BY ew.id
  `)
  for (const item of workflowRows) {
    const url = canonicalize1688OfferUrl(item.sourceUrl)
    if (!url) { skippedInvalid += 1; continue }
    const link = linksByUrl.get(url) ?? { url, items: [] }
    link.items.push({ sku: `new-product:${item.id}`, productName: item.productName })
    linksByUrl.set(url, link)
  }

  const allLinks = Array.from(linksByUrl.values())
    .map((link) => ({
      ...link,
      items: link.items.sort((left, right) => left.sku.localeCompare(right.sku)),
    }))
    .sort((left, right) => left.url < right.url ? -1 : left.url > right.url ? 1 : 0)
  const history = new Map((await getPurchaseUrlVerificationHistory(input.userId, allLinks.map(link => link.url)))
    .map(result => [result.url, result]))
  const freshSince = Date.now() - VERIFIED_URL_FRESH_DAYS * 24 * 60 * 60 * 1_000
  const isIssue = (url: string) => ['unavailable', 'unknown'].includes(history.get(url)?.status ?? '')
  const isDue = (url: string) => {
    const result = history.get(url)
    if (!result) return true
    if (result.status !== 'open') return false
    const checkedAt = Date.parse(result.checkedAt)
    return !Number.isFinite(checkedAt) || checkedAt <= freshSince
  }
  const counts = {
    due: allLinks.filter(link => isDue(link.url)).length,
    issues: allLinks.filter(link => isIssue(link.url)).length,
    all: allLinks.length,
  }
  const selectedLinks = allLinks.filter(link => mode === 'all' || (mode === 'issues' ? isIssue(link.url) : isDue(link.url)))
  const remainingLinks = cursor ? selectedLinks.filter(link => link.url > cursor) : selectedLinks
  const links = remainingLinks.slice(0, limit)
  const hasMore = remainingLinks.length > links.length
  return {
    links,
    totalItems: links.reduce((sum, link) => sum + link.items.length, 0),
    skippedInvalid,
    hasMore,
    nextCursor: hasMore ? links.at(-1)?.url ?? null : null,
    totalLinks: selectedLinks.length,
    counts,
  }
}

export async function applyPurchaseUrlCollectionResult(input: {
  userId: string
  orderNumber: string
  candidates: PurchaseUrlCandidate[]
  skus?: string[]
}) {
  const orderNumber = input.orderNumber.trim()
  const canonicalCandidates = uniqueCanonicalUrls(input.candidates)
  await ensureNewProductWorkflowTables(input.userId)

  return db.transaction(async (tx) => {
    const requests = await tx
      .select({
        id: purchaseRequestItems.id,
        sku: purchaseRequestItems.sku,
        productName: purchaseRequestItems.productName,
        rawData: purchaseRequestItems.rawData,
      })
      .from(purchaseRequestItems)
      .where(and(
        eq(purchaseRequestItems.userId, input.userId),
        sql`BTRIM(COALESCE(${purchaseRequestItems.supplierOrderNumber}, '')) = ${orderNumber}`,
      )).orderBy(purchaseRequestItems.id).for('update')

    const orderAssignments = resolveOrderPurchaseUrls(requests, input.candidates)
    const resolvedById = new Map(orderAssignments.map(assignment => [assignment.requestId, assignment.url]))
    for (const request of requests) {
      await tx.update(purchaseRequestItems).set({ rawData: {
        ...recordValue(request.rawData), purchaseUrlLookup: { orderNumber, links: input.candidates,
          resolvedUrl: resolvedById.get(request.id) ?? null, observedAt: new Date().toISOString() },
      } }).where(and(eq(purchaseRequestItems.userId, input.userId), eq(purchaseRequestItems.id, request.id)))
    }
    const skus = Array.from(new Set([
      ...requests.map((row) => row.sku.trim()),
      ...(input.skus ?? []).map((sku) => sku.trim()),
    ].filter(Boolean)))
    if (skus.length === 0) {
      return {
        status: 'unmatched' as const,
        orderNumber,
        updated: [],
        candidates: canonicalCandidates,
      }
    }

    const lockedProducts = await tx
      .select({
        id: products.id,
        internalSku: products.internalSku,
        name: products.name,
        metadata: products.metadata,
      })
      .from(products)
      .where(and(
        eq(products.userId, input.userId),
        inArray(products.internalSku, skus),
        eligibleUrlProduct(),
      ))
      .orderBy(products.id).for('update')

    const eligibleSkus = new Set(lockedProducts.map(product => product.internalSku))
    await syncWorkflowUrls(tx, input.userId, requests.flatMap(request => {
      if (!eligibleSkus.has(request.sku)) return []
      const url = resolvedById.get(request.id)
      const itemId = recordValue(recordValue(request.rawData).productWorkflow).itemId
      return url ? [{ sku: request.sku, url, requestId: request.id, orderNumber,
        workflowItemId: typeof itemId === 'string' ? itemId : null }] : []
    }))

    if (lockedProducts.length === 0) {
      return {
        status: 'unmatched' as const,
        orderNumber,
        updated: [],
        candidates: canonicalCandidates,
      }
    }

    const matchedProducts = lockedProducts.map((product) => ({
      productId: product.id,
      sku: product.internalSku,
      productName: product.name,
      currentUrl: purchaseUrlFromMetadata(product.metadata),
    }))
    const resolution = resolvePurchaseUrlAssignments(matchedProducts, canonicalCandidates)
    if (resolution.status !== 'assign') {
      return {
        status: resolution.status,
        orderNumber,
        updated: [],
        candidates: resolution.candidates,
        matchedProducts: matchedProducts.map(({ productId, sku, productName }) => ({
          productId,
          sku,
          productName,
        })),
      }
    }

    const productById = new Map(lockedProducts.map((product) => [product.id, product]))
    const updated: Array<{
      productId: string
      sku: string
      productName: string
      url: string
    }> = []

    for (const assignment of resolution.assignments) {
      const product = productById.get(assignment.productId)
      if (!product || purchaseUrlFromMetadata(product.metadata)) continue

      await tx
        .update(products)
        .set({
          metadata: metadataWithPurchaseUrl(product.metadata, assignment.url),
          updatedAt: new Date(),
        })
        .where(and(eq(products.userId, input.userId), eq(products.id, product.id)))

      await tx.insert(productChangeLogs).values({
        productId: product.id,
        userId: input.userId,
        fieldName: `metadata.esa009m.${PURCHASE_URL_HEADER}`,
        oldValue: null,
        newValue: assignment.url,
      })

      updated.push({
        productId: product.id,
        sku: product.internalSku,
        productName: product.name,
        url: assignment.url,
      })
    }

    return {
      status: updated.length > 0 ? 'updated' as const : 'already_set' as const,
      orderNumber,
      updated,
      candidates: resolution.candidates,
    }
  })
}

/** A successful recheck clears only the failure flag for the URL just checked.
 * A newer edited URL, a discontinued item, or a different failedUrl is kept.
 */
export async function markPurchaseUrlsAsVerifiedOpen(input: { userId: string; url: string; skus: string[] }) {
  const url = canonicalize1688OfferUrl(input.url)
  if (!url) return { updated: [], replaced: 0, updatedWorkflow: 0 }
  const skus = [...new Set(input.skus.map(sku => sku.trim()).filter(Boolean))]
  const masterSkus = skus.filter(sku => !sku.startsWith('new-product:'))
  const workflowIds = skus.filter(sku => /^new-product:[0-9a-f-]{36}$/i.test(sku)).map(sku => sku.slice(12))
  await ensureNewProductWorkflowTables(input.userId)
  return db.transaction(async tx => {
    const candidates = masterSkus.length ? await tx.select({ id: products.id, internalSku: products.internalSku,
      name: products.name, metadata: products.metadata }).from(products).where(and(
      eq(products.userId, input.userId), inArray(products.internalSku, masterSkus), eligibleUrlProduct(),
      sql`${products.metadata}->'purchaseUrlVerification'->>'status' = 'confirm_required'`,
    )).orderBy(products.id).for('update') : []
    const updated: Array<{ id: string; sku: string; productName: string }> = []
    for (const product of candidates) {
      const metadata = recordValue(product.metadata)
      const flag = recordValue(metadata.purchaseUrlVerification)
      if (canonicalize1688OfferUrl(purchaseUrlFromMetadata(metadata)) !== url
        || (typeof flag.failedUrl === 'string' && canonicalize1688OfferUrl(flag.failedUrl) !== url)) continue
      const nextMetadata = { ...metadata }
      delete nextMetadata.purchaseUrlVerification
      await tx.update(products).set({ metadata: nextMetadata, updatedAt: new Date() })
        .where(and(eq(products.userId, input.userId), eq(products.id, product.id)))
      updated.push({ id: product.id, sku: product.internalSku, productName: product.name })
    }
    const workflows = workflowIds.length ? await tx.execute(sql`
      ${eligibleWorkflowCte(input.userId, { workflowIds })}
      UPDATE new_product_workflow_items item
      SET metadata = item.metadata - 'purchaseUrlVerification', updated_at = now()
      FROM eligible_workflows ew
      WHERE item.id = ew.id
        AND item.user_id = ${input.userId}::uuid
        AND item.metadata->'purchaseUrlVerification'->>'status' = 'confirm_required'
        AND (NULLIF(item.metadata->'purchaseUrlVerification'->>'failedUrl', '') IS NULL
          OR regexp_replace(rtrim(split_part(split_part(item.metadata->'purchaseUrlVerification'->>'failedUrl', '?', 1), '#', 1), '/'), '^http://', 'https://') = ${url})
        AND regexp_replace(rtrim(split_part(split_part(item.source_url, '?', 1), '#', 1), '/'), '^http://', 'https://') = ${url}
      RETURNING item.id
    `) : []
    return { updated, replaced: 0, updatedWorkflow: workflows.length }
  })
}

export async function markPurchaseUrlsForVerification(input: {
  userId: string
  url: string
  skus: string[]
  reason?: string | null
}) {
  const url = canonicalize1688OfferUrl(input.url)
  const skus = Array.from(new Set(input.skus.map((sku) => sku.trim()).filter(Boolean)))
  if (!url || skus.length === 0) return { updated: [], replaced: 0, updatedWorkflow: 0 }

  const reason = input.reason?.trim().slice(0, 1_000) || null
  await ensureNewProductWorkflowTables(input.userId)
  const workflowIds = skus.filter(sku => /^new-product:[0-9a-f-]{36}$/i.test(sku)).map(sku => sku.slice(12))
  const relatedCodes = workflowIds.length ? await db.execute<{ sku: string }>(sql`
    ${eligibleWorkflowCte(input.userId, { workflowIds })}
    SELECT DISTINCT codes.sku
    FROM new_product_workflow_items item
    JOIN eligible_workflows ew ON ew.id = item.id
    CROSS JOIN LATERAL (
      SELECT item.sabangnet_code AS sku
      UNION
      SELECT opt->>'sabangnetOptionCode'
      FROM jsonb_array_elements(ew.option_details) opt
    ) codes
    WHERE item.user_id = ${input.userId}::uuid
      AND regexp_replace(rtrim(split_part(split_part(item.source_url, '?', 1), '#', 1), '/'), '^http://', 'https://') = ${url}
      AND NULLIF(btrim(codes.sku), '') IS NOT NULL
    UNION
    SELECT request.sku
    FROM purchase_request_items request
    JOIN eligible_workflows ew
      ON (ew.linked_request_id = request.id::text OR request.raw_data->'productWorkflow'->>'itemId' = ew.id_text)
    WHERE request.user_id = ${input.userId}::uuid
      AND regexp_replace(rtrim(split_part(split_part(ew."sourceUrl", '?', 1), '#', 1), '/'), '^http://', 'https://') = ${url}
  `) : []
  const lookupSkus = [...new Set([...skus.filter(sku => !sku.startsWith('new-product:')), ...relatedCodes.map(row => row.sku)])]
  const sources = lookupSkus.length ? await getPurchaseUrlReplacementSources(input.userId, lookupSkus, url) : []
  return db.transaction(async (tx) => {
    const candidates = await tx
      .select({
        id: products.id,
        internalSku: products.internalSku,
        name: products.name,
        metadata: products.metadata,
      })
      .from(products)
      .where(and(
        eq(products.userId, input.userId),
        inArray(products.internalSku, lookupSkus),
        eligibleUrlProduct(),
      ))
      .orderBy(products.id)
      .for('update')

    const updated: Array<{ id: string; sku: string; productName: string }> = []
    const replacements: Array<{ sku: string; url: string; oldUrl: string | null }> = []
    for (const product of candidates) {
      const currentUrl = purchaseUrlFromMetadata(product.metadata)
      if (canonicalize1688OfferUrl(currentUrl) !== url) continue
      const replacement = sources.find(source => source.sku === product.internalSku)

      await tx
        .update(products)
        .set({
          metadata: replacement ? metadataWithPurchaseUrl(product.metadata, replacement.url)
            : metadataWithPurchaseUrlConfirmationRequired(product.metadata, reason),
          updatedAt: new Date(),
        })
        .where(and(eq(products.userId, input.userId), eq(products.id, product.id)))

      await tx.insert(productChangeLogs).values({
        productId: product.id,
        userId: input.userId,
        fieldName: `metadata.esa009m.${PURCHASE_URL_HEADER}`,
        oldValue: currentUrl,
        newValue: replacement?.url ?? '확인 필요',
      })
      if (replacement) replacements.push({ sku: product.internalSku, url: replacement.url, oldUrl: currentUrl })

      updated.push({ id: product.id, sku: product.internalSku, productName: product.name })
    }

    // A workflow may have a different (failed) URL from its master, or no
    // master row at all. Its own checked URL still authorizes an exact replacement.
    const checkedWorkflowSkus = new Set(relatedCodes.map(row => row.sku))
    const eligibleSources = sources.filter(source => checkedWorkflowSkus.has(source.sku) || replacements.some(row => row.sku === source.sku))
    const workflowReplacements = eligibleSources.map(source => ({ sku: source.sku, url: source.url, oldUrl: url }))
    const updatedWorkflow = await syncWorkflowUrls(tx, input.userId, eligibleSources, [...replacements, ...workflowReplacements])
    // Preserve the failing link for review and future verification when no
    // unambiguous newer purchase is available.
    if (workflowIds.length) await tx.execute(sql`
      ${eligibleWorkflowCte(input.userId, { workflowIds })}
      UPDATE new_product_workflow_items item
      SET metadata = COALESCE(item.metadata, '{}'::jsonb) || jsonb_build_object(
        'purchaseUrlVerification', jsonb_build_object('status', 'confirm_required', 'failedUrl', ${url}::text,
          'reason', ${reason}::text, 'checkedAt', now())), updated_at = now()
      FROM eligible_workflows ew
      WHERE item.id = ew.id
        AND item.user_id = ${input.userId}::uuid
        AND regexp_replace(rtrim(split_part(split_part(item.source_url, '?', 1), '#', 1), '/'), '^http://', 'https://') = ${url}
    `)
    return { updated, replaced: replacements.length, updatedWorkflow }
  })
}

function uniqueCanonicalUrls(values: Array<string | PurchaseUrlCandidate>) {
  return Array.from(new Set(values.flatMap((value) => {
    const url = canonicalize1688OfferUrl(typeof value === 'string' ? value : value.url)
    return url ? [url] : []
  })))
}

function metadataWithPurchaseUrlConfirmationRequired(metadata: unknown, reason: string | null) {
  const root = recordValue(metadata)
  const esa009m = recordValue(root.esa009m)
  return {
    ...root,
    esa009m: {
      ...esa009m,
      [PURCHASE_URL_HEADER]: esa009m[PURCHASE_URL_HEADER] ?? null,
    },
    purchaseUrlVerification: {
      status: 'confirm_required',
      checkedAt: new Date().toISOString(),
      reason,
    },
  }
}
