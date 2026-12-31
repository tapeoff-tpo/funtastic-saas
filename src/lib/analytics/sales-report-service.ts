/**
 * Non-destructive persistence & query service for Sales Report Analytics (0082).
 *
 * - Strictly workspace-scoped (`getWorkspaceUserId`)
 * - Zero customer PII stored or returned
 * - Enriches SKU rows with latest `cost_import_batch_items` landed cost for margin comparison
 */

import { z } from 'zod'
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  costImportBatches,
  costImportBatchItems,
  salesReportChannelRows,
  salesReportMonthlyHistory,
  salesReportSkuRows,
  salesReportSnapshots,
} from '@/lib/db/schema'
import { computeGroupSubtotalsAndTotal, roundNum } from './sales-report-formulas'
import type {
  ContributionGrade,
  MarginAlertLevel,
  SalesChannelGroup,
  SalesReportChannelRowInput,
  SalesReportDetailResponse,
  SalesReportMonthlyHistoryInput,
  SalesReportSkuRowInput,
  SalesReportSnapshotInput,
  SalesReportSnapshotSummary,
  SalesReportSnapshotType,
} from './sales-report-types'

const channelRowSchema = z.object({
  rowOrder: z.number().int().min(0),
  channelGroup: z.enum(['B2B', 'SPECIAL', 'B2C']),
  salesTypeLabel: z.string().min(1),
  siteName: z.string().min(1),
  mallName: z.string().nullable().optional(),
  mallAccountId: z.string().nullable().optional(),
  ownerEntity: z.string().nullable().optional(),
  excludedFromSubtotal: z.boolean().optional().default(false),
  generalSalesKrw: z.number().finite(),
  alwaysEventSalesKrw: z.number().finite().default(0),
  eventSalesKrw: z.number().finite().default(0),
  paidShippingKrw: z.number().finite().default(0),
  confirmedSalesKrw: z.number().finite(),
  expectedRemainingSalesKrw: z.number().finite().default(0),
  projectedMonthSalesKrw: z.number().finite(),
  feeRate: z.number().finite().nullable().optional().default(null),
  platformFeeKrw: z.number().finite().default(0),
  expectedSettlementKrw: z.number().finite().default(0),
  productCostKrw: z.number().finite().default(0),
  vatNetKrw: z.number().finite().default(0),
  parcelCount: z.number().int().min(0).default(0),
  actualShippingCostKrw: z.number().finite().default(0),
  boxCostKrw: z.number().finite().default(0),
  grossProfitKrw: z.number().finite().default(0),
  grossProfitRate: z.number().finite().default(0),
  netSalesExclShippingKrw: z.number().finite().default(0),
  profitExclShippingKrw: z.number().finite().default(0),
  profitRateExclShipping: z.number().finite().default(0),
  otherInputVatKrw: z.number().finite().default(0),
  purchaseCostVatKrw: z.number().finite().default(0),
  salesVatKrw: z.number().finite().default(0),
  recent3mAvgKrw: z.number().finite().nullable().optional(),
  vsRecent3mRatio: z.number().finite().nullable().optional(),
  prevMonthSalesKrw: z.number().finite().nullable().optional(),
  vsPrevMonthRatio: z.number().finite().nullable().optional(),
  prevMonthSamePeriodKrw: z.number().finite().nullable().optional(),
  vsPrevSamePeriodRatio: z.number().finite().nullable().optional(),
  orderCount: z.number().int().min(0).optional().default(0),
})

const skuRowSchema = z.object({
  sku: z.string().min(1),
  productName: z.string().min(1),
  optionName: z.string().nullable().optional(),
  quantity: z.number().int().min(0),
  orderCount: z.number().int().min(0).default(0),
  salesKrw: z.number().finite(),
  platformFeeKrw: z.number().finite().default(0),
  unitCostKrw: z.number().finite().nullable().optional().default(null),
  latestImportUnitCostKrw: z.number().finite().nullable().optional(),
  latestImportBatchCode: z.string().nullable().optional(),
  productCostKrw: z.number().finite().default(0),
  shippingAndBoxCostKrw: z.number().finite().default(0),
  netProfitKrw: z.number().finite().default(0),
  profitRate: z.number().finite().default(0),
  contributionShare: z.number().finite().default(0),
  contributionGrade: z.enum(['S', 'A', 'B', 'C', 'D', 'F', 'N']).default('F'),
  marginAlert: z.enum(['high', 'healthy', 'normal', 'low', 'negative']).default('normal'),
  isNewProduct: z.boolean().optional().default(false),
})

