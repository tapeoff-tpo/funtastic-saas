import { getIntegrationMethod, type IntegrationMethod } from './integration-methods'
import type { ConnectionStatus } from './types'

export type ConnectionDisplayStatus = ConnectionStatus | 'paused_excel' | 'hidden'

export interface MarketplaceConnectionStateInput {
  marketplaceId?: string
  status: string
  isManual: boolean
  authType?: string | null
  metadata?: Record<string, unknown> | null
  vaultSecretNames?: string[] | null
}

const LIFECYCLE_METADATA_KEYS = [
  'apiPausedExcel',
  'apiPausedAt',
  'apiPausedPreviousStatus',
  'hiddenFromCollect',
  'hiddenAt',
  'hiddenPreviousStatus',
  'hiddenFromPausedExcel',
] as const

const RESTORABLE_STATUSES = new Set<ConnectionStatus>(['connected', 'error', 'expired'])

function isRestorableStatus(value: unknown): value is ConnectionStatus {
  return typeof value === 'string' && RESTORABLE_STATUSES.has(value as ConnectionStatus)
}

export function isApiPausedExcel(
  conn: Pick<MarketplaceConnectionStateInput, 'status' | 'isManual' | 'metadata'>,
): boolean {
  if (conn.isManual) return false
  if (conn.status !== 'disconnected') return false
  const meta = conn.metadata
  return meta?.apiPausedExcel === true && meta?.hiddenFromCollect !== true
}

export function isHiddenFromCollect(
  conn: Pick<MarketplaceConnectionStateInput, 'status' | 'isManual' | 'metadata'>,
): boolean {
  if (conn.status !== 'disconnected') return false
  return !isApiPausedExcel(conn)
}

export function isVisibleInOrdersCollect(
  conn: Pick<MarketplaceConnectionStateInput, 'status' | 'isManual' | 'metadata'>,
): boolean {
  return !isHiddenFromCollect(conn)
}

export function isEligibleForApiCollection(
  conn: Pick<MarketplaceConnectionStateInput, 'status' | 'isManual' | 'metadata'>,
): boolean {
  if (conn.isManual) return false
  if (conn.status === 'disconnected') return false
  if (conn.metadata?.apiPausedExcel === true) return false
  if (conn.metadata?.hiddenFromCollect === true) return false
  return true
}

export function isEligibleForAutoSchedule(
  conn: Pick<MarketplaceConnectionStateInput, 'status' | 'isManual' | 'metadata'>,
): boolean {
  if (conn.status !== 'connected') return false
  return isEligibleForApiCollection(conn)
}

export function isActiveErrorStatus(
  conn: Pick<MarketplaceConnectionStateInput, 'status' | 'isManual' | 'metadata'>,
): boolean {
  return isEligibleForApiCollection(conn) && conn.status === 'error'
}

export function hasPreservedVaultSecrets(
  conn: Pick<MarketplaceConnectionStateInput, 'vaultSecretNames'>,
): boolean {
  return Array.isArray(conn.vaultSecretNames) && conn.vaultSecretNames.length > 0
}

export function getConnectionDisplayStatus(
  conn: Pick<MarketplaceConnectionStateInput, 'status' | 'isManual' | 'metadata'>,
): ConnectionDisplayStatus {
  if (isApiPausedExcel(conn)) return 'paused_excel'
  if (isHiddenFromCollect(conn)) return 'hidden'
  if (conn.isManual) return 'connected'
  if (isRestorableStatus(conn.status)) return conn.status
  return 'disconnected'
}

export function getEffectiveCollectIntegrationMethod(
  conn: Pick<MarketplaceConnectionStateInput, 'marketplaceId' | 'status' | 'isManual' | 'authType' | 'metadata'>,
): IntegrationMethod {
  if (isApiPausedExcel(conn)) return 'excel'
  return getIntegrationMethod(conn.marketplaceId ?? '', {
    isManual: conn.isManual,
    authType: conn.authType,
  })
}

