import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CsOrderDetailModal } from './cs-order-detail-modal'
import { InquiryDraft, type InquiryDetailData } from './inquiry-draft'
import {
  hasUnconfirmedPlaceholder,
  UNCONFIRMED_PLACEHOLDER_APPROVE_ERROR,
} from '@/lib/cs/inquiry-reply'

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('CsOrderDetailModal (compact popup for linked & standalone orderless CS)', () => {
  it('loads linked order summary inside compact popup modal and closes via ESC, backdrop click, or X button', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        order: {
          id: '00000000-0000-4000-8000-000000000100',
          internalNo: 'INT-900',
          marketplaceId: 'funtastic-b2b',
          marketplaceName: '펀타스틱B2B',
          marketplaceOrderId: 'ORD-20261226-0020',
          status: 'shipped',
          statusLabel: '출고완료',
          marketplaceStatus: '배송중',
          orderedAt: '2026-12-26T02:00:00.000Z',
          totalAmount: 45000,
          shippingFee: 3000,
          buyerName: '가명구매자',
          recipientName: '가명수령인',
          deliveryMessage: '문 앞에 놓아주세요',
          logisticsMessage: null,
          isHeld: false,
          holdReason: null,
          items: [
            {
              id: 'item-1',
              productName: '리덴 벽걸이 원형 거울',
              optionName: '우드',
              sku: 'SKU-MIRROR-01',
              quantity: 2,
              unitPrice: 21000,
            },
          ],
          shipments: [
            {
              id: 'ship-1',
              carrierName: 'CJ대한통운',
              trackingNumber: '691234567890',
              uploadStatus: 'uploaded',
              shippedAt: '2026-12-26T05:00:00.000Z',
            },
          ],
          claims: [
            {
              id: 'claim-1',
              claimType: 'return',
              claimTypeLabel: '반품',
              claimStatus: 'processing',
              claimStatusLabel: '진행중',
              reason: '거울 기스',
              requestedAt: '2026-12-29T01:00:00.000Z',
              inspectionSummary: '검수 완료 · 불량',
            },
          ],
          memos: [
            {
              id: 'memo-1',
              memoType: 'return_inspection',
              content: '물류 검수 완료 메모',
              createdAt: '2026-12-30T01:00:00.000Z',
            },
          ],
        },
      }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const onClose = vi.fn()
    render(
      <CsOrderDetailModal
        open={true}
        onClose={onClose}
        orderId="00000000-0000-4000-8000-000000000100"
      />,
    )

    expect(await screen.findByText('리덴 벽걸이 원형 거울')).toBeInTheDocument()
    expect(screen.getByText('SKU-MIRROR-01')).toBeInTheDocument()
    expect(screen.getByText('691234567890')).toBeInTheDocument()
    expect(screen.getByText('문 앞에 놓아주세요')).toBeInTheDocument()
    expect(screen.getByText('검수 완료 · 불량')).toBeInTheDocument()
    expect(screen.getByText('물류 검수 완료 메모')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /전체 주문 화면 열기/ })).toHaveAttribute(
      'href',
      '/orders/00000000-0000-4000-8000-000000000100',
    )

    // ESC closes immediately
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)

    // Backdrop click closes immediately
    fireEvent.click(screen.getByTestId('cs-order-detail-modal'))
    expect(onClose).toHaveBeenCalledTimes(2)

    // X button closes immediately
    fireEvent.click(screen.getByRole('button', { name: '주문 상세 팝업 닫기' }))
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('displays standalone external/past shipment summary without network error when orderId is null', () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    render(
      <CsOrderDetailModal
        open={true}
        onClose={vi.fn()}
        orderId={null}
        fallback={{
          marketplaceName: '펀타스틱B2B',
          marketplaceOrderId: 'ORD-20261222-0125',
          marketplaceReferenceId: 'return:abc123',
          productName: '리덴 벽걸이 원형 거울',
          optionName: '우드',
          buyerName: '에브리홈',
          trackingNumber: '690000111222',
          carrierName: 'CJ대한통운',
          description: '거울 기스 확인',
        }}
      />,
    )

    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getAllByText('사방넷/외부 과거 출고 주문(단독 접수)').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('ORD-20261222-0125').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('리덴 벽걸이 원형 거울')).toBeInTheDocument()
    expect(screen.getByText('CJ대한통운 690000111222')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /전체 주문 화면 열기/ })).not.toBeInTheDocument()
  })
})

