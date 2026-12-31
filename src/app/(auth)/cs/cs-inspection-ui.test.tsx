import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getWorkspaceUserId: vi.fn(),
  getUserMenuAccess: vi.fn(),
  getClaims: vi.fn(),
  listOfficeWaybillRecalls: vi.fn(),
  routerRefresh: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: mocks.routerRefresh, push: vi.fn() }),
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
vi.mock('@/lib/shipping/office-recall-hub', () => ({
  listOfficeWaybillRecalls: mocks.listOfficeWaybillRecalls,
}))
vi.mock('@/components/cs/manual-registration', () => ({
  ManualRegistration: () => <div>manual-cs-registration</div>,
}))
vi.mock('@/components/cs/claim-workflow-editor', () => ({
  ClaimWorkflowEditor: () => <div>workflow-editor</div>,
}))

import CsPage from './page'
import { ClaimInspectionPanel } from '@/components/cs/claim-inspection-panel'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getCurrentUser.mockResolvedValue({
    id: '00000000-0000-4000-8000-000000000010',
    mustChangePassword: false,
  })
  mocks.getWorkspaceUserId.mockResolvedValue('00000000-0000-4000-8000-000000000001')
  mocks.getUserMenuAccess.mockResolvedValue({
    superAdmin: true,
    allowedMenus: null,
  })
  mocks.listOfficeWaybillRecalls.mockResolvedValue({ items: [] })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function buildSampleClaimsResult() {
  return {
    claims: [
      {
        id: 'claim-pending-1',
        orderId: null,
        userId: '00000000-0000-4000-8000-000000000001',
        marketplaceId: 'funtastic-b2b',
        marketplaceName: '펀타스틱B2B',
        marketplaceClaimId: 'return:1',
        claimType: 'return' as const,
        claimStatus: 'processing' as const,
        reason: '거울에 기스 불량 확인 요청',
        originalReason: '거울에 기스 불량 확인 요청',
        processingMemo: 'CJ 수거 예약 완료',
        images: ['https://cdn.example.com/defect-1.jpg'],
        media: [{ url: 'https://cdn.example.com/defect-1.jpg', kind: 'image' as const, source: 'customer' as const }],
        workflow: null,
        inspection: null,
        requestedAt: new Date('2026-12-29T01:00:00Z'),
        createdAt: new Date('2026-12-29T01:00:00Z'),
        updatedAt: new Date('2026-12-29T01:00:00Z'),
        buyerName: '홍길동',
        recipientName: '홍길동',
        marketplaceOrderId: 'ORD-20261222-0125',
        productName: '리덴 벽걸이 원형 거울',
        optionName: '우드',
        sku: '112233-0001',
        quantity: 2,
        warehouseLocation: '(F1-F-3-2)',
        availableStock: 42,
        sabangnetOrderId: '2153659999',
        originalTrackingNumber: '602367770001',
        originalCarrier: 'CJ대한통운',
        returnTrackingNumber: '602367779999',
        reshipTrackingNumber: null,
        sourceUrl: 'https://funtasticb2b.com/admin/returns',
        faultType: 'seller',
        reasonCategory: '불량',
        linkedRecall: null,
      },
      {
        id: 'claim-issue-2',
        orderId: 'ord-2',
        userId: '00000000-0000-4000-8000-000000000001',
        marketplaceId: 'coupang',
        marketplaceName: '쿠팡',
        marketplaceClaimId: 'CP-RET-2',
        claimType: 'exchange' as const,
        claimStatus: 'processing' as const,
        reason: '단순 변심 교환',
        originalReason: '단순 변심 교환',
        processingMemo: null,
        images: [],
        media: [],
        workflow: null,
        inspection: null,
        requestedAt: new Date('2026-12-30T01:00:00Z'),
        createdAt: new Date('2026-12-30T01:00:00Z'),
        updatedAt: new Date('2026-12-30T01:00:00Z'),
        buyerName: '김철수',
        recipientName: '김철수',
        marketplaceOrderId: 'CP-ORD-9002',
        productName: '테피 USB 캔들라이터',
        optionName: '매트블랙',
        sku: '100401-0001',
        quantity: 1,
        warehouseLocation: '(F2-C-4-2)',
        availableStock: 18,
        sabangnetOrderId: null,
        originalTrackingNumber: '602367770002',
        originalCarrier: 'CJ대한통운',
        returnTrackingNumber: '602367778888',
        reshipTrackingNumber: null,
        sourceUrl: 'https://wing.coupang.com/tenants/sfl-portal/return/list',
        faultType: null,
        reasonCategory: null,
        linkedRecall: {
          id: 'rec-issue-2',
          trackingNumber: '602367778888',
          warehouseInspectionStatus: 'issue_flagged' as const,
          warehouseInspectedAt: new Date().toISOString(),
          warehouseInspectedByLabel: '물류담당',
          warehouseIssueTags: ['used_or_missing_parts'],
          warehouseMemo: '구성품 케이블 누락',
          warehouseMediaUrls: [],
          restockEligible: false,
          siteProcessStatus: 'hold_issue' as const,
          siteProcessedAt: null,
          siteProcessNote: '문제보류',
          sabangnetClaimStatus: 'pending' as const,
          sabangnetClaimProcessedAt: null,
          restockStatus: 'blocked_defective' as const,
          exchangeReturnStatus: 'pending' as const,
        },
      },
    ],
    total: 2,
    marketplaces: [
      { value: 'funtastic-b2b', label: '펀타스틱B2B' },
      { value: 'coupang', label: '쿠팡' },
    ],
    marketplaceCounts: [],
    statusCounts: {
      total: 2,
      open: 2,
      requested: 0,
      processing: 2,
      completed: 0,
      rejected: 0,
      withdrawn: 0,
      exception: 0,
    },
    typeCounts: {
      openTotal: 2,
      returnOpen: 1,
      exchangeOpen: 1,
      cancelOpen: 0,
      completedTotal: 0,
      exceptionTotal: 0,
    },
    urgentCounts: {
      issueHold: 1,
      feeDispute: 1,
      pickupDelayed: 0,
      unrecalledCancel: 0,
      issueOrFee: 2,
    },
    unrecalledCancelItems: [],
    normalizedClaimStatus: '' as const,
  }
}

