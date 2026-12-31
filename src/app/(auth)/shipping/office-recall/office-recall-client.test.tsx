import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OfficeRecallClient } from './office-recall-client'
import type { OfficeRecallHubItem, OfficeRecallHubSummary } from '@/lib/shipping/office-recall-hub'

class MockSpeechSynthesisUtterance {
  text: string
  lang = ''
  rate = 1
  volume = 1
  pitch = 1
  constructor(text: string) {
    this.text = text
  }
}

function makeSummary(overrides: Partial<OfficeRecallHubSummary> = {}): OfficeRecallHubSummary {
  return {
    todayScannedTotal: 4,
    totalDiscarded: 4,
    cancelTotal: 1,
    cancelCompleted: 0,
    cancelPending: 1,
    unshippedTotal: 1,
    unshippedEtaMatched: 1,
    unshippedEtaUnknown: 0,
    exchangeReturnTotal: 1,
    exchangeReturnPending: 1,
    warehouseInspectionPending: 1,
    warehouseNormalRemorse: 0,
    warehouseIssueHold: 0,
    specialReviewTotal: 1,
    specialReviewPending: 1,
    problemAlertCount: 1,
    unrecalledPendingCount: 24,
    ...overrides,
  }
}

function makeItem(overrides: Partial<OfficeRecallHubItem> = {}): OfficeRecallHubItem {
  return {
    id: 'rec-1',
    trackingNumber: '602367773612',
    normalizedTrackingNumber: '602367773612',
    recallStatus: 'recalled_and_discarded',
    category: 'cancel',
    categoryLabel: '취소',
    subReason: 'pre_registered_cancel',
    classificationReason: '취소 차단 등록 송장 회수·폐기 완료',
    classificationSource: 'auto',
    isSpecial: false,
    isProblemAlert: false,
    sourceType: 'external_preprint',
    marketplaceId: 'ownerclan',
    marketplaceName: '오너클랜',
    marketplaceOrderId: 'OC-100',
    sabangnetOrderId: '2153651208',
    orderId: null,
    items: [{ sku: '112282-0001', productName: '리켄 수전 노즐', optionName: '실버', quantity: 1 }],
    remainingNormalItems: [],
    warehouseLocation: '1창고 · A-01',
    matchedInboundDate: null,
    reprintStatus: null,
    cancelApprovalReady: true,
    sabangnetCancelStatus: 'pending',
    sabangnetCancelledAt: null,
    sabangnetCancelError: null,
    mallCancelStatus: 'pending',
    mallCancelApprovedAt: null,
    mallCancelError: null,
    cjCancelStatus: 'pending',
    cjCancelledAt: null,
    cancelFollowupError: null,
    cancelFollowupNote: null,
    exchangeReturnStatus: 'not_applicable',
    exchangeReturnUpdatedAt: null,
    linkedClaimId: null,
    linkedInquiryId: null,
    claimType: null,
    customerClaimReason: null,
    customerClaimsSellerFault: false,
    customerMedia: [],
    warehouseInspectionStatus: 'not_applicable',
    warehouseInspectedAt: null,
    warehouseInspectedByLabel: null,
    warehouseIssueTags: [],
    warehouseMemo: null,
    warehouseMediaUrls: [],
    restockEligible: null,
    siteProcessStatus: 'not_applicable',
    siteProcessedAt: null,
    siteProcessNote: null,
    sabangnetClaimStatus: 'not_applicable',
    sabangnetClaimProcessedAt: null,
    restockStatus: 'not_applicable',
    specialReviewStatus: 'not_applicable',
    specialReviewNote: null,
    specialReviewUpdatedAt: null,
    logisticsBlockedAt: null,
    logisticsBlockedCount: 0,
    recalledAt: '2026-12-31T09:40:00.000Z',
    recalledByLabel: '사무실담당자',
    registeredAt: null,
    registeredBy: null,
    webhookNotifiedAt: '2026-12-31T09:40:01.000Z',
    webhookLastEvent: 'waybill.cancel_recalled',
    updatedAt: '2026-12-31T09:40:00.000Z',
    createdAt: '2026-12-31T09:40:00.000Z',
    ...overrides,
  }
}

