import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { DbStorageWarningBanner } from './db-storage-warning-banner'
import type { DatabaseStorageHealth } from '@/lib/db/storage-health'

afterEach(() => {
  cleanup()
})

const baseHealth: DatabaseStorageHealth = {
  usedBytes: 312 * 1024 * 1024,
  usedMb: 312,
  tablespaceUsedBytes: 336 * 1024 * 1024,
  tablespaceUsedMb: 336,
  limitMb: 1024,
  usagePercent: 30.47,
  tablespaceUsagePercent: 32.81,
  status: 'ok',
  warningThresholdMb: 700,
  criticalThresholdMb: 820,
  readOnly: false,
}

describe('DbStorageWarningBanner', () => {
  it('renders nothing when status is ok or health is null', () => {
    const { container: okContainer } = render(<DbStorageWarningBanner health={baseHealth} />)
    expect(okContainer.firstChild).toBeNull()

    const { container: nullContainer } = render(<DbStorageWarningBanner health={null} />)
    expect(nullContainer.firstChild).toBeNull()
  })

  it('renders warning banner when storage reaches 700 MB threshold', () => {
    render(
      <DbStorageWarningBanner
        health={{
          ...baseHealth,
          usedMb: 690,
          tablespaceUsedMb: 720,
          usagePercent: 67.38,
          tablespaceUsagePercent: 70.31,
          status: 'warning',
        }}
      />,
    )
    const banner = screen.getByTestId('db-storage-warning-banner')
    expect(banner).toHaveAttribute('data-storage-status', 'warning')
    expect(banner).toHaveTextContent('Aiven DB 용량 사전 경고')
    expect(banner).toHaveTextContent('720.0 MB / 1024 MB')
  })

  it('renders critical alert banner when storage reaches 820 MB or read-only', () => {
    render(
      <DbStorageWarningBanner
        health={{
          ...baseHealth,
          usedMb: 830,
          tablespaceUsedMb: 850,
          usagePercent: 81.05,
          tablespaceUsagePercent: 83.01,
          status: 'critical',
          readOnly: true,
        }}
      />,
    )
    const banner = screen.getByRole('alert')
    expect(banner).toHaveAttribute('data-storage-status', 'critical')
    expect(banner).toHaveTextContent('Aiven DB 용량 긴급 (읽기전용 상태)')
    expect(banner).toHaveTextContent('850.0 MB / 1024 MB')
  })
})
