import { and, eq, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { marketplaceConnections, orders } from '@/lib/db/schema'
import { deleteCredential, deleteCredentialByName } from '@/lib/auth/admin'
import { removeSchedule } from '@/lib/jobs/queues'
import {
  buildHiddenMetadata,
  buildPausedExcelMetadata,
  buildRestoredVisibilityTransition,
  buildResumedApiMetadata,
  hasPreservedVaultSecrets,
  isHiddenFromCollect,
} from './connection-state'

export interface ConnectionLifecycleResult {
  ok: boolean
  status: number
  code?: 'not_found' | 'invalid_state' | 'missing_credentials' | 'has_orders' | 'ambiguous' | 'error'
  error?: string
  message?: string
  linkedOrderCount?: number
  deletedConnectionId?: string
  vaultCleanupWarnings?: string[]
}

export interface DeleteConnectionSelector {
  connectionId?: string
  marketplaceId?: string
  storeAlias?: string
}

function isForeignKeyViolation(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const candidate = current as { code?: unknown; cause?: unknown }
    if (candidate.code === '23503') return true
    current = candidate.cause
  }
  return false
}

function formatLinkedOrdersBlockMessage(linkedOrderCount?: number): string {
  const countPrefix =
    typeof linkedOrderCount === 'number' && linkedOrderCount > 0
      ? `기존 주문 ${linkedOrderCount}건이 이 연결에 참조되어 있어 삭제할 수 없습니다.`
      : '기존 주문이 이 연결에 참조되어 있어 삭제할 수 없습니다.'
  return `${countPrefix} 기존 주문과 API 인증정보를 보존하려면 'API 중지 (엑셀 전용)' 또는 '목록 숨김'을 사용해주세요.`
}

async function tryRemoveOrderCollectionSchedule(connectionId: string): Promise<void> {
  if (!process.env.REDIS_URL && !process.env.VITEST) {
    return
  }
  try {
    await Promise.race([
      removeSchedule(connectionId),
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 2500)
        timer.unref?.()
      }),
    ])
  } catch (err) {
    console.warn(`[MarketplaceLifecycle] Failed to remove BullMQ schedule for ${connectionId}:`, err)
  }
}

async function deleteVaultSecretsBestEffort(
  connection: { marketplaceId: string; vaultSecretNames: string[] },
  workspaceUserId: string,
): Promise<string[]> {
  const secretNames = Array.isArray(connection.vaultSecretNames)
    ? connection.vaultSecretNames
    : []
  const warnings: string[] = []
  for (const secretName of secretNames) {
    try {
      if (secretName.startsWith('scrape_') || secretName.startsWith('mkt_')) {
        await deleteCredentialByName(secretName)
      } else {
        await deleteCredential(connection.marketplaceId, workspaceUserId, secretName)
      }
    } catch (err) {
      warnings.push(`${secretName}: ${err instanceof Error ? err.message : '알 수 없는 오류'}`)
    }
  }
  return warnings
}

export async function pauseConnectionApiToExcel(
  workspaceUserId: string,
  connectionId: string,
): Promise<ConnectionLifecycleResult> {
  const [connection] = await db
    .select()
    .from(marketplaceConnections)
    .where(
      and(
        eq(marketplaceConnections.userId, workspaceUserId),
        eq(marketplaceConnections.id, connectionId),
      ),
    )
    .limit(1)

  if (!connection) {
    return { ok: false, status: 404, code: 'not_found', error: '연결 정보를 찾을 수 없습니다.' }
  }

  if (connection.isManual) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_state',
      error: '이미 엑셀 전용 수동 채널입니다. 목록에서 감추려면 목록 숨김을 사용해주세요.',
    }
  }

  const nextMetadata = buildPausedExcelMetadata(connection.status, connection.metadata)

  await db
    .update(marketplaceConnections)
    .set({
      status: 'disconnected',
      metadata: nextMetadata,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(marketplaceConnections.userId, workspaceUserId),
        eq(marketplaceConnections.id, connection.id),
      ),
    )

  await tryRemoveOrderCollectionSchedule(connection.id)

  return {
    ok: true,
    status: 200,
    message: `${connection.displayName} 연결을 API 중지 (엑셀 전용) 상태로 전환했습니다. 기존 API 키와 설정은 그대로 보존됩니다.`,
  }
}

