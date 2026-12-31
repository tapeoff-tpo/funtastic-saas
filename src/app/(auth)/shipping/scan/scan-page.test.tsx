import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ScanPage from './page'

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

describe('ScanPage — Korean TTS "오류입니다" hard-block & Office 2-stage recall UI', () => {
  const cancelSpy = vi.fn()
  const speakSpy = vi.fn()
  const getVoicesSpy = vi.fn(() => [])
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: {
        cancel: cancelSpy,
        speak: speakSpy,
        getVoices: getVoicesSpy,
      },
    })
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      configurable: true,
      value: MockSpeechSynthesisUtterance,
    })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('speaks "오류입니다" (ko-KR) after cancel(), renders full red non-discard banner, and never increments completed count on partial-cancel block', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/shipping/scan' && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({ shipments: [], todayCount: 5, readyPendingCount: 2 }),
          { status: 200 },
        )
      }
      if (url === '/api/shipping/scan/recall' && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({ pendingCount: 1, pending: [], completed: [] }),
          { status: 200 },
        )
      }
      if (url === '/api/shipping/scan' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            status: 'blocked',
            blocked: true,
            errorCode: 'PARTIAL_CANCEL_BLOCKED',
            ttsText: '오류입니다',
            bannerTitle: '출고 금지 (취소건 · 합포장 내 취소건 포함)',
            actionInstruction:
              '출고 금지 (취소건 · 합포장 내 취소건 포함) — 현장에서 폐기하지 말고 송장을 사무실로 전달해 주세요!',
            trackingNumber: '609911112222',
            normalizedTrackingNumber: '609911112222',
            carrierName: 'CJ대한통운',
            isPartialCancelCombined: true,
            recallType: 'partial_cancel_combined',
            recallTypeLabel: '부분취소 합포장',
            blockedOrders: [
              {
                orderId: 'o-1',
                shipmentId: 's-1',
                marketplaceId: 'coupang',
                marketplaceName: '쿠팡',
                marketplaceOrderId: 'CP-CANCEL-1',
                recipientName: '김고객',
                orderStatus: 'cancelled',
                isHeld: false,
                holdReason: null,
                marketplaceStatus: '취소완료',
                uploadStatus: 'pending',
                shippedAt: null,
                blockCategory: 'cancelled',
                blockReason: '취소완료',
                items: [
                  {
                    orderItemId: 'i-1',
                    marketplaceItemId: null,
                    productName: '취소된 A상품',
                    optionText: '화이트',
                    quantity: 1,
                    sku: 'SKU-A',
                  },
                ],
              },
            ],
            remainingNormalOrders: [
              {
                orderId: 'o-2',
                shipmentId: 's-2',
                marketplaceId: 'coupang',
                marketplaceName: '쿠팡',
                marketplaceOrderId: 'CP-KEEP-2',
                recipientName: '김고객',
                orderStatus: 'preparing',
                isHeld: false,
                holdReason: null,
                marketplaceStatus: null,
                uploadStatus: 'pending',
                shippedAt: null,
                blockCategory: 'normal',
                blockReason: null,
                items: [
                  {
                    orderItemId: 'i-2',
                    marketplaceItemId: null,
                    productName: '잔여 정상 B상품',
                    optionText: '블랙',
                    quantity: 2,
                    sku: 'SKU-B',
                  },
                ],
              },
            ],
            waybillRecallStatus: 'pending',
            logisticsBlockedAt: '2026-12-31T01:00:00.000Z',
          }),
          { status: 409 },
        )
      }
      return new Response('{}', { status: 404 })
    })

    render(<ScanPage />)

    const input = await screen.findByLabelText('물류 출고 운송장번호 입력')
    await waitFor(() => expect(input).not.toBeDisabled())

    fireEvent.change(input, { target: { value: '6099-1111-2222' } })
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })

    const banner = await screen.findByTestId('cancel-blocked-banner')
    expect(banner).toHaveTextContent('현장에서 폐기하지 말고 송장을 사무실로 전달해 주세요!')
    expect(screen.getByTestId('partial-cancel-badge')).toHaveTextContent(
      '[부분취소 합포장 — 합포장 내 취소건 포함]',
    )
    expect(banner).toHaveTextContent('취소된 A상품')
    expect(banner).toHaveTextContent('잔여 정상 B상품')

    // Korean TTS "오류입니다" must have cancelled previous queue and spoken with ko-KR
    expect(cancelSpy).toHaveBeenCalled()
    expect(speakSpy).toHaveBeenCalledTimes(1)
    const spokenUtterance = speakSpy.mock.calls[0][0] as MockSpeechSynthesisUtterance
    expect(spokenUtterance.text).toBe('오류입니다')
    expect(spokenUtterance.lang).toBe('ko-KR')

    // Completed scan count must remain 0
    expect(screen.getByTestId('completed-scan-count')).toHaveTextContent('0')
  })

  it('switches to Office Recall tab, displays unrecalled items, confirms recall, and rejects normal waybill', async () => {
    let pendingList = [
      {
        trackingNumber: '6011-2222-3333',
        normalizedTrackingNumber: '601122223333',
        carrierName: 'CJ대한통운',
        recallType: 'full_cancel',
        recallTypeLabel: '전체취소',
        recallStatus: 'pending',
        blockReasonCode: 'CANCELLED_ORDER_BLOCKED',
        isPartialCancelCombined: false,
        logisticsBlockedAt: null,
        logisticsBlockedCount: 0,
        recalledAt: null,
        recalledBy: null,
        recalledByLabel: null,
        blockedOrders: [
          {
            orderId: 'o-1',
            shipmentId: 's-1',
            marketplaceId: 'coupang',
            marketplaceName: '쿠팡',
            marketplaceOrderId: 'CP-RECALL-1',
            recipientName: '김고객',
            orderStatus: 'cancelled',
            isHeld: false,
            holdReason: null,
            marketplaceStatus: '취소완료',
            uploadStatus: 'pending',
            shippedAt: null,
            blockCategory: 'cancelled',
            blockReason: '취소완료',
            items: [
              {
                orderItemId: 'i-1',
                marketplaceItemId: null,
                productName: '회수대상 상품',
                optionText: null,
                quantity: 1,
                sku: 'SKU-R1',
              },
            ],
          },
        ],
        remainingNormalOrders: [],
        latestActivityAt: '2026-12-31T01:00:00.000Z',
      },
    ]

    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/shipping/scan' && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({ shipments: [], todayCount: 0, readyPendingCount: 0 }),
          { status: 200 },
        )
      }
      if (url === '/api/shipping/scan/recall' && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({ pendingCount: pendingList.length, pending: pendingList, completed: [] }),
          { status: 200 },
        )
      }
      if (url === '/api/shipping/scan/recall' && init?.method === 'POST') {
        const parsed = JSON.parse(String(init.body ?? '{}')) as { trackingNumber?: string }
        if (parsed.trackingNumber === '601122223333') {
          pendingList = []
          return new Response(
            JSON.stringify({
              outcome: 'recalled_full',
              recallStatus: 'recalled_and_discarded',
              trackingNumber: '6011-2222-3333',
              normalizedTrackingNumber: '601122223333',
              bannerTitle: '이 제품·이 송장이 정상 회수 확인되었습니다 — 이제 송장을 폐기하세요',
              message: '이 제품·이 송장이 정상 회수 확인되었습니다 — 이제 송장을 폐기하세요',
              ttsText: '회수 확인되었습니다. 이제 송장을 폐기하세요',
              blockedOrders: [],
              remainingNormalOrders: [],
            }),
            { status: 200 },
          )
        }
        return new Response(
          JSON.stringify({
            outcome: 'normal_order_rejected',
            rejected: true,
            errorCode: 'NORMAL_ORDER_DO_NOT_DISCARD',
            trackingNumber: '603344445555',
            normalizedTrackingNumber: '603344445555',
            bannerTitle: '정상 주문 송장입니다! 취소건이 아니니 폐기하지 마세요',
            message: '정상 주문 송장입니다! 취소건이 아니니 폐기하지 마세요',
            ttsText: '정상 주문 송장입니다. 폐기하지 마세요',
            blockedOrders: [],
            remainingNormalOrders: [],
            normalOrders: [],
          }),
          { status: 409 },
        )
      }
      return new Response('{}', { status: 404 })
    })

    render(<ScanPage />)

    await waitFor(() =>
      expect(screen.getByTestId('unrecalled-count-badge')).toHaveTextContent('미회수 1건'),
    )

    fireEvent.click(screen.getByRole('tab', { name: /사무실 .*회수·폐기 스캔/ }))

    expect(await screen.findByText('6011-2222-3333')).toBeInTheDocument()
    expect(screen.getByText('물류 미스캔')).toBeInTheDocument()

    const officeInput = screen.getByLabelText('사무실 회수·폐기 송장번호 입력')
    fireEvent.change(officeInput, { target: { value: '601122223333' } })
    fireEvent.keyDown(officeInput, { key: 'Enter', code: 'Enter' })

    expect(await screen.findByTestId('office-recall-result')).toHaveTextContent(
      '이 제품·이 송장이 정상 회수 확인되었습니다 — 이제 송장을 폐기하세요',
    )
    await waitFor(() =>
      expect(screen.getByTestId('unrecalled-count-badge')).toHaveTextContent('미회수 0건'),
    )

    // Now accidentally scan a normal waybill -> must reject & warn!
    fireEvent.change(officeInput, { target: { value: '603344445555' } })
    fireEvent.keyDown(officeInput, { key: 'Enter', code: 'Enter' })

    await waitFor(() =>
      expect(screen.getByTestId('office-recall-result')).toHaveTextContent(
        '정상 주문 송장입니다! 취소건이 아니니 폐기하지 마세요',
      ),
    )
  })

  it('renders Sabangnet & Mall cancel follow-up status badges and lets office staff mark completion manually', async () => {
    let completedList: Array<Record<string, unknown>> = [
      {
        trackingNumber: '602367773612',
        normalizedTrackingNumber: '602367773612',
        carrierName: 'CJ대한통운',
        recallType: 'external_preprint',
        recallTypeLabel: '선출력 취소',
        recallCategory: 'cancel',
        cancelApprovalReady: true,
        recallStatus: 'recalled_and_discarded',
        blockReasonCode: 'CANCELLED_ORDER_BLOCKED',
        isPartialCancelCombined: false,
        logisticsBlockedAt: '2026-12-31T01:00:00.000Z',
        logisticsBlockedCount: 1,
        recalledAt: '2026-12-31T01:10:00.000Z',
        recalledBy: 'u-1',
        recalledByLabel: '사무실담당자',
        sabangnetCancelStatus: 'pending',
        sabangnetCancelledAt: null,
        sabangnetCancelError: null,
        mallCancelStatus: 'failed',
        mallCancelApprovedAt: null,
        mallCancelError: '몰 세션 만료',
        cjCancelStatus: 'pending',
        cjCancelledAt: null,
        cancelFollowupError: '쇼핑몰: 몰 세션 만료',
        cancelFollowupNote: null,
        cancelFollowupUpdatedBy: null,
        cancelFollowupUpdatedAt: null,
        blockedOrders: [
          {
            orderId: 'external:602367773612',
            shipmentId: 'external:602367773612',
            marketplaceId: 'ownerclan',
            marketplaceName: '오너클랜',
            marketplaceOrderId: '2026123008453958480A',
            recipientName: '',
            orderStatus: 'cancel_requested',
            isHeld: true,
            holdReason: '선출력 취소요청',
            marketplaceStatus: '취소요청',
            uploadStatus: 'pending',
            shippedAt: null,
            blockCategory: 'cancel_requested',
            blockReason: '선출력 취소요청',
            items: [
              {
                orderItemId: 'ext-item-1',
                marketplaceItemId: null,
                productName: '컬린디 마사지 괄사 2종 SET',
                optionText: null,
                quantity: 3,
                sku: null,
              },
            ],
          },
        ],
        remainingNormalOrders: [],
        latestActivityAt: '2026-12-31T01:10:00.000Z',
      },
    ]

    const cancelResultCalls: Array<Record<string, unknown>> = []

    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/shipping/scan' && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({ shipments: [], todayCount: 0, readyPendingCount: 0 }),
          { status: 200 },
        )
      }
      if (url === '/api/bot/shipping/reprint-queue') {
        return new Response(JSON.stringify({ counts: { todayMatched: 0 } }), { status: 200 })
      }
      if (url === '/api/shipping/scan/recall' && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({ pendingCount: 0, pending: [], completed: completedList }),
          { status: 200 },
        )
      }
      if (url === '/api/bot/shipping/blocked-waybills/cancel-result' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>
        cancelResultCalls.push(body)
        if (body.sabangnetCancelStatus === 'completed') {
          completedList = completedList.map((row) => ({
            ...row,
            sabangnetCancelStatus: 'completed',
            sabangnetCancelledAt: '2026-12-31T01:20:00.000Z',
          }))
        }
        return new Response(
          JSON.stringify({
            ok: true,
            results: [
              {
                status: 'updated',
                followup: {
                  sabangnetCancelStatus: 'completed',
                  sabangnetCancelledAt: '2026-12-31T01:20:00.000Z',
                  sabangnetCancelError: null,
                  mallCancelStatus: 'failed',
                  mallCancelApprovedAt: null,
                  mallCancelError: '몰 세션 만료',
                  cjCancelStatus: 'pending',
                  cjCancelledAt: null,
                  cancelFollowupError: '쇼핑몰: 몰 세션 만료',
                  cancelFollowupNote: null,
                },
              },
            ],
          }),
          { status: 200 },
        )
      }
      return new Response('{}', { status: 404 })
    })

    render(<ScanPage />)

    fireEvent.click(screen.getByRole('tab', { name: /사무실 .*회수·폐기 스캔/ }))
    fireEvent.click(await screen.findByRole('button', { name: /최근 회수·폐기 완료/ }))

    const followupCell = await screen.findByTestId('followup-cell-602367773612')
    expect(followupCell).toHaveTextContent('사방넷 취소:')
    expect(followupCell).toHaveTextContent('대기')
    expect(followupCell).toHaveTextContent('쇼핑몰 취소승인:')
    expect(followupCell).toHaveTextContent('실패')
    expect(followupCell).toHaveTextContent('몰 세션 만료')

    fireEvent.click(screen.getByRole('button', { name: '사방넷 취소 완료' }))

    await waitFor(() => expect(cancelResultCalls).toHaveLength(1))
    expect(cancelResultCalls[0]).toEqual({
      trackingNumber: '602367773612',
      sabangnetCancelStatus: 'completed',
    })
    await waitFor(() => expect(screen.getByTestId('followup-cell-602367773612')).toHaveTextContent('완료'))
  })
})
