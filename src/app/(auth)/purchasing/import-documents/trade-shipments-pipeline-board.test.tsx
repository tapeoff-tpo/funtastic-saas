import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TradeShipmentsPipelineBoard } from './trade-shipments-pipeline-board'
import type { TradeShipmentView, TradeShipmentsSummary } from '@/lib/trade/trade-shipments'

const sampleShipments: TradeShipmentView[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    chinaOutboundShipmentId: '3250743f-c2b3-4094-8285-7ad83d1129c3',
    chinaOutboundStatus: 'dispatched',
    shipmentCode: 'CN-20261231-001',
    title: '2026-12-31 위해 무파레트 수입항차',
    blNumber: 'WH-261231-001',
    normalizedBlNumber: 'WH261231001',
    departureDate: '2026-12-28',
    expectedArrivalDate: '2026-12-31',
    cartonCount: 420,
    cbm: 24.5,
    grossWeightKg: 3850.5,
    loadingType: 'bulk_manual',
    forwarderName: '위해포워더',
    originPort: 'WEIHAI',
    destinationPort: '인천',
    customsStatus: 'cleared',
    customsClearedAt: '2026-12-31T00:15:00.000Z',
    cargoMtNo: '26WH0012345678',
    customsProgressSummary: '수입신고수리 · 인천 항동7가 보세창고',
    customsSyncedAt: '2026-12-31T00:16:00.000Z',
    dispatchStatus: 'assigned',
    freight24OrderIds: [
      {
        orderId: 'F24-5T-1001',
        strategy: '5t_single',
        tonnage: '5톤 축',
        vehicleType: '윙바디',
        status: 'adopted',
        fareKrw: 420000,
      },
      {
        orderId: 'F24-25T-2001',
        strategy: '2_5t_pair',
        tonnage: '2.5톤(1호)',
        vehicleType: '카고',
        status: 'cancelled_competing',
        fareKrw: 240000,
        cancelReason: '5톤 선배차 채택으로 경합 취소',
      },
    ],
    confirmedVehicleType: '윙바디',
    confirmedTonnage: '5톤 축',
    initialFareKrw: 380000,
    agreedFareKrw: 420000,
    fareDeltaKrw: 40000,
    driverName: '김운송',
    vehicleNumber: '경기88바1234',
    driverPhoneMasked: '010-****-5678',
    pickleCallStatus: 'completed',
    bulkManualConfirmed: true,
    pickupLocation: '인천 항동7가',
    pickupEta: '2026-12-31T05:00:00.000Z',
    arrivalLocation: '광주 직동창고',
    arrivalEta: '2026-12-31T08:30:00.000Z',
    callSummary: '기사님(010-****-5678) 무파레트 까대기 수락 완료',
    pickleCalledAt: '2026-12-31T01:00:00.000Z',
    memo: null,
    source: 'bot',
    updatedBy: 'orca-trade-bot',
    createdAt: '2026-12-30T00:00:00.000Z',
    updatedAt: '2026-12-31T01:00:00.000Z',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    chinaOutboundShipmentId: null,
    chinaOutboundStatus: null,
    shipmentCode: null,
    title: '2027-01-04 파레트 항차',
    blNumber: 'WH-270104-002',
    normalizedBlNumber: 'WH270104002',
    departureDate: '2027-01-02',
    expectedArrivalDate: '2027-01-04',
    cartonCount: 150,
    cbm: 12.0,
    grossWeightKg: 1800,
    loadingType: 'pallet',
    forwarderName: null,
    originPort: null,
    destinationPort: '인천',
    customsStatus: 'pending',
    customsClearedAt: null,
    cargoMtNo: null,
    customsProgressSummary: null,
    customsSyncedAt: null,
    dispatchStatus: 'none',
    freight24OrderIds: [],
    confirmedVehicleType: null,
    confirmedTonnage: null,
    initialFareKrw: null,
    agreedFareKrw: null,
    fareDeltaKrw: null,
    driverName: null,
    vehicleNumber: null,
    driverPhoneMasked: null,
    pickleCallStatus: 'none',
    bulkManualConfirmed: null,
    pickupLocation: '인천 항동7가',
    pickupEta: null,
    arrivalLocation: '광주 직동창고',
    arrivalEta: null,
    callSummary: null,
    pickleCalledAt: null,
    memo: null,
    source: 'manual',
    updatedBy: null,
    createdAt: '2026-12-31T00:00:00.000Z',
    updatedAt: '2026-12-31T00:00:00.000Z',
  },
]