export function stripConnectionLifecycleMetadata(
  metadata: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(metadata ?? {}) }
  for (const key of LIFECYCLE_METADATA_KEYS) {
    delete next[key]
  }
  return next
}

export function buildPausedExcelMetadata(
  currentStatus: string,
  metadata: Record<string, unknown> | null | undefined,
  nowIso: string = new Date().toISOString(),
): Record<string, unknown> {
  const prev = metadata ?? {}
  const previousStatus: ConnectionStatus = isRestorableStatus(currentStatus)
    ? currentStatus
    : isRestorableStatus(prev.apiPausedPreviousStatus)
      ? prev.apiPausedPreviousStatus
      : isRestorableStatus(prev.hiddenPreviousStatus)
        ? prev.hiddenPreviousStatus
        : 'connected'

  const base = stripConnectionLifecycleMetadata(prev)
  return {
    ...base,
    apiPausedExcel: true,
    apiPausedAt: nowIso,
    apiPausedPreviousStatus: previousStatus,
    hiddenFromCollect: false,
  }
}

export function buildResumedApiMetadata(
  metadata: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  return stripConnectionLifecycleMetadata(metadata)
}

export function buildHiddenMetadata(
  conn: Pick<MarketplaceConnectionStateInput, 'status' | 'isManual' | 'metadata'>,
  nowIso: string = new Date().toISOString(),
): Record<string, unknown> {
  const prev = conn.metadata ?? {}
  const wasPausedExcel = isApiPausedExcel(conn)
  const previousStatus: ConnectionStatus = isRestorableStatus(conn.status)
    ? conn.status
    : isRestorableStatus(prev.apiPausedPreviousStatus)
      ? prev.apiPausedPreviousStatus
      : isRestorableStatus(prev.hiddenPreviousStatus)
        ? prev.hiddenPreviousStatus
        : 'connected'

  const base = stripConnectionLifecycleMetadata(prev)
  return {
    ...base,
    apiPausedExcel: false,
    hiddenFromCollect: true,
    hiddenAt: nowIso,
    hiddenFromPausedExcel: wasPausedExcel,
    hiddenPreviousStatus: previousStatus,
  }
}

export function buildRestoredVisibilityTransition(
  conn: Pick<MarketplaceConnectionStateInput, 'status' | 'isManual' | 'metadata' | 'vaultSecretNames'>,
  nowIso: string = new Date().toISOString(),
): {
  status: ConnectionStatus
  metadata: Record<string, unknown>
  restoredToPausedExcel: boolean
} {
  const prev = conn.metadata ?? {}
  const cleaned = stripConnectionLifecycleMetadata(prev)

  if (conn.isManual) {
    return {
      status: 'connected',
      metadata: cleaned,
      restoredToPausedExcel: false,
    }
  }

  if (prev.hiddenFromPausedExcel === true || !hasPreservedVaultSecrets(conn)) {
    const previousStatus: ConnectionStatus = isRestorableStatus(prev.hiddenPreviousStatus)
      ? prev.hiddenPreviousStatus
      : isRestorableStatus(prev.apiPausedPreviousStatus)
        ? prev.apiPausedPreviousStatus
        : 'connected'
    return {
      status: 'disconnected',
      metadata: {
        ...cleaned,
        apiPausedExcel: true,
        apiPausedAt: typeof prev.apiPausedAt === 'string' ? prev.apiPausedAt : nowIso,
        apiPausedPreviousStatus: previousStatus,
        hiddenFromCollect: false,
      },
      restoredToPausedExcel: true,
    }
  }

  const restoredStatus: ConnectionStatus = isRestorableStatus(prev.hiddenPreviousStatus)
    ? prev.hiddenPreviousStatus
    : 'connected'

  return {
    status: restoredStatus,
    metadata: cleaned,
    restoredToPausedExcel: false,
  }
}
