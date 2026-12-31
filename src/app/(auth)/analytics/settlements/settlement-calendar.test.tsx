import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SettlementCalendar } from './settlement-calendar'
import {
  computeSettlementSummary,
  type SettlementCalendarEntryDto,
  type SettlementCalendarPageData,
  type SettlementPlatformRuleDto,
} from '@/lib/analytics/settlement-calendar-types'

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

const sampleRules: SettlementPlatformRuleDto[] = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    externalKey: 'platform:ownerclan',
    platformCode: 'ownerclan',
    platformName: '오너클랜',
    aliases: ['오너클랜'],
    adminUrl: 'https://ownerclan.com/vender/',
    payoutBasis: '2주뒤 수요일',
    businessRegNo: '1228625760',
    requiresApplication: true,
    applicationNote: 'ㅇ',
    invoiceMethod: '위하고',
    requiresManualInvoice: true,
    payoutScheduleType: 'biweekly',
    payoutDay: 13,
    payoutDelayDays: 14,
    commissionRate: 4,
    channelGroup: 'B2B',
    sortOrder: 1,
    isActive: true,
    source: 'daou_master',
    metadata: {},
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    externalKey: 'platform:ohouse',
    platformCode: 'ohouse',
    platformName: '오늘의집',
    aliases: ['오늘의집'],
    adminUrl: 'https://ohou.se/users/sign_in',
    payoutBasis: '익월 5일차 영업일',
    businessRegNo: '2118841856',
    requiresApplication: false,
    applicationNote: 'X',
    invoiceMethod: '자동발행',
    requiresManualInvoice: false,
    payoutScheduleType: 'monthly_business_day',
    payoutDay: 5,
    payoutDelayDays: 8,
    commissionRate: 20,
    channelGroup: 'B2C',
    sortOrder: 10,
    isActive: true,
    source: 'daou_master',
    metadata: {},
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8000-000000000003',
    externalKey: 'platform:domesin',
    platformCode: 'domesin',
    platformName: '도매의신',
    aliases: ['도매의신'],
    adminUrl: 'https://www.domesin.com/scm/login.html',
    payoutBasis: '5일 이후 첫번째 수요일',
    businessRegNo: '4348801063',
    requiresApplication: true,
    applicationNote: 'ㅇ',
    invoiceMethod: '홈택스',
    requiresManualInvoice: true,
    payoutScheduleType: 'first_wednesday_after_day',
    payoutDay: 5,
    payoutDelayDays: 10,
    commissionRate: 0,
    channelGroup: 'B2B',
    sortOrder: 8,
    isActive: true,
    source: 'daou_master',
    metadata: {},
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  },
]