const sampleSummary: TradeShipmentsSummary = {
  total: 2,
  customsInProgressOrCleared: 1,
  customsCleared: 1,
  customsHold: 0,
  dispatchActiveOrConfirmed: 1,
  dispatchConfirmed: 1,
  pickleConfirmed: 1,
  bulkManualCount: 1,
  upcomingEtaCount: 2,
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('TradeShipmentsPipelineBoard', () => {
  it('renders 4-stage pipeline cards, competitive dispatch badges, fare comparison, masked phone, and filters interactively', () => {
    render(
      <TradeShipmentsPipelineBoard
        initialShipments={sampleShipments}
        initialSummary={sampleSummary}
        initialUnipassConfigured={false}
      />,
    )

    // Top summary filter cards
    expect(screen.getByText('통관진행 / 수리완료')).toBeTruthy()
    expect(screen.getByText('화물24 배차중 / 배차확정')).toBeTruthy()
    expect(screen.getByText('기사통화 · 까대기 확인완료')).toBeTruthy()
    expect(screen.getByText('입고예정 ETA')).toBeTruthy()

    // Stage 1: cargo specs & bulk_manual badge
    expect(screen.getByText('B/L WH-261231-001')).toBeTruthy()
    expect(screen.getByText('무파레트 까대기')).toBeTruthy()
    expect(screen.getByText('24.5 CBM')).toBeTruthy()
    expect(screen.getByText('420 CTN')).toBeTruthy()

    // Stage 2: UNI-PASS customs
    expect(screen.getByText('수입신고 수리')).toBeTruthy()
    expect(screen.getByText('26WH0012345678')).toBeTruthy()

    // Stage 3: Freight24 competitive dispatch & fare comparison
    expect(screen.getByText('F24-5T-1001')).toBeTruthy()
    expect(screen.getByText('선배차 채택')).toBeTruthy()
    expect(screen.getByText('F24-25T-2001')).toBeTruthy()
    expect(screen.getByText('경합 취소')).toBeTruthy()
    expect(screen.getByText(/시작 380,000원/)).toBeTruthy()
    expect(screen.getByText(/합의 420,000원/)).toBeTruthy()
    expect(screen.getAllByText(/010-\*\*\*\*-5678/).length).toBeGreaterThanOrEqual(2)

    // Stage 4: Pickle driver call & ETA
    expect(screen.getByText('까대기 수락 완료')).toBeTruthy()
    expect(screen.getAllByText(/인천 항동7가 상차:/).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/광주 직동창고 도착:/).length).toBeGreaterThan(0)

    // Filter to customs cleared/in-progress -> hides pending pallet voyage
    fireEvent.click(screen.getByRole('button', { name: /통관진행 \/ 수리완료/ }))
    expect(screen.getByText('2026-12-31 위해 무파레트 수입항차')).toBeTruthy()
    expect(screen.queryByText('2027-01-04 파레트 항차')).toBeNull()

    // Open create modal
    fireEvent.click(screen.getByRole('button', { name: /신규 항차\(B\/L\) 등록/ }))
    expect(screen.getByRole('dialog', { name: '신규 무역 항차 등록' })).toBeTruthy()
  })

  it('shows non-error guidance notice when UNI-PASS lookup runs without API key', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ok: true,
          configured: false,
          synced: false,
          message: '유니패스 API 키 미설정 — 오카 봇 자동 푸시 연동 중',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )

    render(
      <TradeShipmentsPipelineBoard
        initialShipments={[sampleShipments[0]]}
        initialSummary={sampleSummary}
        initialUnipassConfigured={false}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /유니패스 조회/ }))
    expect(await screen.findByRole('status')).toHaveTextContent(
      '유니패스 API 키 미설정 — 오카 봇 자동 푸시 연동 중',
    )
    expect(fetchMock).toHaveBeenCalledOnce()
  })
})
