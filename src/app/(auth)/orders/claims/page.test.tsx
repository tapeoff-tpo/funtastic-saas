import React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
  updateClaimMemo: vi.fn(),
  updateClaimStatus: vi.fn(),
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
vi.mock('@/lib/orders/claims-actions', () => ({
  updateClaimMemo: mocks.updateClaimMemo,
  updateClaimStatus: mocks.updateClaimStatus,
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

describe('/orders/claims redesigned 25-mall control tower', () => {
  it('defaults to active open claims, renders 4 urgent traffic-light banners, marketplace chips, triple status badges, and interactive detail drawer with memo/status actions', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: '00000000-0000-4000-8000-000000000010',
      mustChangePassword: false,
    })
    mocks.getWorkspaceUserId.mockResolvedValue('00000000-0000-4000-8000-000000000001')
    mocks.getUserMenuAccess.mockResolvedValue({
      superAdmin: true,
      allowedMenus: null,
    })
    mocks.updateClaimMemo.mockResolvedValue({ success: true })
    mocks.updateClaimStatus.mockResolvedValue({ success: true })
    mocks.getClaims.mockResolvedValue({
      claims: [
        {
          id: 'claim-fb2b-1',
          orderId: null,
          userId: '00000000-0000-4000-8000-000000000001',
          marketplaceId: 'funtastic-b2b',
          marketplaceName: '펀타스틱B2B',
          marketplaceClaimId: 'return:cmy99vtg9000407jt8f268szm',
          claimType: 'exchange',
          claimStatus: 'requested',
          reason: '상세 사유 : 거울에 기스가 있고 거울 뒷면에 본드 자국도 거슬려요',
          originalReason: '상세 사유 : 거울에 기스가 있고 거울 뒷면에 본드 자국도 거슬려요',
          processingMemo: 'CJ반품수거접수 완료(예약번호: 26126813789852)',
          images: [
            'https://cdn.example.com/returns/img1.webp',
            'https://cdn.example.com/returns/img2.webp',
          ],
          media: [
            { url: 'https://cdn.example.com/returns/img1.webp', kind: 'image', source: 'customer' },
            { url: 'https://cdn.example.com/returns/img2.webp', kind: 'image', source: 'customer' },
          ],
          workflow: null,
          inspection: null,
          requestedAt: new Date('2026-12-26T22:23:26.133Z'),
          createdAt: new Date('2026-12-27T02:00:00Z'),
          updatedAt: new Date('2026-12-30T02:00:00Z'),
          buyerName: '에브리홈',
          recipientName: null,
          marketplaceOrderId: 'ORD-20261222-0125',
          productName: '리덴 벽걸이 원형 거울',
          optionName: '우드',
          sku: '112233-0001',
          quantity: 1,
          warehouseLocation: '(F1-F-3-2)',
          availableStock: 35,
          sabangnetOrderId: '2153658888',
          originalTrackingNumber: '602367770001',
          originalCarrier: 'CJ대한통운',
          returnTrackingNumber: '602367779999',
          reshipTrackingNumber: null,
          sourceUrl: 'https://funtasticb2b.com/admin/returns',
          faultType: 'seller',
          reasonCategory: '불량',
          linkedRecall: null,
        },
      ],
      total: 1,
      marketplaces: [
        { value: 'ownerclan', label: '오너클랜' },
        { value: 'funtastic-b2b', label: '펀타스틱B2B' },
      ],
      marketplaceCounts: [
        { value: 'ownerclan', label: '오너클랜', openCount: 57, totalCount: 58 },
        { value: 'funtastic-b2b', label: '펀타스틱B2B', openCount: 8, totalCount: 20 },
      ],
      statusCounts: {
        total: 198,
        open: 177,
        requested: 117,
        processing: 60,
        completed: 19,
        rejected: 1,
        withdrawn: 1,
        exception: 2,
      },
      typeCounts: {
        openTotal: 177,
        returnOpen: 124,
        exchangeOpen: 28,
        cancelOpen: 25,
        completedTotal: 19,
        exceptionTotal: 2,
      },
      urgentCounts: {
        issueHold: 2,
        feeDispute: 42,
        pickupDelayed: 138,
        unrecalledCancel: 23,
        issueOrFee: 44,
      },
      unrecalledCancelItems: [],
      normalizedClaimStatus: 'open',
    })

    const element = await ClaimsPage({ searchParams: Promise.resolve({}) })
    render(element)

    // 1. Default entry queries active open claims (excludes completed by default)
    expect(mocks.getClaims).toHaveBeenCalledWith(
      '00000000-0000-4000-8000-000000000001',
      expect.objectContaining({ claimStatus: 'open' }),
    )

    // 2. Unified 4-tab workspace switcher
    const switcher = screen.getByTestId('cs-workspace-switcher')
    expect(within(switcher).getByRole('link', { name: /클레임 관리/ })).toHaveAttribute('aria-current', 'page')

    // 3. 4 traffic-light urgent alert banner cards with one-click filter hrefs
    expect(screen.getByTestId('urgent-card-issue-hold')).toHaveAttribute('href', '/orders/claims?urgent=issue_hold')
    expect(screen.getByTestId('urgent-card-fee-dispute')).toHaveAttribute('href', '/orders/claims?urgent=fee_dispute')
    expect(screen.getByTestId('urgent-card-pickup-delayed')).toHaveAttribute('href', '/orders/claims?urgent=pickup_delayed')
    expect(screen.getByTestId('urgent-card-unrecalled-cancel')).toHaveAttribute('href', '/orders/claims?urgent=unrecalled_cancel')
    expect(screen.getByTestId('urgent-card-unrecalled-cancel')).toHaveTextContent('23건')

    // 4. Primary KPI tabs: default active open tab + completed tab link
    const kpiTabs = screen.getByTestId('claims-kpi-tabs')
    expect(within(kpiTabs).getByRole('tab', { name: /진행중 전체/ })).toHaveAttribute('aria-selected', 'true')
    expect(within(kpiTabs).getByRole('tab', { name: /처리완료\(종결\)/ })).toHaveAttribute(
      'href',
      '/orders/claims?claimStatus=completed',
    )

    // 5. Marketplace mini-chip bar
    const mktChips = screen.getByTestId('claims-marketplace-chips')
    expect(within(mktChips).getByRole('link', { name: /오너클랜/ })).toHaveAttribute(
      'href',
      '/orders/claims?marketplace=ownerclan',
    )

    // 6. Table row displays orderless badge, SKU, warehouse location, and triple stage badges
    const row = screen.getByTestId('claim-row-claim-fb2b-1')
    expect(within(row).getByText('원주문 미연동')).toBeInTheDocument()
    expect(within(row).getByText('112233-0001')).toBeInTheDocument()
    expect(within(row).getByText('(F1-F-3-2)')).toBeInTheDocument()
    expect(within(row).getByTestId('triple-stage-badges')).toHaveTextContent('물류검수:대기')

    // 7. Clicking row opens right detail drawer with exchange stock/location, media, memo save & status change
    fireEvent.click(row)
    const drawer = screen.getByTestId('claim-detail-drawer')
    expect(within(drawer).getByTestId('claim-detail-stock-location')).toHaveTextContent('35개')
    expect(within(drawer).getByTestId('claim-detail-stock-location')).toHaveTextContent('(F1-F-3-2)')
    expect(within(drawer).getByText('상세 사유 : 거울에 기스가 있고 거울 뒷면에 본드 자국도 거슬려요')).toBeInTheDocument()
    expect(within(drawer).getByText('사진 2장')).toBeInTheDocument()

    // Image error falls back safely to clickable link
    const img1 = within(drawer).getByAltText('클레임 첨부 사진 1')
    fireEvent.error(img1)
    expect(within(drawer).getByRole('link', { name: '사진 1 열기 ↗' })).toHaveAttribute(
      'href',
      'https://cdn.example.com/returns/img1.webp',
    )

    // Save CS memo
    const memoInput = within(drawer).getByLabelText('처리 메모')
    fireEvent.change(memoInput, { target: { value: '교환 재발송 준비 완료' } })
    fireEvent.click(within(drawer).getByRole('button', { name: '메모 저장' }))
    await waitFor(() => {
      expect(mocks.updateClaimMemo).toHaveBeenCalledWith('claim-fb2b-1', '교환 재발송 준비 완료')
    })

    // Transition status from 접수 -> 진행중
    fireEvent.click(within(drawer).getByRole('button', { name: '진행중' }))
    await waitFor(() => {
      expect(mocks.updateClaimStatus).toHaveBeenCalledWith('claim-fb2b-1', 'processing')
    })
  })
})
