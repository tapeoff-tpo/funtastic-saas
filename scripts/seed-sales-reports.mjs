#!/usr/bin/env node
/**
 * Non-destructive seed/ingest CLI for Sales Report snapshots & monthly history (0082).
 *
 * Usage:
 *   # Via Bot API (recommended after production deploy):
 *   BOT_INGEST_API_TOKEN=... node scripts/seed-sales-reports.mjs \
 *     --input /tmp/sales_reports_2025_2026_seed.json \
 *     --api https://funtastic-saas-vercel.vercel.app/api/bot/analytics/sales-reports \
 *     [--dry-run]
 *
 *   # Or directly via PostgreSQL DATABASE_URL (after 0082 migration is applied):
 *   DATABASE_URL=... node scripts/seed-sales-reports.mjs \
 *     --input /tmp/sales_reports_2025_2026_seed.json \
 *     --db [--dry-run]
 *
 * Strictly zero-PII: only ingests aggregated channel/SKU/monthly statistics.
 */

import fs from 'node:fs'
import path from 'node:path'

function parseArgs(argv) {
  const args = { input: '', api: '', db: false, dryRun: false, chunkSize: 3 }
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--input' && argv[i + 1]) args.input = argv[++i]
    else if (a === '--api' && argv[i + 1]) args.api = argv[++i]
    else if (a === '--db') args.db = true
    else if (a === '--dry-run') args.dryRun = true
    else if (a === '--chunk-size' && argv[i + 1]) args.chunkSize = Math.max(1, Number(argv[++i]) || 3)
  }
  return args
}

async function postChunk(apiUrl, token, payload) {
  const res = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'x-bot-id': 'sales-report-seed-cli',
    },
    body: JSON.stringify(payload),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`)
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${json?.error || text.slice(0, 300)}`)
  }
  return json
}

async function runViaApi(args, data) {
  const token = process.env.BOT_INGEST_API_TOKEN?.trim()
  if (!token) {
    throw new Error('BOT_INGEST_API_TOKEN 환경 변수가 필요합니다.')
  }
  const snapshots = Array.isArray(data.snapshots) ? data.snapshots : []
  const monthlyHistory = Array.isArray(data.monthlyHistory) ? data.monthlyHistory : []

  console.log(
    `[seed-sales-reports] mode=api dryRun=${args.dryRun} snapshots=${snapshots.length} monthlyHistory=${monthlyHistory.length}`,
  )

  if (monthlyHistory.length > 0) {
    const histRes = await postChunk(args.api, token, {
      dryRun: args.dryRun,
      snapshots: [],
      monthlyHistory,
    })
    console.log('[seed-sales-reports] monthlyHistory result:', histRes)
  }

  for (let i = 0; i < snapshots.length; i += args.chunkSize) {
    const chunk = snapshots.slice(i, i + args.chunkSize)
    const res = await postChunk(args.api, token, {
      dryRun: args.dryRun,
      snapshots: chunk,
      monthlyHistory: [],
    })
    console.log(
      `[seed-sales-reports] chunk ${i + 1}..${i + chunk.length}/${snapshots.length}:`,
      res.snapshotResults?.map((r) => `${r.reportMonth}:${r.snapshotKey}(${Math.round(r.confirmedSalesKrw).toLocaleString()}원)`),
    )
  }
  console.log('[seed-sales-reports] API ingest complete.')
}

