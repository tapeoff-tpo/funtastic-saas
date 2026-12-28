import { render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MarketplaceDashboard } from './marketplace-dashboard'

vi.mock('@/lib/hooks/use-collect-poll', () => ({
  useCollectPoll: () => ({
    collecting: false,
    logs: null,
    startCollect: vi.fn(),
    cancelCollect: vi.fn(),
    clearResults: vi.fn(),
  }),
}))

vi.mock('@/lib/hooks/use-column-sizing', () => ({
  useColumnSizing: () => [{}, vi.fn()],
}))

vi.mock('@/app/(auth)/orders/collect/actions', () => ({
  createExcelImportTemplate: vi.fn(),
  deleteExcelImportTemplate: vi.fn(),
  updateExcelImportTemplate: vi.fn(),
}))

describe('MarketplaceDashboard (/orders/collect)', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('hides 세트 분리 · 수동 매핑 button and panel while preserving existing collect controls', () => {
    render(
      <MarketplaceDashboard
        connections={[
          {
            id: 'conn-1',
            marketplaceId: 'smartstore',
            displayName: '스마트스토어',
            status: 'connected',
            lastCheckedAt: null,
            lastErrorMessage: null,
            expiresAt: null,
            isManual: false,
            integrationMethod: 'api',
            latestJobLog: null,
          },
        ]}
        importTemplates={[]}
      />,
    )

    expect(screen.getByRole('heading', { name: '주문 수집' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '주문서확정관리 엑셀' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '엑셀양식관리' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '연동 관리' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '전체 수집 (1)' })).toBeInTheDocument()

    expect(screen.queryByRole('button', { name: /세트 분리/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /수동 매핑/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/매핑 전 세트 분리/)).not.toBeInTheDocument()
  })

  it('excludes API-paused Excel-only connections from 전체 수집 and error counts while keeping Excel and 양식 buttons', () => {
    render(
      <MarketplaceDashboard
        connections={[
          {
            id: 'conn-active-api',
            marketplaceId: 'coupang',
            displayName: '쿠팡 (정상)',
            status: 'connected',
            displayStatus: 'connected',
            apiPausedExcel: false,
            lastCheckedAt: new Date('2026-12-22T01:00:00Z'),
            lastErrorMessage: null,
            expiresAt: null,
            isManual: false,
            integrationMethod: 'api',
            latestJobLog: null,
          },
          {
            id: 'conn-paused-excel',
            marketplaceId: 'naver',
            displayName: '네이버 스마트스토어 (오류중지)',
            status: 'disconnected',
            displayStatus: 'paused_excel',
            apiPausedExcel: true,
            lastCheckedAt: new Date('2026-12-21T01:00:00Z'),
            lastErrorMessage: '구 오류 메시지 노출 금지',
            expiresAt: null,
            isManual: false,
            integrationMethod: 'excel',
            originalIntegrationMethod: 'api',
            latestJobLog: {
              status: 'failed',
              ordersCollected: 0,
              claimsCollected: 0,
              errorMessage: '구 수집 실패 로그 노출 금지',
              progressMessage: null,
              completedAt: new Date('2026-12-21T01:00:00Z'),
              createdAt: new Date('2026-12-21T01:00:00Z'),
            },
          },
        ]}
        importTemplates={[]}
      />,
    )

    // Only the active API connection is counted in 전체 수집 (1)
    expect(screen.getByRole('button', { name: '전체 수집 (1)' })).toBeInTheDocument()

    // Error filter chip count must be 0
    const errorChip = screen.getByRole('button', { name: /오류\s*0/ })
    expect(errorChip).toBeInTheDocument()

    // Paused row stays visible with neutral badge, Excel + 양식 buttons, and NO 수집 button or checkbox
    const pausedRow = document.querySelector('tr[data-connection-id="conn-paused-excel"]') as HTMLElement
    expect(pausedRow).not.toBeNull()
    expect(within(pausedRow).getByText('네이버 스마트스토어 (오류중지)')).toBeInTheDocument()
    expect(within(pausedRow).getByText('API 중지 · 엑셀 전용')).toBeInTheDocument()
    expect(within(pausedRow).getByRole('button', { name: '엑셀' })).toBeInTheDocument()
    expect(within(pausedRow).getByRole('button', { name: '양식' })).toBeInTheDocument()
    expect(within(pausedRow).queryByRole('button', { name: '수집' })).not.toBeInTheDocument()
    expect(within(pausedRow).queryByRole('checkbox')).not.toBeInTheDocument()
    expect(within(pausedRow).queryByText('구 오류 메시지 노출 금지')).not.toBeInTheDocument()
    expect(within(pausedRow).queryByText('구 수집 실패 로그 노출 금지')).not.toBeInTheDocument()
  })
})
