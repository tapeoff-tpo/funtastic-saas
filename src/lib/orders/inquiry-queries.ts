/**
 * Phase 8 & Phase 1 Reply Workflow — Marketplace inquiries queries.
 *
 * Responsibilities:
 *   1. upsertInquiries: bulk upsert NormalizedInquiry[] from a worker run.
 *      - Uses unique (user_id, marketplace_id, marketplace_inquiry_id) for dedup.
 *      - Best-effort resolves order_id by matching marketplace_order_id within
 *        the same user + marketplace without unlinking already-linked orders.
 *      - Recollection protection:
 *        * Never touches manual or naver-safe-import protected inquiries.
 *        * Never overwrites an existing non-null `answered_at` back to NULL.
 *        * Never overwrites original `question`, `inquiry_type`, or `requested_at`.
 *        * Preserves `_csDraft` in `raw_data` and never downgrades `inquiry_reply_jobs`
 *          completed/in-progress states. When a new external `answered_at` is discovered,
 *          reconciles non-processing/non-completed reply jobs to external completion
 *          while preserving draft/approved snapshots and recording an append-only event.
 *   2. listInquiriesByOrderIds: bulk lookup for orders UI to attach inquiry
 *      indicators to order rows (Phase 8 SC-03).
 */

import { and, eq, inArray, notInArray, sql } from 'drizzle-orm'
import { isUndefinedInquiryReplyTableError } from '@/lib/cs/inquiry-reply'
import { db } from '@/lib/db'
import { inquiries, inquiryReplyEvents, inquiryReplyJobs, orders } from '@/lib/db/schema'
import type { NormalizedInquiry } from '@/lib/marketplace/types'

async function reconcileExternalAnswerToReplyJob(
  workspaceId: string,
  inquiryId: string,
  answeredAt: Date,
): Promise<void> {
  try {
    const [existingJob] = await db
      .select({
        id: inquiryReplyJobs.id,
        state: inquiryReplyJobs.state,
        draftVersion: inquiryReplyJobs.draftVersion,
      })
      .from(inquiryReplyJobs)
      .where(
        and(
          eq(inquiryReplyJobs.inquiryId, inquiryId),
          eq(inquiryReplyJobs.workspaceId, workspaceId),
        ),
      )
      .limit(1)

    if (!existingJob) return
    if (existingJob.state === 'completed' || existingJob.state === 'processing') {
      return
    }

    const nextVersion = existingJob.draftVersion + 1
    const updatedJobs = await db
      .update(inquiryReplyJobs)
      .set({
        state: 'completed',
        completionSource: 'external',
        externalAnsweredAt: sql`COALESCE(${inquiryReplyJobs.externalAnsweredAt}, ${answeredAt.toISOString()}::timestamptz)`,
        completedAt: sql`COALESCE(${inquiryReplyJobs.completedAt}, ${answeredAt.toISOString()}::timestamptz)`,
        claimId: null,
        leaseExpiresAt: null,
        draftVersion: nextVersion,
        updatedAt: sql`NOW()`,
      })
      .where(
        and(
          eq(inquiryReplyJobs.id, existingJob.id),
          eq(inquiryReplyJobs.draftVersion, existingJob.draftVersion),
          notInArray(inquiryReplyJobs.state, ['completed', 'processing']),
        ),
      )
      .returning({ id: inquiryReplyJobs.id })

    if (updatedJobs.length > 0) {
      await db.insert(inquiryReplyEvents).values({
        jobId: existingJob.id,
        inquiryId,
        workspaceId,
        eventType: 'external_completed',
        fromState: existingJob.state,
        toState: 'completed',
        actorType: 'collector',
        actorId: null,
        draftVersion: nextVersion,
        note: '판매처 수집에서 외부 답변 시각(answered_at)이 확인되어 완료 상태로 동기화됨',
        metadata: { externalAnsweredAt: answeredAt.toISOString() },
      })
    }
  } catch (error) {
    if (isUndefinedInquiryReplyTableError(error)) return
    throw error
  }
}