async function runViaDb(args, data) {
  const dbUrl = process.env.DATABASE_URL?.trim()
  if (!dbUrl) {
    throw new Error('DATABASE_URL 환경 변수가 필요합니다.')
  }
  const { default: postgres } = await import('postgres')
  const sql = postgres(dbUrl, { ssl: dbUrl.includes('localhost') ? undefined : 'require', max: 2 })
  try {
    const [ws] = await sql`
      SELECT COALESCE(
        (SELECT id FROM user_profiles WHERE deactivated_at IS NULL AND (email ILIKE 'admin123%' OR display_name ILIKE 'admin123%') ORDER BY created_at ASC LIMIT 1),
        (SELECT user_id FROM marketplace_connections ORDER BY created_at ASC LIMIT 1),
        (SELECT user_id FROM orders ORDER BY created_at ASC LIMIT 1)
      ) AS id
    `
    if (!ws?.id) throw new Error('Workspace owner(admin123)를 찾을 수 없습니다.')
    const userId = ws.id
    const snapshots = Array.isArray(data.snapshots) ? data.snapshots : []
    const monthlyHistory = Array.isArray(data.monthlyHistory) ? data.monthlyHistory : []

    console.log(
      `[seed-sales-reports] mode=db dryRun=${args.dryRun} snapshots=${snapshots.length} monthlyHistory=${monthlyHistory.length}`,
    )
    if (args.dryRun) {
      console.log('[seed-sales-reports] dryRun=true — DB writes skipped.')
      return
    }

    await sql.begin(async (tx) => {
      for (const h of monthlyHistory) {
        await tx`
          INSERT INTO sales_report_monthly_history (
            user_id, report_month, b2b_sales_krw, special_sales_krw, b2c_sales_krw,
            shipping_sales_krw, total_sales_krw, gross_profit_krw, gross_profit_rate,
            expected_settlement_krw, source, channel_breakdown, updated_at
          ) VALUES (
            ${userId}, ${h.reportMonth}, ${h.b2bSalesKrw}, ${h.specialSalesKrw}, ${h.b2cSalesKrw},
            ${h.shippingSalesKrw}, ${h.totalSalesKrw}, ${h.grossProfitKrw ?? null}, ${h.grossProfitRate ?? null},
            ${h.expectedSettlementKrw ?? null}, ${h.source}, ${tx.json(h.channelBreakdown ?? {})}, now()
          )
          ON CONFLICT (user_id, report_month) DO UPDATE SET
            b2b_sales_krw = EXCLUDED.b2b_sales_krw,
            special_sales_krw = EXCLUDED.special_sales_krw,
            b2c_sales_krw = EXCLUDED.b2c_sales_krw,
            shipping_sales_krw = EXCLUDED.shipping_sales_krw,
            total_sales_krw = EXCLUDED.total_sales_krw,
            gross_profit_krw = COALESCE(EXCLUDED.gross_profit_krw, sales_report_monthly_history.gross_profit_krw),
            gross_profit_rate = COALESCE(EXCLUDED.gross_profit_rate, sales_report_monthly_history.gross_profit_rate),
            expected_settlement_krw = COALESCE(EXCLUDED.expected_settlement_krw, sales_report_monthly_history.expected_settlement_krw),
            source = EXCLUDED.source,
            channel_breakdown = EXCLUDED.channel_breakdown,
            updated_at = now()
        `
      }

      for (const s of snapshots) {
        if (s.isDefault) {
          await tx`
            UPDATE sales_report_snapshots
            SET is_default = false, updated_at = now()
            WHERE user_id = ${userId} AND report_month = ${s.reportMonth}
          `
        }
        const [saved] = await tx`
          INSERT INTO sales_report_snapshots (
            user_id, report_month, snapshot_key, snapshot_type, title,
            period_start, period_end, as_of_date, month_total_days, progress_days,
            general_progress_rate, coupang_rocket_rounds_total, coupang_rocket_rounds_done,
            coupang_progress_rate, is_default, source_filename,
            confirmed_sales_krw, expected_remaining_sales_krw, projected_month_sales_krw,
            platform_fee_krw, expected_settlement_krw, projected_settlement_krw,
            product_cost_krw, vat_net_krw, sales_vat_krw, purchase_cost_vat_krw, other_input_vat_krw,
            parcel_count, paid_shipping_krw, actual_shipping_cost_krw, box_cost_krw,
            gross_profit_krw, gross_profit_rate, projected_gross_profit_krw,
            sales_excl_shipping_krw, net_sales_excl_shipping_krw, profit_excl_shipping_krw, profit_rate_excl_shipping,
            prev_month_total_sales_krw, prev_month_same_period_krw, prev2_month_total_sales_krw, prev2_month_same_period_krw,
            prev_month_non_special_sales_krw, projected_non_special_sales_krw,
            new_product_sales_krw, new_product_projected_sales_krw, metadata, updated_at
          ) VALUES (
            ${userId}, ${s.reportMonth}, ${s.snapshotKey}, ${s.snapshotType}, ${s.title},
            ${s.periodStart}, ${s.periodEnd}, ${s.asOfDate}, ${s.monthTotalDays}, ${s.progressDays},
            ${s.generalProgressRate}, ${s.coupangRocketRoundsTotal}, ${s.coupangRocketRoundsDone},
            ${s.coupangProgressRate}, ${Boolean(s.isDefault)}, ${s.sourceFilename ?? null},
            ${s.confirmedSalesKrw}, ${s.expectedRemainingSalesKrw}, ${s.projectedMonthSalesKrw},
            ${s.platformFeeKrw}, ${s.expectedSettlementKrw}, ${s.projectedSettlementKrw},
            ${s.productCostKrw}, ${s.vatNetKrw}, ${s.salesVatKrw}, ${s.purchaseCostVatKrw}, ${s.otherInputVatKrw},
            ${s.parcelCount}, ${s.paidShippingKrw}, ${s.actualShippingCostKrw}, ${s.boxCostKrw},
            ${s.grossProfitKrw}, ${s.grossProfitRate}, ${s.projectedGrossProfitKrw},
            ${s.salesExclShippingKrw}, ${s.netSalesExclShippingKrw}, ${s.profitExclShippingKrw}, ${s.profitRateExclShipping},
            ${s.prevMonthTotalSalesKrw ?? null}, ${s.prevMonthSamePeriodKrw ?? null}, ${s.prev2MonthTotalSalesKrw ?? null}, ${s.prev2MonthSamePeriodKrw ?? null},
            ${s.prevMonthNonSpecialSalesKrw ?? null}, ${s.projectedNonSpecialSalesKrw ?? null},
            ${s.newProductSalesKrw ?? 0}, ${s.newProductProjectedSalesKrw ?? 0}, ${tx.json(s.metadata ?? {})}, now()
          )
          ON CONFLICT (user_id, report_month, snapshot_key) DO UPDATE SET
            snapshot_type = EXCLUDED.snapshot_type,
            title = EXCLUDED.title,
            period_start = EXCLUDED.period_start,
            period_end = EXCLUDED.period_end,
            as_of_date = EXCLUDED.as_of_date,
            month_total_days = EXCLUDED.month_total_days,
            progress_days = EXCLUDED.progress_days,
            general_progress_rate = EXCLUDED.general_progress_rate,
            coupang_rocket_rounds_total = EXCLUDED.coupang_rocket_rounds_total,
            coupang_rocket_rounds_done = EXCLUDED.coupang_rocket_rounds_done,
            coupang_progress_rate = EXCLUDED.coupang_progress_rate,
            is_default = EXCLUDED.is_default,
            source_filename = EXCLUDED.source_filename,
            confirmed_sales_krw = EXCLUDED.confirmed_sales_krw,
            expected_remaining_sales_krw = EXCLUDED.expected_remaining_sales_krw,
            projected_month_sales_krw = EXCLUDED.projected_month_sales_krw,
            platform_fee_krw = EXCLUDED.platform_fee_krw,
            expected_settlement_krw = EXCLUDED.expected_settlement_krw,
            projected_settlement_krw = EXCLUDED.projected_settlement_krw,
            product_cost_krw = EXCLUDED.product_cost_krw,
            vat_net_krw = EXCLUDED.vat_net_krw,
            sales_vat_krw = EXCLUDED.sales_vat_krw,
            purchase_cost_vat_krw = EXCLUDED.purchase_cost_vat_krw,
            other_input_vat_krw = EXCLUDED.other_input_vat_krw,
            parcel_count = EXCLUDED.parcel_count,
            paid_shipping_krw = EXCLUDED.paid_shipping_krw,
            actual_shipping_cost_krw = EXCLUDED.actual_shipping_cost_krw,
            box_cost_krw = EXCLUDED.box_cost_krw,
            gross_profit_krw = EXCLUDED.gross_profit_krw,
            gross_profit_rate = EXCLUDED.gross_profit_rate,
            projected_gross_profit_krw = EXCLUDED.projected_gross_profit_krw,
            sales_excl_shipping_krw = EXCLUDED.sales_excl_shipping_krw,
            net_sales_excl_shipping_krw = EXCLUDED.net_sales_excl_shipping_krw,
            profit_excl_shipping_krw = EXCLUDED.profit_excl_shipping_krw,
            profit_rate_excl_shipping = EXCLUDED.profit_rate_excl_shipping,
            prev_month_total_sales_krw = EXCLUDED.prev_month_total_sales_krw,
            prev_month_same_period_krw = EXCLUDED.prev_month_same_period_krw,
            prev2_month_total_sales_krw = EXCLUDED.prev2_month_total_sales_krw,
            prev2_month_same_period_krw = EXCLUDED.prev2_month_same_period_krw,
            prev_month_non_special_sales_krw = EXCLUDED.prev_month_non_special_sales_krw,
            projected_non_special_sales_krw = EXCLUDED.projected_non_special_sales_krw,
            new_product_sales_krw = EXCLUDED.new_product_sales_krw,
            new_product_projected_sales_krw = EXCLUDED.new_product_projected_sales_krw,
            metadata = EXCLUDED.metadata,
            updated_at = now()
          RETURNING id
        `
        const snapshotId = saved.id
        await tx`DELETE FROM sales_report_channel_rows WHERE snapshot_id = ${snapshotId}`
        await tx`DELETE FROM sales_report_sku_rows WHERE snapshot_id = ${snapshotId}`

        for (const ch of s.channels ?? []) {
          await tx`
            INSERT INTO sales_report_channel_rows (
              user_id, snapshot_id, row_order, channel_group, sales_type_label, site_name,
              mall_name, mall_account_id, owner_entity, excluded_from_subtotal,
              general_sales_krw, always_event_sales_krw, event_sales_krw, paid_shipping_krw,
              confirmed_sales_krw, expected_remaining_sales_krw, projected_month_sales_krw,
              fee_rate, platform_fee_krw, expected_settlement_krw, product_cost_krw, vat_net_krw,
              parcel_count, actual_shipping_cost_krw, box_cost_krw, gross_profit_krw, gross_profit_rate,
              net_sales_excl_shipping_krw, profit_excl_shipping_krw, profit_rate_excl_shipping,
              other_input_vat_krw, purchase_cost_vat_krw, sales_vat_krw,
              recent_3m_avg_krw, vs_recent_3m_ratio, prev_month_sales_krw, vs_prev_month_ratio,
              prev_month_same_period_krw, vs_prev_same_period_ratio, order_count
            ) VALUES (
              ${userId}, ${snapshotId}, ${ch.rowOrder}, ${ch.channelGroup}, ${ch.salesTypeLabel}, ${ch.siteName},
              ${ch.mallName ?? null}, ${ch.mallAccountId ?? null}, ${ch.ownerEntity ?? null}, ${Boolean(ch.excludedFromSubtotal)},
              ${ch.generalSalesKrw}, ${ch.alwaysEventSalesKrw}, ${ch.eventSalesKrw}, ${ch.paidShippingKrw},
              ${ch.confirmedSalesKrw}, ${ch.expectedRemainingSalesKrw}, ${ch.projectedMonthSalesKrw},
              ${ch.feeRate ?? null}, ${ch.platformFeeKrw}, ${ch.expectedSettlementKrw}, ${ch.productCostKrw}, ${ch.vatNetKrw},
              ${ch.parcelCount}, ${ch.actualShippingCostKrw}, ${ch.boxCostKrw}, ${ch.grossProfitKrw}, ${ch.grossProfitRate},
              ${ch.netSalesExclShippingKrw}, ${ch.profitExclShippingKrw}, ${ch.profitRateExclShipping},
              ${ch.otherInputVatKrw}, ${ch.purchaseCostVatKrw}, ${ch.salesVatKrw},
              ${ch.recent3mAvgKrw ?? null}, ${ch.vsRecent3mRatio ?? null}, ${ch.prevMonthSalesKrw ?? null}, ${ch.vsPrevMonthRatio ?? null},
              ${ch.prevMonthSamePeriodKrw ?? null}, ${ch.vsPrevSamePeriodRatio ?? null}, ${ch.orderCount ?? 0}
            )
          `
        }

        for (const item of s.skus ?? []) {
          await tx`
            INSERT INTO sales_report_sku_rows (
              user_id, snapshot_id, sku, product_name, option_name,
              quantity, order_count, sales_krw, platform_fee_krw,
              unit_cost_krw, latest_import_unit_cost_krw, latest_import_batch_code,
              product_cost_krw, shipping_and_box_cost_krw, net_profit_krw, profit_rate,
              contribution_share, contribution_grade, margin_alert, is_new_product
            ) VALUES (
              ${userId}, ${snapshotId}, ${item.sku}, ${item.productName}, ${item.optionName ?? null},
              ${item.quantity}, ${item.orderCount}, ${item.salesKrw}, ${item.platformFeeKrw},
              ${item.unitCostKrw ?? null}, ${item.latestImportUnitCostKrw ?? null}, ${item.latestImportBatchCode ?? null},
              ${item.productCostKrw}, ${item.shippingAndBoxCostKrw}, ${item.netProfitKrw}, ${item.profitRate},
              ${item.contributionShare}, ${item.contributionGrade}, ${item.marginAlert}, ${Boolean(item.isNewProduct)}
            )
          `
        }
        console.log(
          `[seed-sales-reports] DB upserted ${s.reportMonth}:${s.snapshotKey} (${Math.round(s.confirmedSalesKrw).toLocaleString()}원, channels=${(s.channels ?? []).length}, skus=${(s.skus ?? []).length})`,
        )
      }
    })
    console.log('[seed-sales-reports] DB ingest complete.')
  } finally {
    await sql.end()
  }
}

async function main() {
  const args = parseArgs(process.argv)
  if (!args.input) {
    console.error('Usage: node scripts/seed-sales-reports.mjs --input <seed.json> (--api <url> | --db) [--dry-run]')
    process.exit(1)
  }
  const absPath = path.resolve(args.input)
  const raw = JSON.parse(fs.readFileSync(absPath, 'utf8'))
  if (args.api) {
    await runViaApi(args, raw)
  } else if (args.db) {
    await runViaDb(args, raw)
  } else {
    throw new Error('--api <url> 또는 --db 중 하나를 지정해야 합니다.')
  }
}

main().catch((err) => {
  console.error('[seed-sales-reports] ERROR:', err instanceof Error ? err.message : err)
  process.exit(1)
})