const snapshotSchema = z.object({
  reportMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  snapshotKey: z.string().min(1).max(120),
  snapshotType: z.enum(['excel_report', 'final_combined', 'live_aggregate', 'historical_summary']),
  title: z.string().min(1).max(200),
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  asOfDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  monthTotalDays: z.number().int().min(28).max(31),
  progressDays: z.number().int().min(0).max(31),
  generalProgressRate: z.number().finite().default(0),
  coupangRocketRoundsTotal: z.number().int().min(0).default(9),
  coupangRocketRoundsDone: z.number().int().min(0).default(0),
  coupangProgressRate: z.number().finite().default(0),
  isDefault: z.boolean().optional().default(false),
  sourceFilename: z.string().nullable().optional(),
  confirmedSalesKrw: z.number().finite().default(0),
  expectedRemainingSalesKrw: z.number().finite().default(0),
  projectedMonthSalesKrw: z.number().finite().default(0),
  platformFeeKrw: z.number().finite().default(0),
  expectedSettlementKrw: z.number().finite().default(0),
  projectedSettlementKrw: z.number().finite().default(0),
  productCostKrw: z.number().finite().default(0),
  vatNetKrw: z.number().finite().default(0),
  salesVatKrw: z.number().finite().default(0),
  purchaseCostVatKrw: z.number().finite().default(0),
  otherInputVatKrw: z.number().finite().default(0),
  parcelCount: z.number().int().min(0).default(0),
  paidShippingKrw: z.number().finite().default(0),
  actualShippingCostKrw: z.number().finite().default(0),
  boxCostKrw: z.number().finite().default(0),
  grossProfitKrw: z.number().finite().default(0),
  grossProfitRate: z.number().finite().default(0),
  projectedGrossProfitKrw: z.number().finite().default(0),
  salesExclShippingKrw: z.number().finite().default(0),
  netSalesExclShippingKrw: z.number().finite().default(0),
  profitExclShippingKrw: z.number().finite().default(0),
  profitRateExclShipping: z.number().finite().default(0),
  prevMonthTotalSalesKrw: z.number().finite().nullable().optional(),
  prevMonthSamePeriodKrw: z.number().finite().nullable().optional(),
  prev2MonthTotalSalesKrw: z.number().finite().nullable().optional(),
  prev2MonthSamePeriodKrw: z.number().finite().nullable().optional(),
  prevMonthNonSpecialSalesKrw: z.number().finite().nullable().optional(),
  projectedNonSpecialSalesKrw: z.number().finite().nullable().optional(),
  newProductSalesKrw: z.number().finite().optional().default(0),
  newProductProjectedSalesKrw: z.number().finite().optional().default(0),
  metadata: z.record(z.string(), z.unknown()).optional().default({}),
  channels: z.array(channelRowSchema).default([]),
  skus: z.array(skuRowSchema).default([]),
})

const monthlyHistorySchema = z.object({
  reportMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  b2bSalesKrw: z.number().finite().default(0),
  specialSalesKrw: z.number().finite().default(0),
  b2cSalesKrw: z.number().finite().default(0),
  shippingSalesKrw: z.number().finite().default(0),
  totalSalesKrw: z.number().finite().default(0),
  grossProfitKrw: z.number().finite().nullable().optional(),
  grossProfitRate: z.number().finite().nullable().optional(),
  expectedSettlementKrw: z.number().finite().nullable().optional(),
  source: z
    .enum(['excel_history', 'excel_report', 'final_combined', 'live_aggregate'])
    .default('excel_history'),
  channelBreakdown: z.record(z.string(), z.unknown()).optional().default({}),
})

const ingestPayloadSchema = z.object({
  dryRun: z.boolean().optional(),
  snapshots: z.array(snapshotSchema).optional().default([]),
  monthlyHistory: z.array(monthlyHistorySchema).optional().default([]),
})

export function parseSalesReportIngestPayload(
  raw: unknown,
  defaultDryRun = false,
):
  | {
      ok: true
      dryRun: boolean
      snapshots: SalesReportSnapshotInput[]
      monthlyHistory: SalesReportMonthlyHistoryInput[]
    }
  | { ok: false; error: string } {
  const parsed = ingestPayloadSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return {
      ok: false,
      error: `매출보고 페이로드 형식 오류: ${issue?.path?.join('.') || 'root'} - ${issue?.message ?? 'invalid'}`,
    }
  }
  const { snapshots, monthlyHistory, dryRun } = parsed.data
  if (snapshots.length === 0 && monthlyHistory.length === 0) {
    return { ok: false, error: 'snapshots 또는 monthlyHistory 중 하나 이상이 필요합니다.' }
  }
  return {
    ok: true,
    dryRun: dryRun ?? defaultDryRun,
    snapshots: snapshots as SalesReportSnapshotInput[],
    monthlyHistory: monthlyHistory as SalesReportMonthlyHistoryInput[],
  }
}

function toNum(v: string | number | null | undefined): number {
  if (v === null || v === undefined) return 0
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : 0
}

function toOptNum(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined) return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

function numStr(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '0'
  return String(roundNum(v, 6))
}

function optNumStr(v: number | null | undefined): string | null {
  if (v === null || v === undefined || !Number.isFinite(v)) return null
  return String(roundNum(v, 6))
}