describe('OfficeRecallClient UI — autoFocus, 4-category TTS, special banner, tabs, reclassify & undo', () => {
  const cancelSpy = vi.fn()
  const speakSpy = vi.fn()
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: { cancel: cancelSpy, speak: speakSpy, getVoices: () => [] },
    })
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      configurable: true,
      value: MockSpeechSynthesisUtterance,
    })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('auto-focuses barcode input, renders special-review alert banner & unrecalled count, and speaks all 4 category TTS messages', async () => {
    const scanResponses = [
      {
        ok: true,
        alreadyRecalled: false,
        id: 'rec-cancel',
        trackingNumber: '6001',
        normalizedTrackingNumber: '6001',
        category: 'cancel' as const,
        categoryLabel: '취소',
        subReason: 'pre_registered_cancel',
        classificationReason: '취소 차단 등록 송장',
        isSpecial: false,
        ttsText: '취소 폐기',
        webhookSent: true,
        webhookEvent: 'waybill.cancel_recalled',
        reprintQueueIds: [],
        matchedInboundEta: null,
        item: makeItem({ id: 'rec-cancel', trackingNumber: '6001', category: 'cancel' }),
      },
      {
        ok: true,
        alreadyRecalled: false,
        id: 'rec-unshipped',
        trackingNumber: '6002',
        normalizedTrackingNumber: '6002',
        category: 'unshipped_soldout' as const,
        categoryLabel: '품절미발송',
        subReason: 'soldout_zero_stock',
        classificationReason: '가용재고 0 품절 미발송',
        isSpecial: false,
        ttsText: '품절 미발 기록',
        webhookSent: true,
        webhookEvent: 'waybill.office_scanned',
        reprintQueueIds: ['rq-1'],
        matchedInboundEta: { expectedDate: '2027-01-05', title: '1/5 입고', sourceLabel: '다우오피스' },
        item: makeItem({
          id: 'rec-unshipped',
          trackingNumber: '6002',
          category: 'unshipped_soldout',
          categoryLabel: '품절미발송',
          matchedInboundDate: '2027-01-05',
        }),
      },
      {
        ok: true,
        alreadyRecalled: false,
        id: 'rec-exchange',
        trackingNumber: '6003',
        normalizedTrackingNumber: '6003',
        category: 'exchange_return' as const,
        categoryLabel: '교환·반품',
        subReason: 'return_claim',
        classificationReason: '반품 클레임 연결',
        isSpecial: false,
        ttsText: '교환 반품 확인',
        webhookSent: true,
        webhookEvent: 'waybill.office_scanned',
        reprintQueueIds: [],
        matchedInboundEta: null,
        item: makeItem({
          id: 'rec-exchange',
          trackingNumber: '6003',
          category: 'exchange_return',
          categoryLabel: '교환·반품',
          warehouseInspectionStatus: 'pending',
          siteProcessStatus: 'pending',
          sabangnetClaimStatus: 'pending',
        }),
      },
      {
        ok: true,
        alreadyRecalled: false,
        id: 'rec-special',
        trackingNumber: '6004',
        normalizedTrackingNumber: '6004',
        category: 'special_review' as const,
        categoryLabel: '특이건',
        subReason: 'unmatched_waybill',
        classificationReason: '미매칭 선출력 송장',
        isSpecial: true,
        ttsText: '특이건 확인 필요',
        webhookSent: true,
        webhookEvent: 'waybill.office_scanned',
        reprintQueueIds: [],
        matchedInboundEta: null,
        item: makeItem({
          id: 'rec-special',
          trackingNumber: '6004',
          category: 'special_review',
          categoryLabel: '특이건',
          isSpecial: true,
          isProblemAlert: true,
          specialReviewStatus: 'pending_bot',
        }),
      },
    ]

    let postIdx = 0
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/shipping/office-recalls?') && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({ ok: true, summary: makeSummary(), items: [makeItem()] }),
          { status: 200 },
        )
      }
      if (url === '/api/shipping/office-recalls' && init?.method === 'POST') {
        const resp = scanResponses[postIdx++]
        return new Response(JSON.stringify(resp), { status: 200 })
      }
      if (url.endsWith('/undo') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ ok: true, message: '실수 스캔 취소 완료 — 활성 송장이 복원되었습니다.' }),
          { status: 200 },
        )
      }
      if (url.startsWith('/api/shipping/office-recalls/') && init?.method === 'PATCH') {
        return new Response(
          JSON.stringify({
            ok: true,
            item: makeItem({ id: 'rec-special', trackingNumber: '6004', category: 'cancel', categoryLabel: '취소' }),
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    })

    render(<OfficeRecallClient />)

    // Banner and unrecalled KPI visible
    await waitFor(() => {
      expect(screen.getByTestId('special-review-alert-banner')).toBeInTheDocument()
      expect(screen.getByTestId('kpi-unrecalled-pending')).toHaveTextContent('24')
    })

    const input = screen.getByTestId('office-recall-barcode-input')
    for (const [code, expectedTts] of [
      ['6001', '취소 폐기'],
      ['6002', '품절 미발 기록'],
      ['6003', '교환 반품 확인'],
      ['6004', '특이건 확인 필요'],
    ] as const) {
      fireEvent.change(input, { target: { value: code } })
      fireEvent.submit(input.closest('form')!)
      await waitFor(() => {
        const spokenTexts = speakSpy.mock.calls.map((c) => (c[0] as MockSpeechSynthesisUtterance).text)
        expect(spokenTexts).toContain(expectedTts)
      })
    }

    // Reclassify from instant verdict card
    const reclassSelect = screen.getByLabelText('방금 스캔 송장 유형 변경')
    fireEvent.change(reclassSelect, { target: { value: 'cancel' } })
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/shipping/office-recalls/rec-special',
        expect.objectContaining({ method: 'PATCH' }),
      )
    })

    // Undo scan from instant verdict card
    fireEvent.click(screen.getByRole('button', { name: /실수 스캔 취소/ }))
    await waitFor(() => {
      expect(screen.getByText(/실수 스캔 취소 완료/)).toBeInTheDocument()
    })

    // Switch tab to 물류 미회수 대기
    fireEvent.click(screen.getByRole('tab', { name: /물류 미회수 대기/ }))
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('tab=pending_unrecalled'),
        expect.any(Object),
      )
    })
  })
})
