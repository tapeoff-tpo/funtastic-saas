import { describe, expect, it } from 'vitest'
import {
  buildHiddenMetadata,
  buildPausedExcelMetadata,
  buildRestoredVisibilityTransition,
  buildResumedApiMetadata,
  getConnectionDisplayStatus,
  getEffectiveCollectIntegrationMethod,
  hasPreservedVaultSecrets,
  isActiveErrorStatus,
  isApiPausedExcel,
  isEligibleForApiCollection,
  isEligibleForAutoSchedule,
  isHiddenFromCollect,
  isVisibleInOrdersCollect,
} from './connection-state'

describe('marketplace connection-state helpers (0-DDL)', () => {
  const existingSalesMeta = {
    systemMarketplaceName: '네이버-본계정',
    salesExportMarketplaceId: 'NAVER_MAIN',
    salesFeePercent: 5.5,
    linkedMarketplaces: ['스마트스토어'],
  }

  it('distinguishes active, paused_excel, hidden, legacy disconnected, and manual connections', () => {
    const activeError = {
      marketplaceId: 'naver',
      status: 'error',
      isManual: false,
      authType: 'oauth2',
      metadata: existingSalesMeta,
      vaultSecretNames: ['mkt_u_naver_client_id'],
    }
    expect(isApiPausedExcel(activeError)).toBe(false)
    expect(isHiddenFromCollect(activeError)).toBe(false)
    expect(isVisibleInOrdersCollect(activeError)).toBe(true)
    expect(isEligibleForApiCollection(activeError)).toBe(true)
    expect(isEligibleForAutoSchedule(activeError)).toBe(false)
    expect(isActiveErrorStatus(activeError)).toBe(true)
    expect(getConnectionDisplayStatus(activeError)).toBe('error')
    expect(getEffectiveCollectIntegrationMethod(activeError)).toBe('api')

    const pausedMeta = buildPausedExcelMetadata('error', existingSalesMeta, '2026-12-22T09:00:00.000Z')
    const pausedConn = {
      ...activeError,
      status: 'disconnected',
      metadata: pausedMeta,
    }
    expect(isApiPausedExcel(pausedConn)).toBe(true)
    expect(isHiddenFromCollect(pausedConn)).toBe(false)
    expect(isVisibleInOrdersCollect(pausedConn)).toBe(true)
    expect(isEligibleForApiCollection(pausedConn)).toBe(false)
    expect(isEligibleForAutoSchedule(pausedConn)).toBe(false)
    expect(isActiveErrorStatus(pausedConn)).toBe(false)
    expect(getConnectionDisplayStatus(pausedConn)).toBe('paused_excel')
    expect(getEffectiveCollectIntegrationMethod(pausedConn)).toBe('excel')
    expect(pausedConn.metadata).toMatchObject(existingSalesMeta)

    const hiddenMeta = buildHiddenMetadata(pausedConn, '2026-12-22T09:05:00.000Z')
    const hiddenConn = {
      ...pausedConn,
      status: 'disconnected',
      metadata: hiddenMeta,
    }
    expect(isApiPausedExcel(hiddenConn)).toBe(false)
    expect(isHiddenFromCollect(hiddenConn)).toBe(true)
    expect(isVisibleInOrdersCollect(hiddenConn)).toBe(false)
    expect(isEligibleForApiCollection(hiddenConn)).toBe(false)
    expect(isEligibleForAutoSchedule(hiddenConn)).toBe(false)
    expect(isActiveErrorStatus(hiddenConn)).toBe(false)
    expect(getConnectionDisplayStatus(hiddenConn)).toBe('hidden')
    expect(hiddenConn.metadata).toMatchObject(existingSalesMeta)

    const legacyDisconnected = {
      marketplaceId: 'coupang',
      status: 'disconnected',
      isManual: false,
      authType: 'hmac',
      metadata: null,
      vaultSecretNames: [],
    }
    expect(isApiPausedExcel(legacyDisconnected)).toBe(false)
    expect(isHiddenFromCollect(legacyDisconnected)).toBe(true)
    expect(isVisibleInOrdersCollect(legacyDisconnected)).toBe(false)
    expect(getConnectionDisplayStatus(legacyDisconnected)).toBe('hidden')

    const manualExcel = {
      marketplaceId: 'manual-abc123',
      status: 'connected',
      isManual: true,
      authType: 'api_key',
      metadata: { integrationMethod: 'excel' },
      vaultSecretNames: [],
    }
    expect(isApiPausedExcel(manualExcel)).toBe(false)
    expect(isHiddenFromCollect(manualExcel)).toBe(false)
    expect(isVisibleInOrdersCollect(manualExcel)).toBe(true)
    expect(isEligibleForApiCollection(manualExcel)).toBe(false)
    expect(isEligibleForAutoSchedule(manualExcel)).toBe(false)
    expect(isActiveErrorStatus(manualExcel)).toBe(false)
    expect(getEffectiveCollectIntegrationMethod(manualExcel)).toBe('excel')
  })

  it('preserves unrelated metadata through pause -> hide -> restore -> resume transitions', () => {
    const pausedMeta = buildPausedExcelMetadata('error', existingSalesMeta, '2026-12-22T09:00:00.000Z')
    const pausedConn = {
      status: 'disconnected',
      isManual: false,
      metadata: pausedMeta,
      vaultSecretNames: ['mkt_u_naver_client_id'],
    }
    const hiddenMeta = buildHiddenMetadata(pausedConn, '2026-12-22T09:10:00.000Z')
    const hiddenConn = {
      ...pausedConn,
      metadata: hiddenMeta,
    }

    // Restoring a connection hidden from paused_excel returns to paused_excel safely
    const restored = buildRestoredVisibilityTransition(hiddenConn, '2026-12-22T09:15:00.000Z')
    expect(restored.status).toBe('disconnected')
    expect(restored.restoredToPausedExcel).toBe(true)
    expect(restored.metadata).toMatchObject({
      ...existingSalesMeta,
      apiPausedExcel: true,
      hiddenFromCollect: false,
    })

    // Resuming API clears lifecycle flags while preserving all sales/business metadata
    const resumedMeta = buildResumedApiMetadata(restored.metadata)
    expect(resumedMeta).toEqual(existingSalesMeta)
  })

  it('restores hidden active API connection safely to paused_excel if vaultSecretNames are missing', () => {
    const hiddenNoSecrets = {
      status: 'disconnected',
      isManual: false,
      metadata: {
        ...existingSalesMeta,
        hiddenFromCollect: true,
        hiddenPreviousStatus: 'connected',
      },
      vaultSecretNames: [],
    }
    expect(hasPreservedVaultSecrets(hiddenNoSecrets)).toBe(false)
    const restored = buildRestoredVisibilityTransition(hiddenNoSecrets, '2026-12-22T09:20:00.000Z')
    expect(restored.status).toBe('disconnected')
    expect(restored.restoredToPausedExcel).toBe(true)
    expect(restored.metadata).toMatchObject({
      ...existingSalesMeta,
      apiPausedExcel: true,
      hiddenFromCollect: false,
    })
  })
})
