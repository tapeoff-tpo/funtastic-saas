import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ConnectionList } from './connection-list'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}))

vi.mock('./actions', () => ({
  getMarketplaceCredentials: vi.fn(),
  registerMarketplaceCredentials: vi.fn(),
  renameRpaMarketplaceConnection: vi.fn(),
  testMarketplaceCredentials: vi.fn(),
  pauseMarketplaceApiToExcel: vi.fn(),
  resumeMarketplaceApi: vi.fn(),
  hideMarketplaceConnection: vi.fn(),
  restoreMarketplaceConnectionVisibility: vi.fn(),
  deleteMarketplaceConnection: vi.fn(),
}))

describe('ConnectionList (/settings/marketplaces)', () => {
  it('renders pause, resume, hide, restore controls and excludes paused/hidden rows from error counts', () => {
    render(
      <ConnectionList
        connections={[
          {
            id: 'conn-err',
            marketplaceId: 'naver',
            marketplaceName: '네이버 스마트스토어',
            storeAlias: 'broken-api',
            displayName: '네이버 스마트스토어 (broken-api)',
            status: 'error',
            displayStatus: 'error',
            isManual: false,
            isApiPausedExcel: false,
            isHidden: false,
            hasVaultSecrets: true,
            integrationMethod: 'api',
            linkedMarketplaces: [],
          },
          {
            id: 'conn-paused',
            marketplaceId: 'coupang',
            marketplaceName: '쿠팡',
            storeAlias: 'paused-api',
            displayName: '쿠팡 (paused-api)',
            status: 'disconnected',
            displayStatus: 'paused_excel',
            isManual: false,
            isApiPausedExcel: true,
            isHidden: false,
            hasVaultSecrets: true,
            integrationMethod: 'api',
            linkedMarketplaces: [],
          },
          {
            id: 'conn-hidden',
            marketplaceId: 'elevenst',
            marketplaceName: '11번가',
            storeAlias: 'hidden-api',
            displayName: '11번가 (hidden-api)',
            status: 'disconnected',
            displayStatus: 'hidden',
            isManual: false,
            isApiPausedExcel: false,
            isHidden: true,
            hasVaultSecrets: true,
            integrationMethod: 'api',
            linkedMarketplaces: [],
          },
        ]}
      />,
    )

    // Filter counts: only conn-err counts as 오류 1; paused_excel 1; hidden 1
    expect(screen.getByRole('button', { name: '오류 1' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'API 중지 · 엑셀 전용 1' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '목록 숨김 1' })).toBeInTheDocument()

    const errRow = document.querySelector('[data-connection-id="conn-err"]') as HTMLElement
    expect(within(errRow).getByRole('button', { name: 'API 중지 (엑셀 전용)' })).toBeInTheDocument()
    expect(within(errRow).getByRole('button', { name: '목록 숨김' })).toBeInTheDocument()
    expect(within(errRow).getByRole('button', { name: '연결 해제' })).toBeInTheDocument()

    const pausedRow = document.querySelector('[data-connection-id="conn-paused"]') as HTMLElement
    expect(within(pausedRow).getByText('API 중지 · 엑셀 전용')).toBeInTheDocument()
    expect(within(pausedRow).getByRole('button', { name: 'API 재개' })).toBeInTheDocument()
    expect(within(pausedRow).getByRole('button', { name: '목록 숨김' })).toBeInTheDocument()

    const hiddenRow = document.querySelector('[data-connection-id="conn-hidden"]') as HTMLElement
    expect(within(hiddenRow).getByText('목록 숨김')).toBeInTheDocument()
    expect(within(hiddenRow).getByRole('button', { name: '다시 표시' })).toBeInTheDocument()
    expect(within(hiddenRow).getByRole('button', { name: 'API 재개' })).toBeInTheDocument()
  })
})
