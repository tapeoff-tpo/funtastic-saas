import { render, screen } from '@testing-library/react'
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
})
