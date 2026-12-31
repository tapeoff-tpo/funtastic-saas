import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InboundReprintQueueTab } from './inbound-reprint-queue-tab'
import { InboundPicklistQuickActions } from './inbound-picklist-quick-actions'

describe('InboundReprintQueueTab & InboundPicklistQuickActions — Unloading Picklist UI', () => {
  const fetchMock = vi.fn()
  const writeTextMock = vi.fn()
  const createObjectUrlMock = vi.fn(() => 'blob:mock-picklist-xlsx')
  const revokeObjectUrlMock = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', fetchMock)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock.mockResolvedValue(undefined) },
    })
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: createObjectUrlMock,
    })
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: revokeObjectUrlMock,
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders unloading picklist summary card, triggers .xlsx download, and shares to Pickle with clipboard copy', async () => {
    const mockShareText =
      '[12/31 입고 하차 즉시 분리 피킹표] 창고 적치 전 총 2종 6개 선분리 → 미발송 2송장 즉시 출고 가능\n- 박스 #285 | 트린지 좌식 테이블 / 블랙 (103661-0001) | 분리 3개 (입고 10개 중 잔여 7개 적치)'

    fetchMock.mockImplementation(async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.startsWith('/api/bot/shipping/reprint-queue')) {
        return new Response(
          JSON.stringify({
            ok: true,
            targetDate: '2026-12-31',
            selectedScheduleKey: null,
            counts: {
              todayMatched: 2,
              futureOrOverflow: 0,
              unscheduled: 0,
              cancelledExcluded: 1,
              reprinted: 0,
              cancelApprovalReady: 0,
              totalActiveAwaiting: 2,
            },
            todayMatched: [
              {
                id: 'q-1',
                status: 'awaiting_inbound_reprint',
                originType: 'soldout_unshipped',
                bucket: 'today_matched',
                fifoRank: 1,
                orderId: 'o-1',
                internalNo: '10000001',
                isExternalOnly: false,
                marketplaceId: 'domeggook',
                marketplaceName: '도매꾹',
                marketplaceOrderId: 'OR78092089',
                discardedTrackingNumber: '601100000001',
                normalizedDiscardedTrackingNumber: '601100000001',
                newTrackingNumber: null,
                orderedAt: '2026-12-30T01:00:00.000Z',
                recalledAt: '2026-12-30T02:00:00.000Z',
                recalledByLabel: '담당자',
                readyAt: null,
                reprintedAt: null,
                cancelledExcludedAt: null,
                recipientName: null,
                shippingAddress: null,
                memo: null,
                items: [
                  {
                    sku: '103661-0001',
                    productName: '트린지 좌식 테이블',
                    optionName: '블랙',
                    quantity: 3,
                    matchedTodayQty: 3,
                    shortageTodayQty: 0,
                    matchedSourceLabel: '다우오피스 입고리스트',
                    matchedScheduleTitle: '12/31 위해 입고',
                    nextExpectedDate: null,
                    nextScheduleTitle: null,
                    nextSourceLabel: null,
                    currentInventoryStock: 0,
                  },
                ],
                allocationSummary: '당일 입고 배정 가능',
                matchedSources: ['다우오피스 입고리스트'],
                matchedSchedules: ['12/31 위해 입고'],
                nextExpectedDate: '2026-12-31',
                nextScheduleTitle: '12/31 위해 입고',
                cancelExcludeReason: null,
              },
            ],
            futureOrOverflow: [],
            unscheduled: [],
            cancelledExcluded: [],
            reprinted: [],
            cancelApprovalReady: [],
            schedules: [],
            todaySupplyBySku: [
              {
                sku: '103661-0001',
                productName: '트린지 좌식 테이블',
                optionName: '블랙',
                expectedQty: 10,
                allocatedQty: 3,
                remainingQty: 7,
                boxNo: '#285',
                palletTag: 'PLT-1',
                location: '(바)(F1-K-1-3)',
                sourceLabel: '다우오피스 입고리스트',
                scheduleTitle: '12/31 위해 입고',
                expectedDate: '2026-12-31',
              },
            ],
            unloadingPicklist: [
              {
                rank: 1,
                category: '필수(품절해소)',
                sku: '103661-0001',
                productName: '트린지 좌식 테이블',
                optionName: '블랙',
                productDisplayName: '트린지 좌식 테이블 / 블랙',
                location: '(바)(F1-K-1-3)',
                boxNo: '#285',
                palletTag: 'PLT-1',
                inboundQty: 10,
                separateQty: 3,
                remainingPutawayQty: 7,
                invoiceCount: 1,
                supplyStatus: '충족',
                shortageQty: 0,
                hasCompanionNormalItems: false,
                pendingRecallOrderCount: 0,
                scheduleTitles: ['12/31 위해 입고'],
                note: '12/31 위해 입고',
              },
              {
                rank: 2,
                category: '필수(품절해소)',
                sku: '111723-0002',
                productName: '폴루아 심플 파일꽂이',
                optionName: '넓은형',
                productDisplayName: '폴루아 심플 파일꽂이 / 넓은형',
                location: '(F1-벌1)',
                boxNo: '#190-195',
                palletTag: null,
                inboundQty: 106,
                separateQty: 3,
                remainingPutawayQty: 103,
                invoiceCount: 1,
                supplyStatus: '충족',
                shortageQty: 0,
                hasCompanionNormalItems: true,
                pendingRecallOrderCount: 0,
                scheduleTitles: ['12/31 위해 입고'],
                note: '합포장 동반정상 보유',
              },
            ],
            unloadingPicklistSummary: {
              skuCount: 2,
              totalInboundQty: 116,
              totalSeparateQty: 6,
              totalRemainingPutawayQty: 110,
              shippableOrderCount: 2,
              companionNormalLineCount: 1,
              nextVesselSkuCount: 0,
              nextVesselQty: 0,
              cancelBlockedCount: 1,
              cancelBlockedMatchingTodayCount: 1,
              allSufficient: true,
            },
            unloadingPicklistShareText: mockShareText,
          }),
          { status: 200 },
        )
      }
      if (url.startsWith('/api/shipping/reprint-queue/picklist')) {
        return new Response(new Uint8Array([80, 75, 3, 4]), {
          status: 200,
          headers: {
            'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'X-Picklist-Sku-Count': '2',
            'X-Picklist-Separate-Qty': '6',
            'X-Picklist-Order-Count': '2',
          },
        })
      }
      if (url === '/api/shipping/reprint-queue/share-picklist' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            ok: true,
            targetDate: '2026-12-31',
            shareText: mockShareText,
            webhookConfigured: true,
            webhookSent: true,
          }),
          { status: 200 },
        )
      }
      return new Response('{}', { status: 404 })
    })

    render(<InboundReprintQueueTab initialDate="2026-12-31" />)

    // Verify unloading picklist summary card renders with box numbers, locations, and counts
    const summaryCard = await screen.findByTestId('unloading-picklist-summary-card')
    expect(summaryCard).toHaveTextContent('트럭 하차 즉시 분리 요약 표')
    expect(summaryCard).toHaveTextContent('#285')
    expect(summaryCard).toHaveTextContent('#190-195')
    expect(summaryCard).toHaveTextContent('(바)(F1-K-1-3)')
    expect(summaryCard).toHaveTextContent('합포장 동반정상')
    expect(summaryCard).toHaveTextContent('취소 출고금지 주의 1건 제외됨')

    // Click .xlsx picklist download button
    const xlsxBtn = screen.getByTestId('picklist-xlsx-download-btn')
    expect(xlsxBtn).toHaveTextContent('하차 즉시 분리 피킹표(.xlsx)')
    fireEvent.click(xlsxBtn)

    await waitFor(() => {
      expect(createObjectUrlMock).toHaveBeenCalledTimes(1)
    })
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/shipping/reprint-queue/picklist?date=2026-12-31'),
      expect.objectContaining({ method: 'GET' }),
    )

    // Click Pickle 1-click share button
    const shareBtn = screen.getByTestId('picklist-pickle-share-btn')
    expect(shareBtn).toHaveTextContent('피클 원클릭 공유')
    fireEvent.click(shareBtn)

    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(mockShareText)
    })
    expect(await screen.findByTestId('pickle-share-preview')).toHaveTextContent('박스 #285')
  })

  it('renders InboundPicklistQuickActions shortcut link and quick .xlsx button for /purchasing/import-documents', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array([80, 75, 3, 4]), {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'X-Picklist-Sku-Count': '3',
          'X-Picklist-Separate-Qty': '8',
        },
      }),
    )

    render(<InboundPicklistQuickActions targetDate="2026-12-31" />)

    const link = screen.getByTestId('import-documents-picklist-link')
    expect(link).toHaveAttribute('href', '/shipping/scan?tab=reprint_queue&date=2026-12-31')
    expect(link).toHaveTextContent('하차 분리 피킹표 · 재출력 대기열')

    const downloadBtn = screen.getByTestId('import-documents-picklist-xlsx-btn')
    fireEvent.click(downloadBtn)

    await waitFor(() => {
      expect(createObjectUrlMock).toHaveBeenCalledTimes(1)
    })
  })
})