export async function upsertSalesReportData(params: {
  workspaceUserId: string
  dryRun?: boolean
  snapshots?: SalesReportSnapshotInput[]
  monthlyHistory?: SalesReportMonthlyHistoryInput[]
}): Promise<{
  ok: true
  dryRun: boolean
  snapshotsProcessed: number
  channelRowsWritten: number
  skuRowsWritten: number
  historyRowsProcessed: number
  snapshotResults: Array<{
    reportMonth: string
    snapshotKey: string
    title: string
    confirmedSalesKrw: number
    grossProfitKrw: number
    grossProfitRate: number
    channelCount: number
    skuCount: number
  }>
}> {
  const snapshots = params.snapshots ?? []
  const monthlyHistory = params.monthlyHistory ?? []
  const dryRun = Boolean(params.dryRun)

  const snapshotResults = snapshots.map((s) => ({
    reportMonth: s.reportMonth,
    snapshotKey: s.snapshotKey,
    title: s.title,
    confirmedSalesKrw: s.confirmedSalesKrw,
    grossProfitKrw: s.grossProfitKrw,
    grossProfitRate: s.grossProfitRate,
    channelCount: s.channels.length,
    skuCount: s.skus.length,
  }))

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      snapshotsProcessed: snapshots.length,
      channelRowsWritten: snapshots.reduce((sum, s) => sum + s.channels.length, 0),
      skuRowsWritten: snapshots.reduce((sum, s) => sum + s.skus.length, 0),
      historyRowsProcessed: monthlyHistory.length,
      snapshotResults,
    }
  }

  let channelRowsWritten = 0
  let skuRowsWritten = 0

  await db.transaction(async (tx) => {
    for (const snap of snapshots) {
      if (snap.isDefault) {
        await tx
          .update(salesReportSnapshots)
          .set({ isDefault: false, updatedAt: new Date() })
          .where(
            and(
              eq(salesReportSnapshots.userId, params.workspaceUserId),
              eq(salesReportSnapshots.reportMonth, snap.reportMonth),
            ),
          )
      }

      const [saved] = await tx
        .insert(salesReportSnapshots)
        .values({
          userId: params.workspaceUserId,
          reportMonth: snap.reportMonth,
          snapshotKey: snap.snapshotKey,
          snapshotType: snap.snapshotType,
          title: snap.title,
          periodStart: snap.periodStart,
          periodEnd: snap.periodEnd,
          asOfDate: snap.asOfDate,
          monthTotalDays: snap.monthTotalDays,
          progressDays: snap.progressDays,
          generalProgressRate: numStr(snap.generalProgressRate),
          coupangRocketRoundsTotal: snap.coupangRocketRoundsTotal,
          coupangRocketRoundsDone: snap.coupangRocketRoundsDone,
          coupangProgressRate: numStr(snap.coupangProgressRate),
          isDefault: Boolean(snap.isDefault),
          sourceFilename: snap.sourceFilename ?? null,
          confirmedSalesKrw: numStr(snap.confirmedSalesKrw),
          expectedRemainingSalesKrw: numStr(snap.expectedRemainingSalesKrw),
          projectedMonthSalesKrw: numStr(snap.projectedMonthSalesKrw),
          platformFeeKrw: numStr(snap.platformFeeKrw),
          expectedSettlementKrw: numStr(snap.expectedSettlementKrw),
          projectedSettlementKrw: numStr(snap.projectedSettlementKrw),
          productCostKrw: numStr(snap.productCostKrw),
          vatNetKrw: numStr(snap.vatNetKrw),
          salesVatKrw: numStr(snap.salesVatKrw),
          purchaseCostVatKrw: numStr(snap.purchaseCostVatKrw),
          otherInputVatKrw: numStr(snap.otherInputVatKrw),
          parcelCount: snap.parcelCount,
          paidShippingKrw: numStr(snap.paidShippingKrw),
          actualShippingCostKrw: numStr(snap.actualShippingCostKrw),
          boxCostKrw: numStr(snap.boxCostKrw),
          grossProfitKrw: numStr(snap.grossProfitKrw),
          grossProfitRate: numStr(snap.grossProfitRate),
          projectedGrossProfitKrw: numStr(snap.projectedGrossProfitKrw),
          salesExclShippingKrw: numStr(snap.salesExclShippingKrw),
          netSalesExclShippingKrw: numStr(snap.netSalesExclShippingKrw),
          profitExclShippingKrw: numStr(snap.profitExclShippingKrw),
          profitRateExclShipping: numStr(snap.profitRateExclShipping),
          prevMonthTotalSalesKrw: optNumStr(snap.prevMonthTotalSalesKrw),
          prevMonthSamePeriodKrw: optNumStr(snap.prevMonthSamePeriodKrw),
          prev2MonthTotalSalesKrw: optNumStr(snap.prev2MonthTotalSalesKrw),
          prev2MonthSamePeriodKrw: optNumStr(snap.prev2MonthSamePeriodKrw),
          prevMonthNonSpecialSalesKrw: optNumStr(snap.prevMonthNonSpecialSalesKrw),
          projectedNonSpecialSalesKrw: optNumStr(snap.projectedNonSpecialSalesKrw),
          newProductSalesKrw: numStr(snap.newProductSalesKrw ?? 0),
          newProductProjectedSalesKrw: numStr(snap.newProductProjectedSalesKrw ?? 0),
          metadata: snap.metadata ?? {},
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [
            salesReportSnapshots.userId,
            salesReportSnapshots.reportMonth,
            salesReportSnapshots.snapshotKey,
          ],
          set: {
            snapshotType: snap.snapshotType,
            title: snap.title,
            periodStart: snap.periodStart,
            periodEnd: snap.periodEnd,
            asOfDate: snap.asOfDate,
            monthTotalDays: snap.monthTotalDays,
            progressDays: snap.progressDays,
            generalProgressRate: numStr(snap.generalProgressRate),
            coupangRocketRoundsTotal: snap.coupangRocketRoundsTotal,
            coupangRocketRoundsDone: snap.coupangRocketRoundsDone,
            coupangProgressRate: numStr(snap.coupangProgressRate),
            isDefault: Boolean(snap.isDefault),
            sourceFilename: snap.sourceFilename ?? null,
            confirmedSalesKrw: numStr(snap.confirmedSalesKrw),
            expectedRemainingSalesKrw: numStr(snap.expectedRemainingSalesKrw),
            projectedMonthSalesKrw: numStr(snap.projectedMonthSalesKrw),
            platformFeeKrw: numStr(snap.platformFeeKrw),
            expectedSettlementKrw: numStr(snap.expectedSettlementKrw),
            projectedSettlementKrw: numStr(snap.projectedSettlementKrw),
            productCostKrw: numStr(snap.productCostKrw),
            vatNetKrw: numStr(snap.vatNetKrw),
            salesVatKrw: numStr(snap.salesVatKrw),
            purchaseCostVatKrw: numStr(snap.purchaseCostVatKrw),
            otherInputVatKrw: numStr(snap.otherInputVatKrw),
            parcelCount: snap.parcelCount,
            paidShippingKrw: numStr(snap.paidShippingKrw),
            actualShippingCostKrw: numStr(snap.actualShippingCostKrw),
            boxCostKrw: numStr(snap.boxCostKrw),
            grossProfitKrw: numStr(snap.grossProfitKrw),
            grossProfitRate: numStr(snap.grossProfitRate),
            projectedGrossProfitKrw: numStr(snap.projectedGrossProfitKrw),
            salesExclShippingKrw: numStr(snap.salesExclShippingKrw),
            netSalesExclShippingKrw: numStr(snap.netSalesExclShippingKrw),
            profitExclShippingKrw: numStr(snap.profitExclShippingKrw),
            profitRateExclShipping: numStr(snap.profitRateExclShipping),
            prevMonthTotalSalesKrw: optNumStr(snap.prevMonthTotalSalesKrw),
            prevMonthSamePeriodKrw: optNumStr(snap.prevMonthSamePeriodKrw),
            prev2MonthTotalSalesKrw: optNumStr(snap.prev2MonthTotalSalesKrw),
            prev2MonthSamePeriodKrw: optNumStr(snap.prev2MonthSamePeriodKrw),
            prevMonthNonSpecialSalesKrw: optNumStr(snap.prevMonthNonSpecialSalesKrw),
            projectedNonSpecialSalesKrw: optNumStr(snap.projectedNonSpecialSalesKrw),
            newProductSalesKrw: numStr(snap.newProductSalesKrw ?? 0),
            newProductProjectedSalesKrw: numStr(snap.newProductProjectedSalesKrw ?? 0),
            metadata: snap.metadata ?? {},
            updatedAt: new Date(),
          },
        })
        .returning({ id: salesReportSnapshots.id })

      const snapshotId = saved.id

      // Replace child rows cleanly within the same transaction
      await tx
        .delete(salesReportChannelRows)
        .where(eq(salesReportChannelRows.snapshotId, snapshotId))
      await tx.delete(salesReportSkuRows).where(eq(salesReportSkuRows.snapshotId, snapshotId))

      if (snap.channels.length > 0) {
        const chunkSize = 200
        for (let i = 0; i < snap.channels.length; i += chunkSize) {
          const chunk = snap.channels.slice(i, i + chunkSize)
          await tx.insert(salesReportChannelRows).values(
            chunk.map((ch) => ({
              userId: params.workspaceUserId,
              snapshotId,
              rowOrder: ch.rowOrder,
              channelGroup: ch.channelGroup,
              salesTypeLabel: ch.salesTypeLabel,
              siteName: ch.siteName,
              mallName: ch.mallName ?? null,
              mallAccountId: ch.mallAccountId ?? null,
              ownerEntity: ch.ownerEntity ?? null,
              excludedFromSubtotal: Boolean(ch.excludedFromSubtotal),
              generalSalesKrw: numStr(ch.generalSalesKrw),
              alwaysEventSalesKrw: numStr(ch.alwaysEventSalesKrw),
              eventSalesKrw: numStr(ch.eventSalesKrw),
              paidShippingKrw: numStr(ch.paidShippingKrw),
              confirmedSalesKrw: numStr(ch.confirmedSalesKrw),
              expectedRemainingSalesKrw: numStr(ch.expectedRemainingSalesKrw),
              projectedMonthSalesKrw: numStr(ch.projectedMonthSalesKrw),
              feeRate: optNumStr(ch.feeRate),
              platformFeeKrw: numStr(ch.platformFeeKrw),
              expectedSettlementKrw: numStr(ch.expectedSettlementKrw),
              productCostKrw: numStr(ch.productCostKrw),
              vatNetKrw: numStr(ch.vatNetKrw),
              parcelCount: ch.parcelCount,
              actualShippingCostKrw: numStr(ch.actualShippingCostKrw),
              boxCostKrw: numStr(ch.boxCostKrw),
              grossProfitKrw: numStr(ch.grossProfitKrw),
              grossProfitRate: numStr(ch.grossProfitRate),
              netSalesExclShippingKrw: numStr(ch.netSalesExclShippingKrw),
              profitExclShippingKrw: numStr(ch.profitExclShippingKrw),
              profitRateExclShipping: numStr(ch.profitRateExclShipping),
              otherInputVatKrw: numStr(ch.otherInputVatKrw),
              purchaseCostVatKrw: numStr(ch.purchaseCostVatKrw),
              salesVatKrw: numStr(ch.salesVatKrw),
              recent3mAvgKrw: optNumStr(ch.recent3mAvgKrw),
              vsRecent3mRatio: optNumStr(ch.vsRecent3mRatio),
              prevMonthSalesKrw: optNumStr(ch.prevMonthSalesKrw),
              vsPrevMonthRatio: optNumStr(ch.vsPrevMonthRatio),
              prevMonthSamePeriodKrw: optNumStr(ch.prevMonthSamePeriodKrw),
              vsPrevSamePeriodRatio: optNumStr(ch.vsPrevSamePeriodRatio),
              orderCount: ch.orderCount ?? 0,
            })),
          )
          channelRowsWritten += chunk.length
        }
      }

      if (snap.skus.length > 0) {
        const chunkSize = 250
        for (let i = 0; i < snap.skus.length; i += chunkSize) {
          const chunk = snap.skus.slice(i, i + chunkSize)
          await tx.insert(salesReportSkuRows).values(
            chunk.map((item) => ({
              userId: params.workspaceUserId,
              snapshotId,
              sku: item.sku,
              productName: item.productName,
              optionName: item.optionName ?? null,
              quantity: item.quantity,
              orderCount: item.orderCount,
              salesKrw: numStr(item.salesKrw),
              platformFeeKrw: numStr(item.platformFeeKrw),
              unitCostKrw: optNumStr(item.unitCostKrw),
              latestImportUnitCostKrw: optNumStr(item.latestImportUnitCostKrw),
              latestImportBatchCode: item.latestImportBatchCode ?? null,
              productCostKrw: numStr(item.productCostKrw),
              shippingAndBoxCostKrw: numStr(item.shippingAndBoxCostKrw),
              netProfitKrw: numStr(item.netProfitKrw),
              profitRate: numStr(item.profitRate),
              contributionShare: numStr(item.contributionShare),
              contributionGrade: item.contributionGrade,
              marginAlert: item.marginAlert,
              isNewProduct: Boolean(item.isNewProduct),
            })),
          )
          skuRowsWritten += chunk.length
        }
      }

      // If this snapshot is the default for its month, sync monthly history row too
      if (snap.isDefault && snap.snapshotType !== 'live_aggregate') {
        const { groupSubtotals } = computeGroupSubtotalsAndTotal(snap.channels)
        const b2bExclShip =
          groupSubtotals.B2B.generalSalesKrw +
          groupSubtotals.B2B.alwaysEventSalesKrw +
          groupSubtotals.B2B.eventSalesKrw
        const specialExclShip =
          groupSubtotals.SPECIAL.generalSalesKrw +
          groupSubtotals.SPECIAL.alwaysEventSalesKrw +
          groupSubtotals.SPECIAL.eventSalesKrw
        const b2cExclShip =
          groupSubtotals.B2C.generalSalesKrw +
          groupSubtotals.B2C.alwaysEventSalesKrw +
          groupSubtotals.B2C.eventSalesKrw

        await tx
          .insert(salesReportMonthlyHistory)
          .values({
            userId: params.workspaceUserId,
            reportMonth: snap.reportMonth,
            b2bSalesKrw: numStr(b2bExclShip),
            specialSalesKrw: numStr(specialExclShip),
            b2cSalesKrw: numStr(b2cExclShip),
            shippingSalesKrw: numStr(snap.paidShippingKrw),
            totalSalesKrw: numStr(snap.confirmedSalesKrw),
            grossProfitKrw: optNumStr(snap.grossProfitKrw),
            grossProfitRate: optNumStr(snap.grossProfitRate),
            expectedSettlementKrw: optNumStr(snap.expectedSettlementKrw),
            source: snap.snapshotType === 'final_combined' ? 'final_combined' : 'excel_report',
            channelBreakdown: {
              b2bConfirmedKrw: roundNum(groupSubtotals.B2B.confirmedSalesKrw, 2),
              specialConfirmedKrw: roundNum(groupSubtotals.SPECIAL.confirmedSalesKrw, 2),
              b2cConfirmedKrw: roundNum(groupSubtotals.B2C.confirmedSalesKrw, 2),
            },
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: [salesReportMonthlyHistory.userId, salesReportMonthlyHistory.reportMonth],
            set: {
              b2bSalesKrw: numStr(b2bExclShip),
              specialSalesKrw: numStr(specialExclShip),
              b2cSalesKrw: numStr(b2cExclShip),
              shippingSalesKrw: numStr(snap.paidShippingKrw),
              totalSalesKrw: numStr(snap.confirmedSalesKrw),
              grossProfitKrw: optNumStr(snap.grossProfitKrw),
              grossProfitRate: optNumStr(snap.grossProfitRate),
              expectedSettlementKrw: optNumStr(snap.expectedSettlementKrw),
              source: snap.snapshotType === 'final_combined' ? 'final_combined' : 'excel_report',
              channelBreakdown: {
                b2bConfirmedKrw: roundNum(groupSubtotals.B2B.confirmedSalesKrw, 2),
                specialConfirmedKrw: roundNum(groupSubtotals.SPECIAL.confirmedSalesKrw, 2),
                b2cConfirmedKrw: roundNum(groupSubtotals.B2C.confirmedSalesKrw, 2),
              },
              updatedAt: new Date(),
            },
          })
      }
    }

    for (const h of monthlyHistory) {
      await tx
        .insert(salesReportMonthlyHistory)
        .values({
          userId: params.workspaceUserId,
          reportMonth: h.reportMonth,
          b2bSalesKrw: numStr(h.b2bSalesKrw),
          specialSalesKrw: numStr(h.specialSalesKrw),
          b2cSalesKrw: numStr(h.b2cSalesKrw),
          shippingSalesKrw: numStr(h.shippingSalesKrw),
          totalSalesKrw: numStr(h.totalSalesKrw),
          grossProfitKrw: optNumStr(h.grossProfitKrw),
          grossProfitRate: optNumStr(h.grossProfitRate),
          expectedSettlementKrw: optNumStr(h.expectedSettlementKrw),
          source: h.source,
          channelBreakdown: h.channelBreakdown ?? {},
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [salesReportMonthlyHistory.userId, salesReportMonthlyHistory.reportMonth],
          set: {
            b2bSalesKrw: numStr(h.b2bSalesKrw),
            specialSalesKrw: numStr(h.specialSalesKrw),
            b2cSalesKrw: numStr(h.b2cSalesKrw),
            shippingSalesKrw: numStr(h.shippingSalesKrw),
            totalSalesKrw: numStr(h.totalSalesKrw),
            grossProfitKrw: sql`COALESCE(${optNumStr(h.grossProfitKrw)}::numeric, ${salesReportMonthlyHistory.grossProfitKrw})`,
            grossProfitRate: sql`COALESCE(${optNumStr(h.grossProfitRate)}::numeric, ${salesReportMonthlyHistory.grossProfitRate})`,
            expectedSettlementKrw: sql`COALESCE(${optNumStr(h.expectedSettlementKrw)}::numeric, ${salesReportMonthlyHistory.expectedSettlementKrw})`,
            source: h.source,
            channelBreakdown: h.channelBreakdown ?? {},
            updatedAt: new Date(),
          },
        })
    }
  })

  return {
    ok: true,
    dryRun: false,
    snapshotsProcessed: snapshots.length,
    channelRowsWritten,
    skuRowsWritten,
    historyRowsProcessed: monthlyHistory.length,
    snapshotResults,
  }
}

