import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MarketingCalendarDashboard } from './marketing-calendar-dashboard'
import { INITIAL_MARKETING_CALENDAR_SEED_ITEMS } from '@/lib/marketing/calendar-seed'
import { getStatusStyle, type MarketingCalendarEventDto } from '@/lib/marketing/calendar-types'

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

const sampleEvents: MarketingCalendarEventDto[] = INITIAL_MARKETING_CALENDAR_SEED_ITEMS.map(
  (item, idx) => ({
    id: `00000000-0000-4000-8000-00000000010${idx}`,
    externalKey: item.externalKey,
    title: item.title,
    channel: item.channel,
    channelCode: item.channelCode,
    eventType: item.eventType,
    startDate: item.startDate,
    endDate: item.endDate,
    status: item.status,
    statusLabel: getStatusStyle(item.status).label,
    sellerBurdenText: item.sellerBurdenText,
    marginGuardrailText: item.marginGuardrailText,
    participatingSkuCount: item.participatingSkuCount,
    participatingSkusSummary: item.participatingSkusSummary,
    externalEventId: item.externalEventId,
    description: item.description,
    metadata: item.metadata,
    createdBy: 'bot:marketing-calendar-seed-cli',
    createdAt: '2026-12-31T09:00:00.000Z',
    updatedAt: '2026-12-31T09:00:00.000Z',
  }),
)

describe('MarketingCalendarDashboard', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('renders KPI summary, 6-event timeline, month calendar grid with quick month switching, and list view toggle', () => {
    render(
      <MarketingCalendarDashboard
        initialEvents={sampleEvents}
        canEdit={true}
        todayYmd="2026-12-31"
      />,
    )

    // Header & KPI summary
    expect(screen.getByRole('heading', { name: /마케팅 캘린더/ })).toBeInTheDocument()
    expect(screen.getByText('진행중 · 신청완료 행사')).toBeInTheDocument()
    expect(screen.getByText('무료지원 (셀러분담 0%) 기획전')).toBeInTheDocument()
    expect(screen.getByText('순마진 가드레일 (35%+) 준수')).toBeInTheDocument()

    // Timeline summary shows all 6 events right away on 2026-12-31
    expect(screen.getByText('진행·예정 전체 타임라인 요약 (6건)')).toBeInTheDocument()
    expect(
      screen.getAllByText(/\[네이버 살림딜\] 무료 30만 성장 마일리지/).length,
    ).toBeGreaterThan(0)
    expect(screen.getAllByText(/2027 설빅세일/).length).toBeGreaterThan(0)

    // Quick month navigation buttons (2026년 12월 | 2027년 1월 | 2027년 2월)
    expect(screen.getByRole('button', { name: '2026년 12월' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '2027년 1월' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '2027년 2월' })).toBeInTheDocument()

    // Switch to 2027년 1월 calendar grid -> 5 overlapping events
    fireEvent.click(screen.getByRole('button', { name: '2027년 1월' }))
    expect(screen.getByText('이 달 일정 5건')).toBeInTheDocument()

    // Switch to list view and verify columns & rows
    fireEvent.click(screen.getByRole('button', { name: '전체 일정 리스트' }))
    const table = screen.getByRole('table')
    expect(within(table).getByText('셀러 분담률')).toBeInTheDocument()
    expect(within(table).getByText('순마진 가드레일')).toBeInTheDocument()
    expect(within(table).getByText(/1월 3주차 주방 무료 팀기획전/)).toBeInTheDocument()
    expect(within(table).getByText('10종')).toBeInTheDocument()
  })

  it('opens event detail modal and supports creating and editing events via modal', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const method = init?.method ?? 'GET'
      const body = init?.body ? JSON.parse(String(init.body)) : {}
      if (method === 'POST') {
        return new Response(
          JSON.stringify({
            ok: true,
            dryRun: false,
            createdCount: 1,
            updatedCount: 0,
            totalProcessed: 1,
            events: [
              {
                id: '00000000-0000-4000-8000-000000000999',
                externalKey: null,
                title: body.title,
                channel: body.channel,
                channelCode: body.channelCode,
                eventType: body.eventType,
                startDate: body.startDate,
                endDate: body.endDate,
                status: body.status,
                statusLabel: getStatusStyle(body.status).label,
                sellerBurdenText: body.sellerBurdenText,
                marginGuardrailText: body.marginGuardrailText,
                participatingSkuCount: body.participatingSkuCount,
                participatingSkusSummary: body.participatingSkusSummary,
                externalEventId: body.externalEventId,
                description: body.description,
                metadata: {},
                createdBy: 'admin123',
                createdAt: '2026-12-31T10:00:00.000Z',
                updatedAt: '2026-12-31T10:00:00.000Z',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response(
        JSON.stringify({
          ok: true,
          dryRun: false,
          updated: true,
          event: {
            ...sampleEvents[0],
            title: body.title ?? sampleEvents[0].title,
            status: body.status ?? sampleEvents[0].status,
            statusLabel: getStatusStyle(body.status ?? sampleEvents[0].status).label,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })

    render(
      <MarketingCalendarDashboard
        initialEvents={sampleEvents}
        canEdit={true}
        todayYmd="2026-12-31"
      />,
    )

    // 1. Click an event to open detail modal
    fireEvent.click(screen.getAllByText(/2027 설빅세일/)[0])
    const detailDialog = screen.getByRole('dialog', { name: '마케팅 일정 상세' })
    expect(within(detailDialog).getByText('eventId 365')).toBeInTheDocument()
    expect(within(detailDialog).getAllByText(/쿠폰 100% 플랫폼 부담/).length).toBeGreaterThan(0)

    // 2. Open edit modal from detail dialog and save
    fireEvent.click(within(detailDialog).getByRole('button', { name: '수정' }))
    const editDialog = screen.getByRole('dialog', { name: '마케팅 일정 수정' })
    const titleInput = within(editDialog).getByLabelText('행사/일정 제목 *')
    fireEvent.change(titleInput, { target: { value: '[G마켓·옥션] 2027 설빅세일 (확정)' } })
    fireEvent.click(within(editDialog).getByRole('button', { name: '수정 저장' }))

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/marketing/calendar',
        expect.objectContaining({ method: 'PATCH' }),
      )
    })

    // 3. Open create modal and create a new event
    fireEvent.click(screen.getByRole('button', { name: '일정 등록' }))
    const createDialog = screen.getByRole('dialog', { name: '마케팅 일정 등록' })
    fireEvent.change(within(createDialog).getByLabelText('행사/일정 제목 *'), {
      target: { value: '[쿠팡] 2월 봄맞이 주방 기획전' },
    })
    fireEvent.change(within(createDialog).getByLabelText('채널명 *'), {
      target: { value: '쿠팡' },
    })
    fireEvent.change(within(createDialog).getByLabelText('시작일 *'), {
      target: { value: '2027-02-05' },
    })
    fireEvent.change(within(createDialog).getByLabelText('종료일 *'), {
      target: { value: '2027-02-10' },
    })
    fireEvent.click(within(createDialog).getByRole('button', { name: '일정 등록' }))

    await waitFor(() => {
      expect(screen.getAllByText('[쿠팡] 2월 봄맞이 주방 기획전').length).toBeGreaterThan(0)
    })
  })
})
