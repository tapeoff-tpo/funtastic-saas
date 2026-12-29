import { sql } from 'drizzle-orm'
import { db } from '@/lib/db'

export interface MarketplaceBusinessSetting {
  marketplaceId: string
  systemMarketplaceName: string
  salesExportMarketplaceId: string
  salesFeePercent: string
}

export async function listMarketplaceBusinessSettings(userId: string): Promise<MarketplaceBusinessSetting[]> {
  const result = await db.execute<{
    marketplaceId: string
    systemMarketplaceName: string
    salesExportMarketplaceId: string
    salesFeePercent: string | number | null
  }>(sql`
    SELECT
      marketplace_id AS "marketplaceId",
      system_marketplace_name AS "systemMarketplaceName",
      sales_export_marketplace_id AS "salesExportMarketplaceId",
      sales_fee_percent AS "salesFeePercent"
    FROM marketplace_business_settings
    WHERE user_id = ${userId}
  `)
  return result.map((row) => ({
    marketplaceId: row.marketplaceId,
    systemMarketplaceName: row.systemMarketplaceName,
    salesExportMarketplaceId: row.salesExportMarketplaceId,
    salesFeePercent: row.salesFeePercent == null ? '' : String(row.salesFeePercent),
  }))
}

export async function saveMarketplaceBusinessSetting(input: {
  userId: string
  marketplaceId: string
  systemMarketplaceName: string
  salesExportMarketplaceId: string
  salesFeePercent: number | null
}): Promise<void> {
  await db.execute(sql`
    INSERT INTO marketplace_business_settings (
      user_id,
      marketplace_id,
      system_marketplace_name,
      sales_export_marketplace_id,
      sales_fee_percent,
      updated_at
    )
    VALUES (
      ${input.userId},
      ${input.marketplaceId},
      ${input.systemMarketplaceName},
      ${input.salesExportMarketplaceId},
      ${input.salesFeePercent},
      now()
    )
    ON CONFLICT (user_id, marketplace_id)
    DO UPDATE SET
      system_marketplace_name = EXCLUDED.system_marketplace_name,
      sales_export_marketplace_id = EXCLUDED.sales_export_marketplace_id,
      sales_fee_percent = EXCLUDED.sales_fee_percent,
      updated_at = now()
  `)
}