function mapSnapshotRow(row: typeof salesReportSnapshots.$inferSelect): SalesReportSnapshotSummary {
  return {
    id: row.id,
    reportMonth: row.reportMonth,
    snapshotKey: row.snapshotKey,
    snapshotType: row.snapshotType as SalesReportSnapshotType,
    title: row.title,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    asOfDate: row.asOfDate,
    monthTotalDays: row.monthTotalDays,
    progressDays: row.progressDays,
    generalProgressRate: toNum(row.generalProgressRate),
    coupangRocketRoundsTotal: row.coupangRocketRoundsTotal,
    coupangRocketRoundsDone: row.coupangRocketRoundsDone,
    coupangProgressRate: toNum(row.coupangProgressRate),
    isDefault: row.isDefault,
    sourceFilename: row.sourceFilename,
    confirmedSalesKrw: toNum(row.confirmedSalesKrw),
    expectedRemainingSalesKrw: toNum(row.expectedRemainingSalesKrw),
    projectedMonthSalesKrw: toNum(row.projectedMonthSalesKrw),
    platformFeeKrw: toNum(row.platformFeeKrw),
    expectedSettlementKrw: toNum(row.expectedSettlementKrw),
    projectedSettlementKrw: toNum(row.projectedSettlementKrw),
    productCostKrw: toNum(row.productCostKrw),
    vatNetKrw: toNum(row.vatNetKrw),
    salesVatKrw: toNum(row.salesVatKrw),
    purchaseCostVatKrw: toNum(row.purchaseCostVatKrw),
    otherInputVatKrw: toNum(row.otherInputVatKrw),
    parcelCount: row.parcelCount,
    paidShippingKrw: toNum(row.paidShippingKrw),
    actualShippingCostKrw: toNum(row.actualShippingCostKrw),
    boxCostKrw: toNum(row.boxCostKrw),
    grossProfitKrw: toNum(row.grossProfitKrw),
    grossProfitRate: toNum(row.grossProfitRate),
    projectedGrossProfitKrw: toNum(row.projectedGrossProfitKrw),
    salesExclShippingKrw: toNum(row.salesExclShippingKrw),
    netSalesExclShippingKrw: toNum(row.netSalesExclShippingKrw),
    profitExclShippingKrw: toNum(row.profitExclShippingKrw),
    profitRateExclShipping: toNum(row.profitRateExclShipping),
    prevMonthTotalSalesKrw: toOptNum(row.prevMonthTotalSalesKrw),
    prevMonthSamePeriodKrw: toOptNum(row.prevMonthSamePeriodKrw),
    prev2MonthTotalSalesKrw: toOptNum(row.prev2MonthTotalSalesKrw),
    prev2MonthSamePeriodKrw: toOptNum(row.prev2MonthSamePeriodKrw),
    prevMonthNonSpecialSalesKrw: toOptNum(row.prevMonthNonSpecialSalesKrw),
    projectedNonSpecialSalesKrw: toOptNum(row.projectedNonSpecialSalesKrw),
    newProductSalesKrw: toNum(row.newProductSalesKrw),
    newProductProjectedSalesKrw: toNum(row.newProductProjectedSalesKrw),
    metadata: (row.metadata ?? {}) as Record<string, unknown>,
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function listSalesReportSnapshots(
  workspaceUserId: string,
  reportMonth?: string | null,
): Promise<SalesReportSnapshotSummary[]> {
  const rows = await db
    .select()
    .from(salesReportSnapshots)
    .where(
      reportMonth
        ? and(
            eq(salesReportSnapshots.userId, workspaceUserId),
            eq(salesReportSnapshots.reportMonth, reportMonth),
          )
        : eq(salesReportSnapshots.userId, workspaceUserId),
    )
    .orderBy(
      desc(salesReportSnapshots.reportMonth),
      desc(salesReportSnapshots.isDefault),
      desc(salesReportSnapshots.asOfDate),
      desc(salesReportSnapshots.updatedAt),
    )
  return rows.map(mapSnapshotRow)
}

export async function listSalesReportMonthlyHistory(
  workspaceUserId: string,
): Promise<SalesReportMonthlyHistoryInput[]> {
  const rows = await db
    .select()
    .from(salesReportMonthlyHistory)
    .where(eq(salesReportMonthlyHistory.userId, workspaceUserId))
    .orderBy(asc(salesReportMonthlyHistory.reportMonth))

  return rows.map((r) => ({
    reportMonth: r.reportMonth,
    b2bSalesKrw: toNum(r.b2bSalesKrw),
    specialSalesKrw: toNum(r.specialSalesKrw),
    b2cSalesKrw: toNum(r.b2cSalesKrw),
    shippingSalesKrw: toNum(r.shippingSalesKrw),
    totalSalesKrw: toNum(r.totalSalesKrw),
    grossProfitKrw: toOptNum(r.grossProfitKrw),
    grossProfitRate: toOptNum(r.grossProfitRate),
    expectedSettlementKrw: toOptNum(r.expectedSettlementKrw),
    source: r.source as SalesReportMonthlyHistoryInput['source'],
    channelBreakdown: (r.channelBreakdown ?? {}) as Record<string, unknown>,
  }))
}

/**
 * Fetches latest landed import unit cost per SKU from `cost_import_batch_items` (0081).
 */
export async function getLatestImportCostMapBySku(
  workspaceUserId: string,
  skus: string[],
): Promise<Map<string, { unitCostKrw: number; batchCode: string }>> {
  const result = new Map<string, { unitCostKrw: number; batchCode: string }>()
  if (skus.length === 0) return result

  try {
    const rows = await db
      .select({
        sku: costImportBatchItems.sku,
        calculatedUnitCostKrw: costImportBatchItems.calculatedUnitCostKrw,
        batchCode: costImportBatches.batchCode,
        arrivalDate: costImportBatches.arrivalDate,
        createdAt: costImportBatchItems.createdAt,
      })
      .from(costImportBatchItems)
      .innerJoin(costImportBatches, eq(costImportBatchItems.batchId, costImportBatches.id))
      .where(
        and(
          eq(costImportBatchItems.userId, workspaceUserId),
          inArray(costImportBatchItems.sku, skus),
        ),
      )
      .orderBy(desc(costImportBatches.arrivalDate), desc(costImportBatchItems.createdAt))

    for (const r of rows) {
      if (result.has(r.sku)) continue
      const cost = toNum(r.calculatedUnitCostKrw)
      if (cost > 0) {
        result.set(r.sku, { unitCostKrw: roundNum(cost, 2), batchCode: r.batchCode })
      }
    }
  } catch {
    // Gracefully skip if cost_import_batches table isn't populated in isolated test envs
  }

  return result
}

export async function getSalesReportDetail(params: {
  workspaceUserId: string
  reportMonth?: string | null
  snapshotKey?: string | null
}): Promise<SalesReportDetailResponse | null> {
  const [allSnapshots, monthlyHistory] = await Promise.all([
    listSalesReportSnapshots(params.workspaceUserId),
    listSalesReportMonthlyHistory(params.workspaceUserId),
  ])

  if (allSnapshots.length === 0) return null

  const availableMonths = Array.from(new Set(allSnapshots.map((s) => s.reportMonth))).sort((a, b) =>
    b.localeCompare(a),
  )

  const targetMonth =
    params.reportMonth && availableMonths.includes(params.reportMonth)
      ? params.reportMonth
      : availableMonths[0]

  const availableSnapshotsForMonth = allSnapshots.filter((s) => s.reportMonth === targetMonth)

  const selectedSnapshot =
    (params.snapshotKey
      ? availableSnapshotsForMonth.find((s) => s.snapshotKey === params.snapshotKey)
      : undefined) ??
    availableSnapshotsForMonth.find((s) => s.isDefault) ??
    availableSnapshotsForMonth[0]

  if (!selectedSnapshot) return null

  const [channelDbRows, skuDbRows] = await Promise.all([
    db
      .select()
      .from(salesReportChannelRows)
      .where(eq(salesReportChannelRows.snapshotId, selectedSnapshot.id))
      .orderBy(asc(salesReportChannelRows.rowOrder)),
    db
      .select()
      .from(salesReportSkuRows)
      .where(eq(salesReportSkuRows.snapshotId, selectedSnapshot.id))
      .orderBy(desc(salesReportSkuRows.salesKrw)),
  ])

  const channels: SalesReportChannelRowInput[] = channelDbRows.map((r) => ({
    rowOrder: r.rowOrder,
    channelGroup: r.channelGroup as SalesChannelGroup,
    salesTypeLabel: r.salesTypeLabel,
    siteName: r.siteName,
    mallName: r.mallName,
    mallAccountId: r.mallAccountId,
    ownerEntity: r.ownerEntity,
    excludedFromSubtotal: r.excludedFromSubtotal,
    generalSalesKrw: toNum(r.generalSalesKrw),
    alwaysEventSalesKrw: toNum(r.alwaysEventSalesKrw),
    eventSalesKrw: toNum(r.eventSalesKrw),
    paidShippingKrw: toNum(r.paidShippingKrw),
    confirmedSalesKrw: toNum(r.confirmedSalesKrw),
    expectedRemainingSalesKrw: toNum(r.expectedRemainingSalesKrw),
    projectedMonthSalesKrw: toNum(r.projectedMonthSalesKrw),
    feeRate: toOptNum(r.feeRate),
    platformFeeKrw: toNum(r.platformFeeKrw),
    expectedSettlementKrw: toNum(r.expectedSettlementKrw),
    productCostKrw: toNum(r.productCostKrw),
    vatNetKrw: toNum(r.vatNetKrw),
    parcelCount: r.parcelCount,
    actualShippingCostKrw: toNum(r.actualShippingCostKrw),
    boxCostKrw: toNum(r.boxCostKrw),
    grossProfitKrw: toNum(r.grossProfitKrw),
    grossProfitRate: toNum(r.grossProfitRate),
    netSalesExclShippingKrw: toNum(r.netSalesExclShippingKrw),
    profitExclShippingKrw: toNum(r.profitExclShippingKrw),
    profitRateExclShipping: toNum(r.profitRateExclShipping),
    otherInputVatKrw: toNum(r.otherInputVatKrw),
    purchaseCostVatKrw: toNum(r.purchaseCostVatKrw),
    salesVatKrw: toNum(r.salesVatKrw),
    recent3mAvgKrw: toOptNum(r.recent3mAvgKrw),
    vsRecent3mRatio: toOptNum(r.vsRecent3mRatio),
    prevMonthSalesKrw: toOptNum(r.prevMonthSalesKrw),
    vsPrevMonthRatio: toOptNum(r.vsPrevMonthRatio),
    prevMonthSamePeriodKrw: toOptNum(r.prevMonthSamePeriodKrw),
    vsPrevSamePeriodRatio: toOptNum(r.vsPrevSamePeriodRatio),
    orderCount: r.orderCount,
  }))

  // Enrich SKUs with latest landed import cost from `cost_import_batch_items` (0081)
  const skuList = skuDbRows.map((r) => r.sku)
  const latestImportCostMap = await getLatestImportCostMapBySku(params.workspaceUserId, skuList)

  const gradeCounts: Record<ContributionGrade, number> = {
    S: 0,
    A: 0,
    B: 0,
    C: 0,
    D: 0,
    F: 0,
    N: 0,
  }
  let negativeMarginCount = 0
  let lowMarginCount = 0
  let highMarginCount = 0
  let withLatestImportCostCount = 0

  const skus: SalesReportSkuRowInput[] = skuDbRows.map((r) => {
    const liveImport = latestImportCostMap.get(r.sku)
    const latestImportUnitCostKrw = liveImport?.unitCostKrw ?? toOptNum(r.latestImportUnitCostKrw)
    const latestImportBatchCode = liveImport?.batchCode ?? r.latestImportBatchCode ?? null
    if (latestImportUnitCostKrw !== null) withLatestImportCostCount++

    const grade = r.contributionGrade as ContributionGrade
    if (grade in gradeCounts) gradeCounts[grade]++
    const alert = r.marginAlert as MarginAlertLevel
    if (alert === 'negative') negativeMarginCount++
    else if (alert === 'low') lowMarginCount++
    else if (alert === 'high') highMarginCount++

    return {
      sku: r.sku,
      productName: r.productName,
      optionName: r.optionName,
      quantity: r.quantity,
      orderCount: r.orderCount,
      salesKrw: toNum(r.salesKrw),
      platformFeeKrw: toNum(r.platformFeeKrw),
      unitCostKrw: toOptNum(r.unitCostKrw),
      latestImportUnitCostKrw,
      latestImportBatchCode,
      productCostKrw: toNum(r.productCostKrw),
      shippingAndBoxCostKrw: toNum(r.shippingAndBoxCostKrw),
      netProfitKrw: toNum(r.netProfitKrw),
      profitRate: toNum(r.profitRate),
      contributionShare: toNum(r.contributionShare),
      contributionGrade: grade,
      marginAlert: alert,
      isNewProduct: r.isNewProduct,
    }
  })

  const { groupSubtotals, grandTotal } = computeGroupSubtotalsAndTotal(channels)

  return {
    snapshot: selectedSnapshot,
    availableSnapshotsForMonth,
    availableMonths,
    groupSubtotals,
    grandTotal,
    channels,
    skus,
    skuSummary: {
      totalSkus: skus.length,
      activeSkus: skus.filter((s) => s.salesKrw > 0).length,
      gradeCounts,
      negativeMarginCount,
      lowMarginCount,
      highMarginCount,
      withLatestImportCostCount,
    },
    monthlyHistory,
  }
}