export async function resumeConnectionApi(
  workspaceUserId: string,
  connectionId: string,
): Promise<ConnectionLifecycleResult> {
  const [connection] = await db
    .select()
    .from(marketplaceConnections)
    .where(
      and(
        eq(marketplaceConnections.userId, workspaceUserId),
        eq(marketplaceConnections.id, connectionId),
      ),
    )
    .limit(1)

  if (!connection) {
    return { ok: false, status: 404, code: 'not_found', error: '연결 정보를 찾을 수 없습니다.' }
  }

  if (connection.isManual) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_state',
      error: '엑셀 수동 채널은 API 재개 대상이 아닙니다.',
    }
  }

  if (!hasPreservedVaultSecrets(connection)) {
    return {
      ok: false,
      status: 400,
      code: 'missing_credentials',
      error: '보존된 API 인증정보(vaultSecretNames)가 없어 API를 재개할 수 없습니다. 수정 버튼에서 인증정보를 다시 저장해주세요.',
    }
  }

  const nextMetadata = buildResumedApiMetadata(connection.metadata)

  await db
    .update(marketplaceConnections)
    .set({
      status: 'connected',
      metadata: nextMetadata,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(marketplaceConnections.userId, workspaceUserId),
        eq(marketplaceConnections.id, connection.id),
      ),
    )

  return {
    ok: true,
    status: 200,
    message: `${connection.displayName} API 연동을 재개했습니다. 보존된 인증정보와 설정이 그대로 복구되었습니다.`,
  }
}

export async function hideConnectionFromCollect(
  workspaceUserId: string,
  connectionId: string,
): Promise<ConnectionLifecycleResult> {
  const [connection] = await db
    .select()
    .from(marketplaceConnections)
    .where(
      and(
        eq(marketplaceConnections.userId, workspaceUserId),
        eq(marketplaceConnections.id, connectionId),
      ),
    )
    .limit(1)

  if (!connection) {
    return { ok: false, status: 404, code: 'not_found', error: '연결 정보를 찾을 수 없습니다.' }
  }

  const nextMetadata = buildHiddenMetadata(connection)

  await db
    .update(marketplaceConnections)
    .set({
      status: 'disconnected',
      metadata: nextMetadata,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(marketplaceConnections.userId, workspaceUserId),
        eq(marketplaceConnections.id, connection.id),
      ),
    )

  if (!connection.isManual) {
    await tryRemoveOrderCollectionSchedule(connection.id)
  }

  return {
    ok: true,
    status: 200,
    message: `${connection.displayName} 연결을 /orders/collect 목록에서 숨겼습니다. 기존 주문과 인증정보는 그대로 보존됩니다.`,
  }
}

export async function restoreConnectionVisibility(
  workspaceUserId: string,
  connectionId: string,
): Promise<ConnectionLifecycleResult> {
  const [connection] = await db
    .select()
    .from(marketplaceConnections)
    .where(
      and(
        eq(marketplaceConnections.userId, workspaceUserId),
        eq(marketplaceConnections.id, connectionId),
      ),
    )
    .limit(1)

  if (!connection) {
    return { ok: false, status: 404, code: 'not_found', error: '연결 정보를 찾을 수 없습니다.' }
  }

  if (!isHiddenFromCollect(connection)) {
    return {
      ok: true,
      status: 200,
      message: `${connection.displayName} 연결은 이미 목록에 표시되고 있습니다.`,
    }
  }

  const transition = buildRestoredVisibilityTransition(connection)

  await db
    .update(marketplaceConnections)
    .set({
      status: transition.status,
      metadata: transition.metadata,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(marketplaceConnections.userId, workspaceUserId),
        eq(marketplaceConnections.id, connection.id),
      ),
    )

  return {
    ok: true,
    status: 200,
    message: transition.restoredToPausedExcel
      ? `${connection.displayName} 연결을 다시 표시했습니다 (API 중지 · 엑셀 전용 상태 유지).`
      : `${connection.displayName} 연결을 /orders/collect 목록에 다시 표시했습니다.`,
  }
}