export async function upsertInquiries(
  userId: string,
  marketplaceId: string,
  items: NormalizedInquiry[],
): Promise<{ inserted: number; updated: number }> {
  let inserted = 0
  let updated = 0

  for (const item of items) {
    // Best-effort order_id resolution. NULL when not found.
    let orderId: string | null = null
    if (item.marketplaceOrderId) {
      const [match] = await db
        .select({ id: orders.id })
        .from(orders)
        .where(
          and(
            eq(orders.userId, userId),
            eq(orders.marketplaceId, marketplaceId),
            eq(orders.marketplaceOrderId, item.marketplaceOrderId),
          ),
        )
        .limit(1)
      orderId = match?.id ?? null
    }

    // The unique index arbitrates concurrent collectors without relying on clock precision.
    const created = await db
      .insert(inquiries)
      .values({
        userId,
        marketplaceId,
        marketplaceInquiryId: item.marketplaceInquiryId,
        marketplaceOrderId: item.marketplaceOrderId ?? null,
        orderId,
        inquiryType: item.inquiryType,
        question: item.question,
        answeredAt: item.answeredAt ?? null,
        requestedAt: item.requestedAt,
        rawData: item.rawData,
      })
      .onConflictDoNothing({
        target: [
          inquiries.userId,
          inquiries.marketplaceId,
          inquiries.marketplaceInquiryId,
        ],
      })
      .returning({ id: inquiries.id })
    if (created.length) {
      inserted++
      continue
    }

    const refreshed = await db
      .update(inquiries)
      .set({
        orderId: orderId
          ? sql`COALESCE(${inquiries.orderId}, ${orderId}::uuid)`
          : sql`${inquiries.orderId}`,
        answeredAt: item.answeredAt
          ? sql`COALESCE(${inquiries.answeredAt}, ${item.answeredAt.toISOString()}::timestamptz)`
          : sql`${inquiries.answeredAt}`,
        rawData: sql`(${JSON.stringify(item.rawData)}::jsonb
          || CASE WHEN COALESCE(${inquiries.rawData}, '{}'::jsonb) ? '_csDraft'
                  THEN jsonb_build_object('_csDraft', ${inquiries.rawData}->'_csDraft')
                  ELSE '{}'::jsonb END
          || CASE WHEN COALESCE(${inquiries.rawData}, '{}'::jsonb) ? '_botDraft'
                  THEN jsonb_build_object('_botDraft', ${inquiries.rawData}->'_botDraft')
                  ELSE '{}'::jsonb END)`,
        updatedAt: sql`NOW()`,
      })
      .where(
        and(
          eq(inquiries.userId, userId),
          eq(inquiries.marketplaceId, marketplaceId),
          eq(inquiries.marketplaceInquiryId, item.marketplaceInquiryId),
          sql`coalesce(${inquiries.rawData}->>'source', '') NOT IN ('manual', 'bot-ingest', 'naver-safe-import')`,
          sql`coalesce(${inquiries.rawData}->>'botIngestProtected', 'false') <> 'true'`,
          sql`coalesce(${inquiries.rawData}->>'naverSafeProtected', 'false') <> 'true'`,
        ),
      )
      .returning({ id: inquiries.id })
    if (refreshed.length) {
      updated++
      if (item.answeredAt) {
        await reconcileExternalAnswerToReplyJob(userId, refreshed[0].id, item.answeredAt)
      }
    }
  }

  return { inserted, updated }
}

/**
 * Phase 8 — bulk fetch inquiries for a list of order IDs (orders UI integration).
 * Returns rows linked via inquiries.order_id — orders without resolved
 * inquiries.order_id will not appear.
 */
export async function listInquiriesByOrderIds(orderIds: string[]) {
  if (orderIds.length === 0) return []
  return db.select().from(inquiries).where(inArray(inquiries.orderId, orderIds))
}
