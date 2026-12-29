import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import {
  CLAIM_EXCEPTION_STATUS_STEPS,
  CLAIM_MAIN_STATUS_STEPS,
  getClaimRowTransitions,
  normalizeClaimStatusFilter,
} from '@/lib/orders/claim-status'

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getWorkspaceUserId: vi.fn(),
  getUserMenuAccess: vi.fn(),
  getClaims: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}))
vi.mock('@/lib/auth/current-user', () => ({
  getCurrentUser: mocks.getCurrentUser,
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: mocks.getWorkspaceUserId,
}))
vi.mock('@/lib/auth/menu-access', () => ({
  getUserMenuAccess: mocks.getUserMenuAccess,
}))
vi.mock('@/lib/cs/manual-registration-config', () => ({
  isManualCsRegistrationPaused: () => false,
}))
vi.mock('@/lib/orders/claims-queries', () => ({
  getClaims: mocks.getClaims,
}))
vi.mock('@/components/cs/cs-collect-panel', () => ({
  CsCollectPanel: ({ buttonLabel }: { buttonLabel: string }) => <div>{buttonLabel}</div>,
}))
vi.mock('@/components/cs/manual-registration', () => ({
  ManualRegistration: () => <div>manual-claim-panel</div>,
}))
vi.mock('@/components/cs/bot-batch-ingest-panel', () => ({
  BotBatchIngestPanel: ({ title }: { title: string }) => <div>{title}</div>,
}))
vi.mock('@/components/cs/claim-workflow-editor', () => ({
  ClaimWorkflowEditor: () => <div>workflow-editor</div>,
}))

import ClaimsPage from './page'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('claim-status ordering & backward compatibility', () => {
  it('orders main return/exchange steps as 접수 → 진행중 → 완료 and separates exception states 반려 / 철회', () => {
    expect(CLAIM_MAIN_STATUS_STEPS.map((s) => [s.value, s.label])).toEqual([
      ['requested', '접수'],
      ['processing', '진행중'],
      ['completed', '완료'],
    ])
    expect(CLAIM_EXCEPTION_STATUS_STEPS.map((s) => [s.value, s.label])).toEqual([
      ['rejected', '반려'],
      ['withdrawn', '철회'],
    ])

    expect(normalizeClaimStatusFilter('requested')).toEqual({
      filterValue: 'requested',
      statuses: ['requested'],
    })
    expect(normalizeClaimStatusFilter('in_progress')).toEqual({
      filterValue: 'processing',
      statuses: ['processing'],
    })
    expect(normalizeClaimStatusFilter('open')).toEqual({
      filterValue: 'open',
      statuses: ['requested', 'processing'],
    })
    expect(normalizeClaimStatusFilter('exception')).toEqual({
      filterValue: 'exception',
      statuses: ['rejected', 'withdrawn'],
    })

    expect(getClaimRowTransitions('requested')).toEqual({
      mainSteps: ['processing', 'completed'],
      primaryNext: 'processing',
      exceptionSteps: ['rejected', 'withdrawn'],
    })
    expect(getClaimRowTransitions('processing')).toEqual({
      mainSteps: ['requested', 'completed'],
      primaryNext: 'completed',
      exceptionSteps: ['rejected', 'withdrawn'],
    })
  })
})

describe('/orders/claims page status progression UI', () => {
  it('renders 접수 → 진행중 → 완료 flow first, separates 반려/철회 exception states, and removes internal unimplemented banner', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: '00000000-0000-4000-8000-000000000010',
      mustChangePassword: false,
    })
    mocks.getWorkspaceUserId.mockResolvedValue('00000000-0000-4000-8000-000000000001')
    mocks.getUserMenuAccess.mockResolvedValue({
      superAdmin: true,
      allowedMenus: null,
    })
    mocks.getClaims.mockResolvedValue({
      claims: [
        {
          id: 'claim-1',
          orderId: 'ord-1',
          userId: '00000000-0000-4000-8000-000000000001',
          marketplaceId: 'ohouse',
          marketplaceName: '오늘의집',
          marketplaceClaimId: 'RET-100',
          claimType: 'return',
          claimStatus: 'requested',
          reason: '단순 변심',
          workflow: null,
          requestedAt: new Date('2026-12-29T01:00:00Z'),
          createdAt: new Date('2026-12-29T01:00:00Z'),
          updatedAt: new Date('2026-12-29T01:00:00Z'),
          buyerName: '가명고객',
          recipientName: '가명수령인',
          marketplaceOrderId: 'OH-ORD-100',
          productName: '테스트 상품',
        },
      ],
      total: 1,
      marketplaces: [{ value: 'ohouse', label: '오늘의집' }],
      statusCounts: {
        total: 10,
        open: 6,
        requested: 4,
        processing: 2,
        completed: 2,
        rejected: 1,
        withdrawn: 1,
        exception: 2,
      },
      normalizedClaimStatus: 'requested',
    })

    const element = await ClaimsPage({
      searchParams: Promise.resolve({ claimType: 'return', claimStatus: 'requested' }),
    })
    const { container } = render(element)

    // No internal unimplemented disclaimer
    expect(container.textContent ?? '').not.toContain('미구현')

    // Main 3 steps appear in strict 접수 → 진행중 → 완료 order
    const mainFlow = screen.getByLabelText('클레임 기본 진행 순서')
    const mainLinks = within(mainFlow).getAllByRole('link')
    expect(mainLinks.map((a) => a.getAttribute('href'))).toEqual([
      '/orders/claims?claimType=return&claimStatus=requested',
      '/orders/claims?claimType=return&claimStatus=processing',
      '/orders/claims?claimType=return&claimStatus=completed',
    ])
    expect(mainLinks[0].textContent).toContain('접수')
    expect(mainLinks[0].textContent).toContain('4건')
    expect(mainLinks[1].textContent).toContain('진행중')
    expect(mainLinks[1].textContent).toContain('2건')
    expect(mainLinks[2].textContent).toContain('완료')
    expect(mainLinks[2].textContent).toContain('2건')

    // Exception states appear separately in their own group
    const exceptionGroup = screen.getByLabelText('예외·종결 상태')
    const exceptionLinks = within(exceptionGroup).getAllByRole('link')
    expect(exceptionLinks.map((a) => a.getAttribute('href'))).toEqual([
      '/orders/claims?claimType=return&claimStatus=rejected',
      '/orders/claims?claimType=return&claimStatus=withdrawn',
    ])
    expect(exceptionLinks[0].textContent).toContain('반려')
    expect(exceptionLinks[1].textContent).toContain('철회')

    // Row actions show 진행중, 완료, and separated 반려, 철회
    expect(screen.getByRole('button', { name: '진행중' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '완료' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '반려' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '철회' })).toBeInTheDocument()
  })
})
