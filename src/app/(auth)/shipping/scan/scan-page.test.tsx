import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

describe('ScanPage — Logistics outbound barcode scan & Korean TTS "오류입니다" hard-block', () => {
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
    cleanup()
    vi.unstubAllGlobals()
  })

  it('speaks "오류입니다" (ko-KR) after cancel(), renders full red non-discard banner, never increments completed count, and exposes no office-recall cross-menu link/tab', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/shipping/scan' && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({ shipments: [], todayCount: 5, readyPendingCount: 2 }),
          { status: 200 },
        )
      }
      if (url === '/api/bot/shipping/reprint-queue' && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({ counts: { todayMatched: 0 } }),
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

    // Must NOT expose legacy CS office-recall tab or cross-menu jump link
    expect(screen.queryByRole('tab', { name: /사무실 .*회수·폐기 스캔/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /회수송장 스캔·폐기/ })).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '물류 출고 스캔' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /미발송 입고대기 · 재출력 대기열/ })).toBeInTheDocument()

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
})