describe('[확인 필요] residual placeholder approval guard (UI + helper)', () => {
  it('detects both bracket-closed and unclosed [확인 필요 markers', () => {
    expect(hasUnconfirmedPlaceholder('안녕하세요. [확인 필요: 재고] 안내드립니다.')).toBe(true)
    expect(hasUnconfirmedPlaceholder('안녕하세요. [확인 필요 미완성 메모')).toBe(true)
    expect(hasUnconfirmedPlaceholder('안녕하세요. 내일 출고 예정입니다.')).toBe(false)
  })

  it('blocks approve while [확인 필요 remains, allows save/hold, and unlocks approve once removed', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        reply: {
          state: 'drafted',
          draftText: '안녕하세요. [확인 필요 확인중',
          draftVersion: 1,
          authorType: 'manual',
          authorId: 'u1',
          needsHumanReview: true,
          reviewReason: '확인중',
          draftUpdatedAt: '2026-12-30T03:00:00.000Z',
          approvedText: null,
          approvedVersion: null,
          approvedRevision: null,
          approvedBy: null,
          approvedAt: null,
          holdReason: null,
          completionSource: null,
          completedAt: null,
          claimed: false,
          lastErrorCode: null,
          lastErrorSummary: null,
        },
        events: [],
      }),
    })
    vi.stubGlobal('fetch', fetchMock)

    const initialData: InquiryDetailData = {
      canEdit: true,
      inquiry: { id: 'inq-1', marketplaceId: 'ohouse', marketplaceInquiryId: 'Q-1' },
      reply: {
        state: 'drafted',
        draftText: '안녕하세요. [확인 필요: 출고일 확인',
        draftVersion: 0,
        authorType: 'bot',
        authorId: null,
        needsHumanReview: true,
        reviewReason: '출고일 확인',
        draftUpdatedAt: '2026-12-30T01:00:00.000Z',
        approvedText: null,
        approvedVersion: null,
        approvedRevision: null,
        approvedBy: null,
        approvedAt: null,
        holdReason: null,
        completionSource: null,
        completedAt: null,
        claimed: false,
        lastErrorCode: null,
        lastErrorSummary: null,
      },
      events: [],
      draft: null,
      answeredAt: null,
      evidence: {
        orderId: null,
        orderStatus: null,
        collectedAt: null,
        orderUpdatedAt: null,
        marketplaceOrderId: null,
        items: [],
        masterProducts: [],
        delivery: [],
        inventory: [],
      },
    }

    render(
      <InquiryDraft
        id="inq-1"
        marketplaceId="ohouse"
        initialInquiryId="inq-1"
        initialData={initialData}
        onDirtyChange={vi.fn()}
      />,
    )

    const approveBtn = screen.getByRole('button', { name: '승인(몰 등록 요청)' })
    expect(approveBtn).toBeDisabled()
    expect(screen.getByText(UNCONFIRMED_PLACEHOLDER_APPROVE_ERROR)).toBeInTheDocument()

    // Save draft and hold remain allowed even with [확인 필요
    const holdBtn = screen.getByRole('button', { name: '보류' })
    expect(holdBtn).not.toBeDisabled()

    const textarea = screen.getByLabelText('문의 답변 초안')
    fireEvent.change(textarea, { target: { value: '안녕하세요. [확인 필요 확인중' } })
    const saveBtn = screen.getByRole('button', { name: '임시 저장' })
    expect(saveBtn).not.toBeDisabled()
    fireEvent.click(saveBtn)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

    // Remove [확인 필요 -> approve button unlocks!
    fireEvent.change(textarea, { target: { value: '안녕하세요. 오늘 오후 출고 예정입니다.' } })
    expect(screen.getByRole('button', { name: '승인(몰 등록 요청)' })).not.toBeDisabled()
    expect(screen.queryByText(UNCONFIRMED_PLACEHOLDER_APPROVE_ERROR)).not.toBeInTheDocument()
  })
})