export async function safeDeleteMarketplaceConnection(
  workspaceUserId: string,
  selector: DeleteConnectionSelector,
): Promise<ConnectionLifecycleResult> {
  let deletedConnection: typeof marketplaceConnections.$inferSelect | null = null

  try {
    const txResult = await db.transaction(async (tx) => {
      const conditions = [eq(marketplaceConnections.userId, workspaceUserId)]
      if (selector.connectionId) {
        conditions.push(eq(marketplaceConnections.id, selector.connectionId))
      } else if (selector.marketplaceId) {
        conditions.push(eq(marketplaceConnections.marketplaceId, selector.marketplaceId))
        if (selector.storeAlias) {
          conditions.push(eq(marketplaceConnections.storeAlias, selector.storeAlias))
        }
      } else {
        return {
          ok: false as const,
          status: 400,
          code: 'invalid_state' as const,
          error: '삭제할 연결 ID 또는 마켓 ID가 필요합니다.',
        }
      }

      const matches = await tx
        .select()
        .from(marketplaceConnections)
        .where(and(...conditions))

      if (matches.length === 0) {
        return {
          ok: false as const,
          status: 404,
          code: 'not_found' as const,
          error: '연결 정보를 찾을 수 없습니다.',
        }
      }

      if (!selector.connectionId && !selector.storeAlias && matches.length > 1) {
        return {
          ok: false as const,
          status: 400,
          code: 'ambiguous' as const,
          error: '동일 마켓에 여러 계정이 등록되어 있습니다. connectionId 또는 storeAlias를 지정해주세요.',
        }
      }

      const connection = matches[0]

      // Pre-check FK references in orders before touching Vault or deleting the row.
      const [linkedCountRow] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(orders)
        .where(eq(orders.connectionId, connection.id))

      const linkedOrderCount = Number(linkedCountRow?.count ?? 0)
      if (linkedOrderCount > 0) {
        return {
          ok: false as const,
          status: 409,
          code: 'has_orders' as const,
          linkedOrderCount,
          error: formatLinkedOrdersBlockMessage(linkedOrderCount),
        }
      }

      const deletedRows = await tx
        .delete(marketplaceConnections)
        .where(
          and(
            eq(marketplaceConnections.id, connection.id),
            eq(marketplaceConnections.userId, workspaceUserId),
          ),
        )
        .returning()

      if (deletedRows.length === 0) {
        return {
          ok: false as const,
          status: 404,
          code: 'not_found' as const,
          error: '연결 정보를 찾을 수 없습니다.',
        }
      }

      return {
        ok: true as const,
        connection: deletedRows[0],
      }
    })

    if (!txResult.ok) {
      return txResult
    }

    deletedConnection = txResult.connection
  } catch (err) {
    if (isForeignKeyViolation(err)) {
      return {
        ok: false,
        status: 409,
        code: 'has_orders',
        error: formatLinkedOrdersBlockMessage(),
      }
    }
    return {
      ok: false,
      status: 500,
      code: 'error',
      error: `연결 해제 실패: ${err instanceof Error ? err.message : '알 수 없는 오류'}`,
    }
  }

  // Delete Vault secrets ONLY AFTER the DB row deletion transaction has committed.
  const vaultCleanupWarnings = await deleteVaultSecretsBestEffort(deletedConnection, workspaceUserId)
  if (vaultCleanupWarnings.length > 0) {
    console.warn(
      `[MarketplaceLifecycle] Deleted connection ${deletedConnection.id}, but some Vault secret cleanups failed:`,
      vaultCleanupWarnings,
    )
  }

  await tryRemoveOrderCollectionSchedule(deletedConnection.id)

  return {
    ok: true,
    status: 200,
    deletedConnectionId: deletedConnection.id,
    vaultCleanupWarnings: vaultCleanupWarnings.length > 0 ? vaultCleanupWarnings : undefined,
    message: `${deletedConnection.displayName} 연결이 안전하게 해제되었습니다.`,
  }
}
