'use server'

/**
 * Claims server actions.
 *
 * Status updates and memo management for claims.
 * All actions require authentication and verify claim ownership.
 */

import { assertMenuEdit } from '@/lib/auth/menu-access'
import { revalidatePath, revalidateTag, updateTag } from 'next/cache'
import { db } from '@/lib/db'
import { claims, orders } from '@/lib/db/schema'
import { eq, and, sql } from 'drizzle-orm'
import { createClient } from '@/lib/auth/server'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { MAX_CLAIM_MEMO_LENGTH } from './claim-attachments'
import type { ClaimStatus } from './types'

type ActionResult = { success: boolean; error?: string }

/**
 * Update the processing status of a claim.
 * Verifies claim belongs to the authenticated user before updating.
 */
export async function updateClaimStatus(
  claimId: string,
  status: ClaimStatus,
): Promise<ActionResult> {
  await assertMenuEdit('/orders/claims')
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return { success: false, error: 'Not authenticated' }
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)

  // 사스 클레임 상태 변경은 주문 취소나 외부 몰 처리를 수행하지 않습니다.

  const [updated] = await db
    .update(claims)
    .set({
      claimStatus: status,
      updatedAt: new Date(),
    })
    .where(and(eq(claims.id, claimId), eq(claims.userId, workspaceUserId)))
    .returning({ id: claims.id, orderId: claims.orderId })

  if (!updated) {
    return { success: false, error: 'Claim not found or access denied' }
  }

  if (updated.orderId && (status === 'rejected' || status === 'withdrawn')) {
    await db
      .update(orders)
      .set({ marketplaceStatus: null, updatedAt: new Date() })
      .where(and(eq(orders.id, updated.orderId), eq(orders.userId, workspaceUserId)))
  }

  revalidatePath('/orders/claims')
  revalidatePath('/cs')
  revalidateTag('orders', 'max')
  revalidatePath('/analytics')
  updateTag('analytics')
  return { success: true }
}

/**
 * Update the operator processing memo/note for a claim without overwriting
 * the customer's original detailed reason stored in claims.reason.
 * Verifies claim belongs to the authenticated user before updating.
 */
export async function updateClaimMemo(
  claimId: string,
  memo: string,
): Promise<ActionResult> {
  await assertMenuEdit('/orders/claims')
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return { success: false, error: 'Not authenticated' }
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const trimmed = memo.trim().slice(0, MAX_CLAIM_MEMO_LENGTH)

  const [updated] = await db
    .update(claims)
    .set({
      rawData: trimmed
        ? sql`jsonb_set(COALESCE(${claims.rawData}, '{}'::jsonb), '{processingMemo}', ${JSON.stringify(trimmed)}::jsonb, true)`
        : sql`COALESCE(${claims.rawData}, '{}'::jsonb) - 'processingMemo' - 'adminMemo' - 'memo'`,
      updatedAt: new Date(),
    })
    .where(and(eq(claims.id, claimId), eq(claims.userId, workspaceUserId)))
    .returning({ id: claims.id })

  if (!updated) {
    return { success: false, error: 'Claim not found or access denied' }
  }

  revalidatePath('/orders/claims')
  revalidatePath('/cs')
  revalidateTag('orders', 'max')
  return { success: true }
}