const sampleEntries: SettlementCalendarEntryDto[] = [
  {
    id: '00000000-0000-4000-8000-000000000101',
    externalKey: 'daou:2026-12:r19',
    platformCode: 'onchannel',
    platformName: '온채널',
    rawLabel: '온채널',
    sourceMonth: '2026-12',
    payoutDate: '2027-01-01',
    recordType: 'actual',
    expectedAmount: 2_563_850,
    actualAmount: null,
    effectiveAmount: 2_563_850,
    requiresApplication: true,
    applicationStatus: 'applied',
    invoiceMethod: '팝빌',
    requiresManualInvoice: true,
    invoiceStatus: 'issued',
    depositStatus: 'pending',
    needsAction: false,
    depositConfirmedAt: null,
    invoiceIssuedAt: '2026-12-30T00:00:00.000Z',
    adminUrl: 'https://www.onch3.co.kr/index.php',
    payoutBasis: '매주 금요일 입금',
    source: 'daou_2026',
    memo: '다우오피스 2026-12 실정산',
    metadata: {},
    createdBy: 'bot:daou',
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8000-000000000102',
    externalKey: 'proj:2027-01:from-2026-12:domesin',
    platformCode: 'domesin',
    platformName: '도매의신',
    rawLabel: '도매의신',
    sourceMonth: '2026-12',
    payoutDate: '2027-01-06',
    recordType: 'projected',
    expectedAmount: 1_800_000,
    actualAmount: null,
    effectiveAmount: 1_800_000,
    requiresApplication: true,
    applicationStatus: 'pending',
    invoiceMethod: '홈택스',
    requiresManualInvoice: true,
    invoiceStatus: 'pending',
    depositStatus: 'pending',
    needsAction: true,
    depositConfirmedAt: null,
    invoiceIssuedAt: null,
    adminUrl: 'https://www.domesin.com/scm/login.html',
    payoutBasis: '5일 이후 첫번째 수요일',
    source: 'sales_report_projection',
    memo: '2026-12 마감 매출보고 예상정산금 기준',
    metadata: {},
    createdBy: 'bot:projection',
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8000-000000000103',
    externalKey: 'proj:2027-01:from-2026-12:ohouse',
    platformCode: 'ohouse',
    platformName: '오늘의집',
    rawLabel: '오늘의집',
    sourceMonth: '2026-12',
    payoutDate: '2027-01-08',
    recordType: 'projected',
    expectedAmount: 12_500_000,
    actualAmount: null,
    effectiveAmount: 12_500_000,
    requiresApplication: false,
    applicationStatus: 'not_required',
    invoiceMethod: '자동발행',
    requiresManualInvoice: false,
    invoiceStatus: 'auto',
    depositStatus: 'pending',
    needsAction: false,
    depositConfirmedAt: null,
    invoiceIssuedAt: null,
    adminUrl: 'https://ohou.se/users/sign_in',
    payoutBasis: '익월 5일차 영업일',
    source: 'sales_report_projection',
    memo: '2026-12 마감 매출보고 예상정산금 기준',
    metadata: {},
    createdBy: 'bot:projection',
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  },
  {
    id: '00000000-0000-4000-8000-000000000104',
    externalKey: 'daou:2026-12:r21',
    platformCode: 'ownerclan',
    platformName: '오너클랜',
    rawLabel: '오너클랜',
    sourceMonth: '2026-12',
    payoutDate: '2027-01-13',
    recordType: 'actual',
    expectedAmount: 2_992_967,
    actualAmount: 2_992_967,
    effectiveAmount: 2_992_967,
    requiresApplication: true,
    applicationStatus: 'applied',
    invoiceMethod: '위하고',
    requiresManualInvoice: true,
    invoiceStatus: 'issued',
    depositStatus: 'confirmed',
    needsAction: false,
    depositConfirmedAt: '2027-01-13T05:00:00.000Z',
    invoiceIssuedAt: '2026-12-30T00:00:00.000Z',
    adminUrl: 'https://ownerclan.com/vender/',
    payoutBasis: '2주뒤 수요일',
    source: 'daou_2026',
    memo: '다우오피스 2026-12 실정산',
    metadata: {},
    createdBy: 'bot:daou',
    createdAt: '2027-01-01T00:00:00.000Z',
    updatedAt: '2027-01-01T00:00:00.000Z',
  },
]

const initialData: SettlementCalendarPageData = {
  month: '2027-01',
  todayYmd: '2027-01-01',
  entries: sampleEntries,
  rules: sampleRules,
  summary: computeSettlementSummary('2027-01', sampleEntries, '2027-01-01'),
  availableMonths: ['2026-12', '2027-01'],
}