describe('/cs redesigned warehouse inspection workstation', () => {
  it('forces return/exchange claims only, renders 4-tab switcher, urgent alert banner, 5 KPI filters, warehouse location/stock, lightbox, 5-step pipeline, and 2-branch inspection with fault-dispute guard', async () => {
    mocks.getClaims.mockResolvedValue(buildSampleClaimsResult())

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/shipping/office-recalls' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { trackingNumber?: string; claimId?: string }
        return new Response(
          JSON.stringify({
            ok: true,
            ttsText: '교환 반품 확인',
            item: {
              id: 'rec-linked-1',
              trackingNumber: body.trackingNumber ?? '602367779999',
              normalizedTrackingNumber: '602367779999',
              recallStatus: 'recalled_and_discarded',
              category: 'exchange_return',
              categoryLabel: '교환·반품',
              subReason: 'return_claim',
              classificationReason: '반품 연결',
              classificationSource: 'warehouse_scan',
              isSpecial: false,
              isProblemAlert: false,
              sourceType: 'warehouse_return_scan',
              marketplaceId: 'funtastic-b2b',
              marketplaceName: '펀타스틱B2B',
              marketplaceOrderId: 'ORD-20261222-0125',
              sabangnetOrderId: '2153659999',
              orderId: null,
              items: [
                {
                  sku: '112233-0001',
                  productName: '리덴 벽걸이 원형 거울',
                  optionName: '우드',
                  quantity: 2,
                  availableStock: 42,
                  warehouseLocation: '(F1-F-3-2)',
                },
              ],
              remainingNormalItems: [],
              warehouseLocation: '(F1-F-3-2)',
              matchedInboundDate: null,
              reprintStatus: null,
              cancelApprovalReady: false,
              sabangnetCancelStatus: 'not_applicable',
              sabangnetCancelledAt: null,
              sabangnetCancelError: null,
              mallCancelStatus: 'not_applicable',
              mallCancelApprovedAt: null,
              mallCancelError: null,
              cjCancelStatus: 'not_applicable',
              cjCancelledAt: null,
              cancelFollowupError: null,
              cancelFollowupNote: null,
              exchangeReturnStatus: 'pending',
              exchangeReturnUpdatedAt: null,
              linkedClaimId: body.claimId ?? 'claim-pending-1',
              linkedInquiryId: null,
              claimType: 'return',
              customerClaimReason: '거울에 기스 불량 확인 요청',
              customerClaimsSellerFault: true,
              customerMedia: [],
              warehouseInspectionStatus: 'pending',
              warehouseInspectedAt: null,
              warehouseInspectedByLabel: null,
              warehouseIssueTags: [],
              warehouseMemo: null,
              warehouseMediaUrls: [],
              restockEligible: null,
              siteProcessStatus: 'pending',
              siteProcessedAt: null,
              siteProcessNote: null,
              sabangnetClaimStatus: 'pending',
              sabangnetClaimProcessedAt: null,
              restockStatus: 'pending',
              specialReviewStatus: 'not_applicable',
              specialReviewNote: null,
              specialReviewUpdatedAt: null,
              logisticsBlockedAt: null,
              logisticsBlockedCount: 0,
              recalledAt: new Date().toISOString(),
              recalledByLabel: '물류담당',
              registeredAt: null,
              registeredBy: null,
              webhookNotifiedAt: null,
              webhookLastEvent: null,
              updatedAt: new Date().toISOString(),
              createdAt: new Date().toISOString(),
            },
          }),
          { status: 200 },
        )
      }

      if (url === '/api/shipping/office-recalls/rec-linked-1/inspect' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as {
          inspectionResult: string
          confirmFaultDisputeOverride?: boolean
        }
        if (body.inspectionResult === 'normal_remorse' && !body.confirmFaultDisputeOverride) {
          return new Response(
            JSON.stringify({
              ok: true,
              needsFaultDisputeConfirm: true,
              warning: '고객 불량 주장 vs 실물 정상 — 반품배송비 귀책 확인 필요(문제건으로 분류 권장)',
            }),
            { status: 200 },
          )
        }
        return new Response(
          JSON.stringify({
            ok: true,
            webhookSent: true,
            item: {
              id: 'rec-linked-1',
              trackingNumber: '602367779999',
              normalizedTrackingNumber: '602367779999',
              recallStatus: 'recalled_and_discarded',
              category: 'exchange_return',
              categoryLabel: '교환·반품',
              subReason: 'return_claim',
              classificationReason: '반품 연결',
              classificationSource: 'warehouse_scan',
              isSpecial: false,
              isProblemAlert: body.inspectionResult === 'issue_flagged',
              sourceType: 'warehouse_return_scan',
              marketplaceId: 'funtastic-b2b',
              marketplaceName: '펀타스틱B2B',
              marketplaceOrderId: 'ORD-20261222-0125',
              sabangnetOrderId: '2153659999',
              orderId: null,
              items: [],
              remainingNormalItems: [],
              warehouseLocation: '(F1-F-3-2)',
              matchedInboundDate: null,
              reprintStatus: null,
              cancelApprovalReady: false,
              sabangnetCancelStatus: 'not_applicable',
              sabangnetCancelledAt: null,
              sabangnetCancelError: null,
              mallCancelStatus: 'not_applicable',
              mallCancelApprovedAt: null,
              mallCancelError: null,
              cjCancelStatus: 'not_applicable',
              cjCancelledAt: null,
              cancelFollowupError: null,
              cancelFollowupNote: null,
              exchangeReturnStatus: 'in_progress',
              exchangeReturnUpdatedAt: new Date().toISOString(),
              linkedClaimId: 'claim-pending-1',
              linkedInquiryId: null,
              claimType: 'return',
              customerClaimReason: '거울에 기스 불량 확인 요청',
              customerClaimsSellerFault: true,
              customerMedia: [],
              warehouseInspectionStatus: body.inspectionResult,
              warehouseInspectedAt: new Date().toISOString(),
              warehouseInspectedByLabel: '물류담당',
              warehouseIssueTags: body.inspectionResult === 'issue_flagged' ? ['fault_dispute'] : [],
              warehouseMemo: null,
              warehouseMediaUrls: [],
              restockEligible: body.inspectionResult === 'normal_remorse',
              siteProcessStatus: body.inspectionResult === 'issue_flagged' ? 'hold_issue' : 'pending',
              siteProcessedAt: null,
              siteProcessNote: null,
              sabangnetClaimStatus: 'pending',
              sabangnetClaimProcessedAt: null,
              restockStatus: body.inspectionResult === 'normal_remorse' ? 'pending' : 'blocked_defective',
              specialReviewStatus: 'not_applicable',
              specialReviewNote: null,
              specialReviewUpdatedAt: null,
              logisticsBlockedAt: null,
              logisticsBlockedCount: 0,
              recalledAt: new Date().toISOString(),
              recalledByLabel: '물류담당',
              registeredAt: null,
              registeredBy: null,
              webhookNotifiedAt: new Date().toISOString(),
              webhookLastEvent: 'claim.warehouse_inspected',
              updatedAt: new Date().toISOString(),
              createdAt: new Date().toISOString(),
            },
          }),
          { status: 200 },
        )
      }

      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const element = await CsPage({
      searchParams: Promise.resolve({ source: 'inquiry' }),
    })
    render(element)

    // Strictly queries return & exchange claims (never inquiries)
    expect(mocks.getClaims).toHaveBeenCalledWith(
      '00000000-0000-4000-8000-000000000001',
      expect.objectContaining({ claimTypes: ['return', 'exchange'] }),
    )

    // 1. No redundant top workspace switcher or cross-menu links
    expect(screen.queryByTestId('cs-workspace-switcher')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '반품/상품 검수' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /모바일 검수/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /회수송장 스캔·폐기/ })).not.toBeInTheDocument()
    // All links on /cs should be external (carrier tracking / seller center), zero internal SaaS menu jumps
    const internalLinks = screen
      .queryAllByRole('link')
      .filter((el) => (el.getAttribute('href') ?? '').startsWith('/'))
    expect(internalLinks).toHaveLength(0)

    // 2. Urgent problem alert banner + 5 KPI cards (default: 물류 입고·검수 대기)
    expect(screen.getByTestId('cs-problem-alert-banner')).toHaveTextContent('자동승인 보류 1건')
    expect(screen.getByTestId('cs-kpi-pending_inspection')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('cs-kpi-pending_inspection')).toHaveTextContent('1건')
    expect(screen.getByTestId('cs-kpi-issue_hold')).toHaveTextContent('1건')

    // 3. Right detail workspace shows warehouse location, live stock, and 5-step pipeline
    expect(screen.getByTestId('cs-warehouse-location-badge')).toHaveTextContent('(F1-F-3-2)')
    expect(screen.getByTestId('cs-warehouse-stock-badge')).toHaveTextContent('42개')
    const pipeline = screen.getByTestId('claim-pipeline-stepper')
    expect(pipeline).toHaveTextContent('① 클레임 접수')
    expect(pipeline).toHaveTextContent('② 물류 실물검수')
    expect(pipeline).toHaveTextContent('③ 쇼핑몰 사이트 처리')
    expect(pipeline).toHaveTextContent('④ 사방넷 동기화')
    expect(pipeline).toHaveTextContent('⑤ 양품 재고 반영')

    // 4. Inline media lightbox opens on thumbnail click
    fireEvent.click(screen.getByRole('button', { name: '첨부 사진 1 확대 보기' }))
    expect(screen.getByTestId('claim-media-lightbox')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '라이트박스 닫기' }))
    expect(screen.queryByTestId('claim-media-lightbox')).not.toBeInTheDocument()

    // 5. Barcode scan matches and adds recent scan chip
    const scanInput = screen.getByTestId('cs-barcode-scan-input')
    fireEvent.change(scanInput, { target: { value: '602367779999' } })
    fireEvent.submit(scanInput.closest('form')!)
    await waitFor(() => {
      expect(screen.getByText(/스캔 매칭 완료/)).toBeInTheDocument()
    })

    // 6. Clicking 정상입고 on seller-fault claim triggers fault-dispute warning guard!
    fireEvent.click(screen.getByRole('button', { name: /실물 이상없음 · 정상입고 완료/ }))
    await waitFor(() => {
      expect(screen.getByTestId('fault-dispute-warning')).toBeInTheDocument()
    })

    // Confirm override -> completes inspection
    fireEvent.click(screen.getByRole('button', { name: '단순변심 정상 확정' }))
    await waitFor(() => {
      expect(screen.getByText(/정상입고 완료 — 단순변심 자동처리 큐/)).toBeInTheDocument()
    })

    // 7. Switching KPI to 문제·특이건 보류 filters left queue to the issue-hold item
    fireEvent.click(screen.getByTestId('cs-kpi-issue_hold'))
    expect(screen.getByTestId('cs-queue-card-claim:claim-issue-2')).toBeInTheDocument()
    expect(screen.queryByTestId('cs-queue-card-claim:claim-pending-1')).not.toBeInTheDocument()
  })

  it('disables 최종 완료 until inspection is saved and unlocks it after saving structured inspection', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            claimId: 'claim-1',
            claimStatus: 'processing',
            inventoryReflectedNow: false,
            inventoryAlreadyReflected: false,
            orderlessNotice: null,
            inspection: {
              status: 'done',
              verdict: 'damaged',
              faultParty: 'carrier',
              memo: '모서리 파손 확인',
              photos: ['https://cdn.example.com/photo-1.jpg'],
              inventoryAction: 'no_inventory',
              inventoryReflectedAt: null,
              inventoryReflectionSummary: null,
              inspectedAt: '2026-12-30T03:00:00.000Z',
              inspectedBy: 'actor-1',
            },
          }),
        }
      }
      return {
        ok: true,
        json: async () => ({
          claimId: 'claim-1',
          orderId: null,
          claimType: 'return',
          claimStatus: 'requested',
          inspection: null,
          returnableItems: [],
          warehouseZones: ['1창고'],
        }),
      }
    })
    vi.stubGlobal('fetch', fetchMock)

    render(
      <ClaimInspectionPanel
        claimId="claim-1"
        claimType="return"
        claimStatus="requested"
        orderId={null}
        initialInspection={null}
      />,
    )

    const completeBtn = screen.getByRole('button', { name: /최종 완료/ })
    expect(completeBtn).toBeDisabled()

    const urlInput = screen.getByPlaceholderText('https://... 검수 사진 URL 입력')
    fireEvent.change(urlInput, { target: { value: 'data:image/png;base64,AAAA' } })
    fireEvent.click(screen.getByRole('button', { name: /추가/ }))
    expect(screen.getByText(/허용되지 않는 이미지 URL 스킴/)).toBeInTheDocument()

    fireEvent.change(urlInput, { target: { value: 'https://cdn.example.com/photo-1.jpg' } })
    fireEvent.click(screen.getByRole('button', { name: /추가/ }))

    fireEvent.change(screen.getByLabelText('검수 판정'), { target: { value: 'damaged' } })
    fireEvent.change(screen.getByLabelText('귀책 구분'), { target: { value: 'carrier' } })
    fireEvent.change(screen.getByLabelText('검수 메모'), { target: { value: '모서리 파손 확인' } })

    fireEvent.click(screen.getByRole('button', { name: '물류 검수 완료 저장' }))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /최종 완료/ })).not.toBeDisabled()
    })
    expect(screen.getByText(/물류 상품검수 결과가 저장되었습니다/)).toBeInTheDocument()
  })

  it('supports direct reship deduction on orderless claims and locks into read-only completed badge after save', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const payload = JSON.parse(String(init.body)) as {
          reshipDeduction?: {
            enabled: boolean
            warehouseZone: string
            trackingNumber: string | null
            items: Array<{ sku: string; quantity: number }>
          }
        }
        return {
          ok: true,
          json: async () => ({
            success: true,
            claimId: 'claim-orderless-reship',
            claimStatus: 'processing',
            inventoryReflectedNow: false,
            inventoryAlreadyReflected: false,
            reshipDeductedNow: true,
            reshipAlreadyDeducted: false,
            orderlessNotice: null,
            inspection: {
              status: 'done',
              verdict: 'defective',
              faultParty: 'seller',
              memo: '무상 재발송 완료',
              photos: [],
              inventoryAction: 'no_inventory',
              inventoryReflectedAt: null,
              inventoryReflectionSummary: null,
              reshipDeduction: {
                deductedAt: '2026-12-30T04:00:00.000Z',
                deductedBy: 'actor-1',
                warehouseId: payload.reshipDeduction?.warehouseZone ?? '1창고',
                warehouseName: payload.reshipDeduction?.warehouseZone ?? '1창고',
                items: payload.reshipDeduction?.items ?? [],
                trackingNumber: payload.reshipDeduction?.trackingNumber ?? null,
                source: 'cs_direct_reship',
              },
              inspectedAt: '2026-12-30T04:00:00.000Z',
              inspectedBy: 'actor-1',
            },
          }),
        }
      }
      return {
        ok: true,
        json: async () => ({
          claimId: 'claim-orderless-reship',
          orderId: null,
          claimType: 'exchange',
          claimStatus: 'requested',
          inspection: null,
          returnableItems: [],
          warehouseZones: ['1창고', '2창고'],
        }),
      }
    })
    vi.stubGlobal('fetch', fetchMock)

    render(
      <ClaimInspectionPanel
        claimId="claim-orderless-reship"
        claimType="exchange"
        claimStatus="requested"
        orderId={null}
        initialInspection={null}
      />,
    )

    fireEvent.click(screen.getByLabelText('직접 재발송 출고 차감 적용'))
    expect((screen.getByLabelText('재발송 출고 창고') as HTMLSelectElement).value).toBe('1창고')

    fireEvent.change(screen.getByLabelText('재발송 송장번호'), { target: { value: '6985-1561-2840' } })
    fireEvent.change(screen.getByLabelText('재발송 SKU 입력'), { target: { value: 'SKU-MIRROR-1' } })
    fireEvent.change(screen.getByLabelText('재발송 추가 수량'), { target: { value: '2' } })
    const addButtons = screen.getAllByRole('button', { name: /추가/ })
    fireEvent.click(addButtons[addButtons.length - 1])

    fireEvent.click(screen.getByRole('button', { name: '물류 검수 완료 저장' }))

    await waitFor(() => {
      expect(screen.getByText('재발송 출고 차감 완료(1회 제한·중복 방지됨)')).toBeInTheDocument()
    })
    expect(screen.getByText(/6985-1561-2840/)).toBeInTheDocument()
    expect(screen.queryByLabelText('직접 재발송 출고 차감 적용')).toBeNull()
  })
})
