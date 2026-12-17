/**
 * 미매핑 마켓상품 자동 추출.
 *
 * 사용자의 주문에 등장한 (marketplaceId, marketplaceItemId) 중에서
 * mapping_sources 에 등록되지 않은 항목을 빈도순으로 반환.
 * 쇼핑몰 ID가 달라도 같은 상품코드가 한 매핑코드에만 연결되어 있으면 매핑된 것으로 본다.
 */
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { db } from '@/lib/db'
import { sql } from 'drizzle-orm'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { SKU_MAPPING_MARKETPLACE_IDS } from '@/lib/orders/mapping-key-marketplaces'

export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const workspaceUserId = await getWorkspaceUserId(user.id)
  const exactOptionId = '__exact__'
  const skuMappingMarketplaceList = sql.join(SKU_MAPPING_MARKETPLACE_IDS.map((id) => sql`${id}`), sql`, `)
  const normalizedOption = (value: ReturnType<typeof sql>) => sql`LOWER(regexp_replace(regexp_replace(regexp_replace(LEFT(COALESCE(${value}, ''), 100), ${'<!\\[CDATA\\[|\\]\\]>'}, '', 'g'), ${'\\s*\\(\\s*\\d+\\s*개\\s*\\)\\s*$'}, '', 'i'), ${'\\s+'}, '', 'g'))`
  const mappingItemId = sql`CASE
    WHEN o.marketplace_id = 'domeggook' THEN COALESCE(
      NULLIF(o.raw_data->>'itemNo', ''),
      NULLIF(o.raw_data->'item'->>'no', ''),
      NULLIF(oi.sku, ''),
      oi.marketplace_item_id
    )
    WHEN o.marketplace_id = 'cjonestyle' THEN COALESCE(
      NULLIF(o.raw_data->>'vendorItemCode', ''),
      NULLIF(o.raw_data->>'itemCode', ''),
      NULLIF(oi.sku, ''),
      oi.marketplace_item_id
    )
    WHEN o.marketplace_id IN (${skuMappingMarketplaceList}) AND NULLIF(oi.sku, '') IS NOT NULL THEN oi.sku
    ELSE oi.marketplace_item_id
  END`
  const mappingCandidateIds = sql`array_remove(ARRAY[
    ${mappingItemId},
    NULLIF(oi.marketplace_item_id, ''),
    NULLIF(oi.sku, ''),
    NULLIF(o.raw_data->>'optionManageCode', ''),
    NULLIF(o.raw_data->>'productId', ''),
    NULLIF(o.raw_data->>'originalProductId', ''),
    NULLIF(o.raw_data->>'sellerProductCode', ''),
    NULLIF(o.raw_data->>'itemKey', ''),
    NULLIF(o.raw_data->>'itemCode', ''),
    NULLIF(o.raw_data->>'vendorItemCode', ''),
    NULLIF(o.raw_data->>'affiliateItemCode', ''),
    NULLIF(o.raw_data->>'productCode', ''),
    NULLIF(o.raw_data->>'goodsCode', ''),
    NULLIF(o.raw_data->>'goodsNo', ''),
    NULLIF(o.raw_data->>'itemNo', ''),
    NULLIF(o.raw_data->>'originProductNo', ''),
    NULLIF(o.raw_data->>'sellerItemCode', ''),
    NULLIF(o.raw_data->>'marketplaceProductId', ''),
    NULLIF(o.raw_data->>'marketplaceItemId', ''),
    NULLIF(o.raw_data->>'optionCode', ''),
    NULLIF(o.raw_data->'item'->>'no', ''),
    NULLIF(o.raw_data->'item'->>'itemCustomCode', ''),
    NULLIF(o.raw_data->'orderIdentity'->'itemIds'->>0, ''),
    NULLIF(o.raw_data->'orderIdentity'->'itemIds'->>1, ''),
    NULLIF(o.raw_data->'orderIdentity'->'itemIds'->>2, ''),
    NULLIF(o.raw_data->'orderIdentity'->'itemIds'->>3, '')
  ]::text[], NULL)`
  const sourceProductMatches = (source: ReturnType<typeof sql>) => sql`(
    ${source}.marketplace_product_id = ANY(${mappingCandidateIds})
    OR EXISTS (
      SELECT 1
      FROM unnest(${mappingCandidateIds}) AS candidate_id(value)
      WHERE candidate_id.value LIKE ${source}.marketplace_product_id || '-%'
    )
  )`

  // 최근 90일 내 주문에 등장한 마켓상품 중 매핑되지 않은 항목.
  // 주문행 번호가 marketplace_item_id 로 들어오는 마켓은
  // order_items.sku 에 보관된 판매자 자체코드/옵션관리코드를 매핑키로 사용한다.
  // 사방넷 방식 매칭:
  //   - 단품매핑: ms.product_id || '-' || ms.option_id == oi.marketplace_item_id  (option_id != '')
  //   - 품번매핑: ms.option_id = '' AND (ms.product_id == oi.marketplace_item_id
  //                                    OR oi.marketplace_item_id LIKE ms.product_id || '-%')
  // 둘 중 하나라도 hit 하면 매핑됨, 모두 미스면 미매핑.
  const rows = await db.execute(sql`
    SELECT
      o.marketplace_id AS "marketplaceId",
      ${mappingItemId} AS "marketplaceItemId",
      MAX(oi.product_name) AS "productName",
      MAX(oi.option_text) AS "optionText",
      COUNT(*)::int AS "occurrences",
      MAX(o.ordered_at) AS "lastSeenAt"
    FROM order_items oi
    INNER JOIN orders o ON o.id = oi.order_id
    WHERE o.user_id = ${workspaceUserId}
      AND oi.marketplace_item_id IS NOT NULL
      AND oi.marketplace_item_id <> ''
      AND NOT (o.marketplace_id = 'onchannel' AND oi.marketplace_item_id ~* '^MO_[0-9]+$')
      AND o.ordered_at > NOW() - INTERVAL '90 days'
      AND NOT EXISTS (
          SELECT 1 FROM mapping_sources ms
          WHERE ms.user_id = o.user_id
            AND ms.marketplace_id = o.marketplace_id
            AND (
              -- 단품매핑 정확일치
              (ms.marketplace_option_id <> ''
                AND (
                  ${mappingItemId} = ms.marketplace_product_id || '-' || ms.marketplace_option_id
                  OR (ms.marketplace_option_id = ${exactOptionId}
                    AND ${sourceProductMatches(sql`ms`)})
                  OR (${sourceProductMatches(sql`ms`)}
                    AND ${normalizedOption(sql`oi.option_text`)} = ${normalizedOption(sql`ms.marketplace_option_id`)})
                ))
              -- 품번매핑: 풀 일치 또는 productId+ "-" prefix
              OR (ms.marketplace_option_id = ''
                AND NULLIF(BTRIM(COALESCE(oi.option_text, '')), '') IS NULL
                AND ${sourceProductMatches(sql`ms`)})
            )
        )
    -- Repeating the SQL fragment creates distinct parameters, so PostgreSQL
    -- cannot recognize the SELECT expression as the same grouping expression.
    GROUP BY 1, 2
    ORDER BY occurrences DESC
    LIMIT 500
  `)

  return NextResponse.json({ items: rows })
}