describe('SettlementCalendar redesigned UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('renders 4 KPI cards, calendar grid with daily payout badges & tags, list view, and platform guide tab', () => {
    render(<SettlementCalendar initialData={initialData} canEdit={true} />)

    // 4 KPI Cards
    expect(screen.getByText('선택 월 총 입금(예정) 합계')).toBeInTheDocument()
    expect(screen.getByText('이번 주 입금 예정액')).toBeInTheDocument()
    expect(screen.getByText(/정산신청 · 세금계산서 직접 발행 필요/)).toBeInTheDocument()
    expect(screen.getByText('입금확인 완료 / 미확인 잔액')).toBeInTheDocument()

    // Total amount (2,563,850 + 1,800,000 + 12,500,000 + 2,992,967 = 19,856,817원)
    expect(screen.getByText('19,856,817원')).toBeInTheDocument()

    // Calendar grid daily sum badges & platform chips
    expect(screen.getByText('+1,250만원')).toBeInTheDocument()
    expect(screen.getAllByText('신청필수').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('홈택스')).toBeInTheDocument()
    expect(screen.getByText('위하고')).toBeInTheDocument()

    // Mobile selected-date detail panel updates when tapping a date cell (e.g. 2027-01-06)
    const jan6Cell = document.querySelector('[data-date="2027-01-06"]')
    expect(jan6Cell).not.toBeNull()
    fireEvent.click(jan6Cell!)
    const mobilePanel = screen.getByLabelText('선택 날짜 정산 상세')
    expect(within(mobilePanel).getByText('2027-01-06 정산 예정 상세')).toBeInTheDocument()
    expect(within(mobilePanel).getByText('도매의신')).toBeInTheDocument()
    expect(within(mobilePanel).getByRole('button', { name: '입금확인 체크' })).toHaveClass(
      'min-h-[44px]',
    )

    // Clicking KPI 3 card filters to action-required items only (only 도매의신!)
    fireEvent.click(screen.getByText(/정산신청 · 세금계산서 직접 발행 필요/))
    expect(screen.getAllByText('도매의신').length).toBeGreaterThan(0)
    expect(screen.queryByText('오늘의집')).not.toBeInTheDocument()

    // Reset filter to All
    fireEvent.click(screen.getByRole('button', { name: '전체' }))
    expect(screen.getAllByText('오늘의집').length).toBeGreaterThan(0)

    // Switch to List View
    fireEvent.click(screen.getByRole('tab', { name: /리스트 뷰/ }))
    const listTable = screen.getByRole('table')
    expect(within(listTable).getByText('입금예정일')).toBeInTheDocument()
    expect(within(listTable).getByText('12,500,000원')).toBeInTheDocument()
    expect(within(listTable).getByText('입금완료')).toBeInTheDocument()

    // Switch to Platform Rules Guide tab
    fireEvent.click(screen.getByRole('tab', { name: /플랫폼별 정산규칙 가이드/ }))
    const rulesTable = screen.getByRole('table')
    expect(within(rulesTable).getByText('오너클랜')).toBeInTheDocument()
    expect(within(rulesTable).getByText('2주뒤 수요일')).toBeInTheDocument()
    expect(within(rulesTable).getByText('1228625760')).toBeInTheDocument()
    expect(within(rulesTable).getByText('익월 5일차 영업일')).toBeInTheDocument()
  })

  it('supports one-click deposit confirmation toggle in list view and chip detail modal actions', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {}
      const target = sampleEntries.find((e) => e.id === body.id) ?? sampleEntries[0]
      return new Response(
        JSON.stringify({
          ok: true,
          updated: true,
          entry: {
            ...target,
            ...body,
            depositStatus: body.depositStatus ?? target.depositStatus,
            invoiceStatus: body.invoiceStatus ?? target.invoiceStatus,
            needsAction: false,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })

    render(<SettlementCalendar initialData={initialData} canEdit={true} />)

    // 1. Click a platform chip in calendar grid -> opens detail modal
    fireEvent.click(screen.getByText('도매의신'))
    const dialog = screen.getByRole('dialog', { name: '정산 일정 상세' })
    expect(within(dialog).getByText(/파트너센터 정산페이지 열기/)).toBeInTheDocument()

    // Click one-click invoice issued check
    fireEvent.click(within(dialog).getByRole('button', { name: /계산서 발행완료 체크/ }))
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/analytics/settlements',
        expect.objectContaining({ method: 'PATCH' }),
      )
    })

    fireEvent.click(within(dialog).getAllByRole('button', { name: '닫기' })[0])

    // 2. Switch to List View and toggle deposit confirmation for 오늘의집
    fireEvent.click(screen.getByRole('tab', { name: /리스트 뷰/ }))
    const toggleBtn = screen.getByRole('button', { name: '오늘의집 입금확인 토글' })
    fireEvent.click(toggleBtn)

    await waitFor(() => {
      expect(toggleBtn).toHaveTextContent('입금완료')
    })
  })
})
