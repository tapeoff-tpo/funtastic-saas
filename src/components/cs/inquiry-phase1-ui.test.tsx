import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { InquiryMarketplaceSummary } from './inquiry-marketplace-summary'
import { InquiryDraft } from './inquiry-draft'
import { CsWorkbench, type SerializableCsTicket } from '@/app/(auth)/cs/cs-workbench'
import type { InquiryMarketplaceSummary as SummaryData } from '@/lib/cs/inquiry-workbench-queries'

const routerRefresh = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: routerRefresh,
    push: vi.fn(),
  }),
}))

const SAMPLE_SUMMARY: SummaryData = {
  totals: {
    unanswered: 4,
    queued_processing: 1,
    completed: 4,
    failed_held: 1,
    pending: 3,
    drafted: 1,
    approved: 1,
    processing: 0,
    failed: 0,
    held: 1,
    total: 10,
  },
  rows: [
    {
      marketplaceId: 'ohouse',
      marketplaceName: '오늘의집',
      counts: {
        unanswered: 4,
        queued_processing: 1,
        completed: 1,
        failed_held: 0,
        pending: 3,
        drafted: 1,
        approved: 1,
        processing: 0,
        failed: 0,
        held: 0,
        total: 6,
      },
    },
    {
      marketplaceId: 'coupang',
      marketplaceName: '쿠팡',
      counts: {
        unanswered: 0,
        queued_processing: 0,
        completed: 3,
        failed_held: 1,
        pending: 0,
        drafted: 0,
        approved: 0,
        processing: 0,
        failed: 0,
        held: 1,
        total: 4,
      },
    },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('InquiryMarketplaceSummary UI (4-bucket matrix)', () => {
  it('renders 미답변 / 등록대기·처리중 / 등록완료 / 보류·실패 columns, clickable 0-count cells, active state, and reset link', () => {
    render(
      <InquiryMarketplaceSummary
        summary={SAMPLE_SUMMARY}
        basePath="/cs/inquiries"
        selectedMarketplace="ohouse"
        selectedReplyStatus="queued_processing"
        search="배송"
        workstream="all"
        hasActiveFilters={true}
      />,
    )

    const activeCell = screen.getByRole('link', { name: '오늘의집 등록대기·처리중 1건' })
    expect(activeCell.getAttribute('aria-current')).toBe('true')
    expect(activeCell.getAttribute('href')).toBe(
      '/cs/inquiries?marketplace=ohouse&replyStatus=queued_processing&search=%EB%B0%B0%EC%86%A1&page=1',
    )

    const zeroCell = screen.getByRole('link', { name: '쿠팡 미답변 0건' })
    expect(zeroCell.getAttribute('href')).toBe(
      '/cs/inquiries?marketplace=coupang&replyStatus=unanswered&search=%EB%B0%B0%EC%86%A1&page=1',
    )

    const coupangFailedHeldCell = screen.getByRole('link', { name: '쿠팡 보류·실패 1건' })
    expect(coupangFailedHeldCell.getAttribute('href')).toBe(
      '/cs/inquiries?marketplace=coupang&replyStatus=failed_held&search=%EB%B0%B0%EC%86%A1&page=1',
    )

    const resetLink = screen.getByRole('link', { name: /전체 초기화/ })
    expect(resetLink.getAttribute('href')).toBe('/cs/inquiries')
  })

  it('supports collapsing/expanding the mall grid, prioritizes actionable malls, folds completed-only malls, and preserves non-default pageSize', () => {
    const summaryWithCompletedOnly: SummaryData = {
      totals: {
        ...SAMPLE_SUMMARY.totals,
        completed: 9,
        total: 15,
      },
      rows: [
        {
          marketplaceId: 'naver',
          marketplaceName: '네이버 스마트스토어',
          counts: {
            unanswered: 0,
            queued_processing: 0,
            completed: 5,
            failed_held: 0,
            pending: 0,
            drafted: 0,
            approved: 0,
            processing: 0,
            failed: 0,
            held: 0,
            total: 5,
          },
        },
        ...SAMPLE_SUMMARY.rows,
      ],
    }

    render(
      <InquiryMarketplaceSummary
        summary={summaryWithCompletedOnly}
        basePath="/cs/inquiries"
        selectedMarketplace=""
        selectedReplyStatus="active"
        search=""
        workstream="all"
        pageSize={50}
        hasActiveFilters={false}
      />,
    )

    // Top summary bar highlights 진행·미답변 (active default) & includes 완료 포함(전체) toggle with pageSize preserved
    const activeTotalLink = screen.getByRole('link', { name: '진행·미답변 합계 6건' })
    expect(activeTotalLink.getAttribute('aria-current')).toBe('true')
    expect(activeTotalLink.getAttribute('href')).toBe('/cs/inquiries?pageSize=50&page=1')

    const includeCompletedLink = screen.getByRole('link', { name: '완료 포함 전체 15건' })
    expect(includeCompletedLink.getAttribute('href')).toBe('/cs/inquiries?replyStatus=all&pageSize=50&page=1')

    const completedChip = screen.getByRole('link', { name: '전체 합계 등록완료 9건' })
    expect(completedChip.getAttribute('href')).toBe('/cs/inquiries?replyStatus=completed&pageSize=50&page=1')

    // Actionable malls (ohouse, coupang) are shown first with active-only click href; completed-only mall (naver) is folded behind toggle
    const ohouseHeader = screen.getByRole('link', { name: '오늘의집 진행·미답변 5건' })
    expect(ohouseHeader.getAttribute('href')).toBe('/cs/inquiries?marketplace=ohouse&pageSize=50&page=1')
    expect(screen.getByRole('link', { name: '쿠팡 진행·미답변 1건' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '네이버 스마트스토어 진행·미답변 0건' })).toBeNull()

    // Mall card completed cell jumps directly to that mall's completed inquiries
    const ohouseCompleted = screen.getByRole('link', { name: '오늘의집 등록완료 1건' })
    expect(ohouseCompleted.getAttribute('href')).toBe(
      '/cs/inquiries?marketplace=ohouse&replyStatus=completed&pageSize=50&page=1',
    )

    // Expanding completed-only malls reveals naver with all clickable cells including 0-count & completed
    const expandQuietBtn = screen.getByRole('button', { name: /완료 몰 1개 더보기/ })
    fireEvent.click(expandQuietBtn)
    const naverUnanswered = screen.getByRole('link', { name: '네이버 스마트스토어 미답변 0건' })
    expect(naverUnanswered.getAttribute('href')).toBe(
      '/cs/inquiries?marketplace=naver&replyStatus=unanswered&pageSize=50&page=1',
    )
    const naverCompleted = screen.getByRole('link', { name: '네이버 스마트스토어 등록완료 5건' })
    expect(naverCompleted.getAttribute('href')).toBe(
      '/cs/inquiries?marketplace=naver&replyStatus=completed&pageSize=50&page=1',
    )

    // Collapsing the whole marketplace grid hides mall cards while keeping the top single-line summary bar visible
    const collapseGridBtn = screen.getByRole('button', { name: /쇼핑몰별 현황 접기/ })
    fireEvent.click(collapseGridBtn)
    expect(screen.queryByRole('link', { name: '오늘의집 진행·미답변 5건' })).toBeNull()
    expect(screen.getByRole('link', { name: '전체 합계 미답변 4건' })).toBeInTheDocument()

    // Expanding again restores the mall grid
    fireEvent.click(screen.getByRole('button', { name: /쇼핑몰별 현황 펼치기/ }))
    expect(screen.getByRole('link', { name: '오늘의집 진행·미답변 5건' })).toBeInTheDocument()
  })

  it('preserves all/completed mode when clicking mall cards and toggles 완료 포함 back to default active view', () => {
    const { rerender } = render(
      <InquiryMarketplaceSummary
        summary={SAMPLE_SUMMARY}
        basePath="/cs/inquiries"
        selectedMarketplace="ohouse"
        selectedReplyStatus="all"
        search=""
        workstream="all"
        hasActiveFilters={true}
      />,
    )

    // When replyStatus=all, 완료 포함 toggle is active and clicking it returns to active (omits replyStatus)
    const toggleBack = screen.getByRole('link', { name: '완료 포함 전체 10건' })
    expect(toggleBack.getAttribute('aria-current')).toBe('true')
    expect(toggleBack.getAttribute('href')).toBe('/cs/inquiries?marketplace=ohouse&page=1')

    // Mall card click preserves replyStatus=all when already viewing all
    const coupangAll = screen.getByRole('link', { name: '쿠팡 전체 4건' })
    expect(coupangAll.getAttribute('href')).toBe('/cs/inquiries?marketplace=coupang&replyStatus=all&page=1')

    // When replyStatus=completed, mall card click preserves replyStatus=completed
    rerender(
      <InquiryMarketplaceSummary
        summary={SAMPLE_SUMMARY}
        basePath="/cs/inquiries"
        selectedMarketplace=""
        selectedReplyStatus="completed"
        search=""
        workstream="all"
        hasActiveFilters={true}
      />,
    )
    const coupangCompleted = screen.getByRole('link', { name: '쿠팡 쇼핑몰 등록완료 3건' })
    expect(coupangCompleted.getAttribute('href')).toBe(
      '/cs/inquiries?marketplace=coupang&replyStatus=completed&page=1',
    )
  })
})

describe('InquiryDraft & CsWorkbench 3-stage UI', () => {
  it('highlights [확인 필요] bot draft, shows latest inventory/delivery without past answers or Phase 1 banner, and approves edited text directly', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') {
        return new Response(
          JSON.stringify({
            canEdit: true,
            answeredAt: null,
            draft: null,
            reply: {
              state: 'drafted',
              draftText: '안녕하세요. [확인 필요: 재입고 예정일] 안내드립니다.',
              draftVersion: 1,
              authorType: 'bot',
              authorId: null,
              botDraftBy: 'reply-bot-1',
              needsHumanReview: true,
              reviewReason: '재입고 예정일 확인이 필요합니다.',
              draftUpdatedAt: '2026-12-28T01:00:00.000Z',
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
            evidence: {
              orderId: 'ord-1',
              orderStatus: 'preparing',
              collectedAt: '2026-12-28T00:00:00.000Z',
              orderUpdatedAt: '2026-12-28T00:30:00.000Z',
              marketplaceOrderId: 'OH-100',
              order: {
                orderId: 'ord-1',
                internalNo: '10001',
                marketplaceOrderId: 'OH-100',
                status: 'preparing',
                marketplaceStatus: '배송준비중',
                orderedAt: '2026-12-28T00:00:00.000Z',
                collectedAt: '2026-12-28T00:00:00.000Z',
                updatedAt: '2026-12-28T00:30:00.000Z',
                buyerName: '가명고객',
                recipientName: '가명고객',
                deliveryMessage: null,
              },
              items: [{ name: '원목 선반', option: '화이트', quantity: 1, sku: 'SKU-100' }],
              masterProducts: [
                {
                  sku: 'SKU-100',
                  name: '원목 선반 화이트',
                  description: '국내 출고',
                  purchasingStatus: 'active',
                  updatedAt: '2026-12-28T00:00:00.000Z',
                },
              ],
              delivery: [
                {
                  carrier: 'CJ대한통운',
                  tracking: '1234567890',
                  shippedAt: '2026-12-28T01:00:00.000Z',
                  updatedAt: '2026-12-28T01:00:00.000Z',
                },
              ],
              inventory: [
                {
                  sku: 'SKU-100',
                  productName: '원목 선반 화이트',
                  warehouseZone: '1창고',
                  sectorCode: 'A-1',
                  optionName: '화이트',
                  totalStock: 20,
                  reservedStock: 2,
                  availableStock: 18,
                  defectiveStock: 0,
                  updatedAt: '2026-12-28T00:50:00.000Z',
                },
              ],
            },
          }),
          { status: 200 },
        )
      }

      const body = JSON.parse(String(init.body))
      if (body.action === 'approve' && body.text === '충돌 테스트 본문') {
        return new Response(
          JSON.stringify({
            error: '버전 충돌 발생',
            code: 'VERSION_CONFLICT',
            conflict: {
              expectedVersion: 1,
              currentVersion: 2,
              serverState: 'drafted',
              serverDraftText: '다른 담당자가 먼저 저장한 최신 본문',
              serverApprovedText: null,
              serverUpdatedAt: '2026-12-28T02:00:00.000Z',
            },
          }),
          { status: 409 },
        )
      }

      if (body.action === 'approve') {
        return new Response(
          JSON.stringify({
            reply: {
              state: 'approved',
              draftText: body.text,
              draftVersion: 2,
              authorType: 'manual',
              authorId: 'staff-1',
              needsHumanReview: false,
              reviewReason: null,
              draftUpdatedAt: '2026-12-28T02:05:00.000Z',
              approvedText: body.text,
              approvedVersion: 2,
              approvedRevision: 'rev-33334444',
              approvedBy: 'staff-1',
              approvedAt: '2026-12-28T02:05:00.000Z',
              holdReason: null,
              completionSource: null,
              completedAt: null,
              claimed: false,
              lastErrorCode: null,
              lastErrorSummary: null,
            },
            events: [
              {
                id: 'ev-1',
                eventType: 'approved',
                fromState: 'drafted',
                toState: 'approved',
                actorType: 'staff',
                actorId: 'staff-1',
                draftVersion: 2,
                snapshotRevision: 'rev-33334444',
                note: null,
                errorCode: null,
                createdAt: '2026-12-28T02:05:00.000Z',
              },
            ],
          }),
          { status: 200 },
        )
      }

      return new Response(JSON.stringify({}), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const dirtySpy = vi.fn()
    const { container } = render(<InquiryDraft id="inq-1" onDirtyChange={dirtySpy} />)

    const textarea = (await screen.findByLabelText('문의 답변 초안')) as HTMLTextAreaElement
    expect(textarea.value).toBe('안녕하세요. [확인 필요: 재입고 예정일] 안내드립니다.')
    expect(screen.getByText('확인 필요')).toBeInTheDocument()
    expect(screen.getByText(/재입고 예정일 확인이 필요합니다/)).toBeInTheDocument()
    expect(screen.getByText(/CJ대한통운 1234567890/)).toBeInTheDocument()
    expect(screen.getByText(/가용 18개 \/ 총 20개/)).toBeInTheDocument()

    // Zero Phase 1 disabled banners or past answers
    const renderedText = container.textContent ?? ''
    expect(renderedText).not.toContain('Phase 1')
    expect(renderedText).not.toContain('비활성')
    expect(renderedText).not.toContain('과거 답변')
    expect(renderedText).not.toContain('같은 주문의 답변 이력')

    // Approve is disabled while [확인 필요] placeholder remains
    const approveBtn = screen.getByRole('button', { name: '승인(몰 등록 요청)' }) as HTMLButtonElement
    expect(approveBtn.disabled).toBe(true)

    // 409 conflict diff still displays cleanly on direct approve
    fireEvent.change(textarea, { target: { value: '충돌 테스트 본문' } })
    expect(dirtySpy).toHaveBeenLastCalledWith(true)
    expect(approveBtn.disabled).toBe(false)
    fireEvent.click(approveBtn)

    await waitFor(() => {
      expect(screen.getByText(/수정 충돌이 발생했습니다/)).toBeInTheDocument()
      expect(screen.getByText('다른 담당자가 먼저 저장한 최신 본문')).toBeInTheDocument()
    })

    // Direct edit -> click 승인(몰 등록 요청) WITHOUT separate save step!
    fireEvent.change(textarea, { target: { value: '안녕하세요. 내일 오전 출고 예정입니다.' } })
    fireEvent.click(screen.getByRole('button', { name: '승인(몰 등록 요청)' }))

    await waitFor(() => {
      expect(textarea.readOnly).toBe(true)
      expect(screen.getByRole('button', { name: '승인 취소' })).toBeInTheDocument()
      expect(screen.getByText(/승인되었습니다\. 담당봇이 쇼핑몰에 답변을 등록합니다/)).toBeInTheDocument()
    })
  })

  it('shows plain Korean failure reason on failed state and allows direct re-approval after editing', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') {
        return new Response(
          JSON.stringify({
            canEdit: true,
            answeredAt: null,
            draft: null,
            reply: {
              state: 'failed',
              draftText: '이전 시도 답변 본문',
              draftVersion: 2,
              authorType: 'manual',
              authorId: 'staff-1',
              needsHumanReview: false,
              reviewReason: null,
              draftUpdatedAt: '2026-12-28T01:00:00.000Z',
              approvedText: '이전 시도 답변 본문',
              approvedVersion: 2,
              approvedRevision: 'rev-2',
              approvedBy: 'staff-1',
              approvedAt: '2026-12-28T01:00:00.000Z',
              holdReason: null,
              completionSource: null,
              completedAt: null,
              claimed: false,
              lastErrorCode: 'LOGIN_EXPIRED',
              lastErrorSummary: '오늘의집 로그인 세션이 만료되어 답변 등록에 실패했습니다.',
            },
            events: [],
            evidence: {
              orderId: null,
              orderStatus: null,
              collectedAt: null,
              orderUpdatedAt: null,
              marketplaceOrderId: null,
              order: null,
              items: [],
              masterProducts: [],
              delivery: [],
              inventory: [],
            },
          }),
          { status: 200 },
        )
      }

      const body = JSON.parse(String(init.body))
      return new Response(
        JSON.stringify({
          reply: {
            state: 'approved',
            draftText: body.text,
            draftVersion: 3,
            authorType: 'manual',
            authorId: 'staff-1',
            needsHumanReview: false,
            reviewReason: null,
            draftUpdatedAt: '2026-12-28T03:00:00.000Z',
            approvedText: body.text,
            approvedVersion: 3,
            approvedRevision: 'rev-3',
            approvedBy: 'staff-1',
            approvedAt: '2026-12-28T03:00:00.000Z',
            holdReason: null,
            completionSource: null,
            completedAt: null,
            claimed: false,
            lastErrorCode: null,
            lastErrorSummary: null,
          },
          events: [],
        }),
        { status: 200 },
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<InquiryDraft id="inq-failed" onDirtyChange={vi.fn()} />)

    expect(
      await screen.findByText(/오늘의집 로그인 세션이 만료되어 답변 등록에 실패했습니다/),
    ).toBeInTheDocument()

    const textarea = screen.getByLabelText('문의 답변 초안') as HTMLTextAreaElement
    expect(textarea.readOnly).toBe(false)

    fireEvent.change(textarea, { target: { value: '수정 후 재승인 답변입니다.' } })
    fireEvent.click(screen.getByRole('button', { name: '승인(몰 등록 요청)' }))

    await waitFor(() => {
      expect(textarea.readOnly).toBe(true)
      expect(screen.getByText(/승인되었습니다/)).toBeInTheDocument()
    })
  })

  it('supports manual 완료 처리 button on /cs/inquiries and locks editor to 등록완료', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const onStateSynced = vi.fn()
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') {
        return new Response(
          JSON.stringify({
            canEdit: true,
            answeredAt: null,
            draft: null,
            reply: {
              state: 'drafted',
              draftText: '미리 작성된 답변 초안',
              draftVersion: 1,
              authorType: 'bot',
              authorId: null,
              needsHumanReview: false,
              reviewReason: null,
              draftUpdatedAt: '2026-12-28T01:00:00.000Z',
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
            evidence: {
              orderId: null,
              orderStatus: null,
              collectedAt: null,
              orderUpdatedAt: null,
              marketplaceOrderId: null,
              order: null,
              items: [],
              masterProducts: [],
              delivery: [],
              inventory: [],
            },
          }),
          { status: 200 },
        )
      }

      const body = JSON.parse(String(init.body))
      expect(body.action).toBe('complete')
      return new Response(
        JSON.stringify({
          answeredAt: '2026-12-29T05:00:00.000Z',
          reply: {
            state: 'completed',
            draftText: body.text,
            draftVersion: 2,
            authorType: 'manual',
            authorId: 'staff-1',
            needsHumanReview: false,
            reviewReason: null,
            draftUpdatedAt: '2026-12-29T05:00:00.000Z',
            approvedText: null,
            approvedVersion: null,
            approvedRevision: null,
            approvedBy: null,
            approvedAt: null,
            holdReason: null,
            completionSource: 'external',
            completedAt: '2026-12-29T05:00:00.000Z',
            externalAnsweredAt: '2026-12-29T05:00:00.000Z',
            claimed: false,
            lastErrorCode: null,
            lastErrorSummary: null,
          },
          events: [],
        }),
        { status: 200 },
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<InquiryDraft id="inq-complete" onDirtyChange={vi.fn()} onStateSynced={onStateSynced} />)

    const completeBtn = await screen.findByRole('button', { name: '완료 처리' })
    fireEvent.click(completeBtn)

    await waitFor(() => {
      const textarea = screen.getByLabelText('문의 답변 초안') as HTMLTextAreaElement
      expect(textarea.readOnly).toBe(true)
      expect(screen.getByText('답변 완료 처리되었습니다.')).toBeInTheDocument()
      expect(onStateSynced).toHaveBeenCalledWith('completed', '등록완료')
      expect(screen.queryByRole('button', { name: '완료 처리' })).toBeNull()
    })
  })

  it('keeps processing inquiries read-only, displays 확인 필요 badge in list, and warns on dirty row switch in CsWorkbench', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        const isLocked = url.endsWith('/inq-proc')
        return new Response(
          JSON.stringify({
            canEdit: true,
            answeredAt: null,
            draft: null,
            reply: {
              state: isLocked ? 'processing' : 'drafted',
              draftText: isLocked ? '처리중 잠금 본문' : '초안 본문',
              draftVersion: isLocked ? 2 : 1,
              authorType: isLocked ? 'manual' : 'bot',
              authorId: null,
              needsHumanReview: !isLocked,
              reviewReason: !isLocked ? '재고 확인 필요' : null,
              draftUpdatedAt: null,
              approvedText: isLocked ? '처리중 잠금 본문' : null,
              approvedVersion: isLocked ? 2 : null,
              approvedRevision: null,
              approvedBy: null,
              approvedAt: null,
              holdReason: null,
              completionSource: null,
              completedAt: null,
              claimed: isLocked,
              lastErrorCode: null,
              lastErrorSummary: null,
            },
            events: [],
            evidence: {
              orderId: null,
              orderStatus: null,
              collectedAt: null,
              orderUpdatedAt: null,
              marketplaceOrderId: null,
              order: null,
              items: [],
              masterProducts: [],
              delivery: [],
              inventory: [],
            },
          }),
          { status: 200 },
        )
      }),
    )

    const tickets: SerializableCsTicket[] = [
      {
        id: 'inq-open',
        source: 'inquiry',
        workstream: 'cs',
        title: '상품문의',
        description: '원문 질문 A',
        answerText: null,
        answeredAt: null,
        status: 'drafted',
        statusLabel: '초안 준비',
        type: 'product',
        typeLabel: '상품문의',
        marketplaceId: 'ohouse',
        marketplaceName: '오늘의집',
        marketplaceReferenceId: 'REF-OPEN-1',
        orderId: null,
        internalNo: null,
        marketplaceOrderId: 'ORD-1',
        buyerName: '가명고객1',
        recipientName: null,
        productName: '가명상품1',
        requestedAt: '2026-12-28T01:00:00.000Z',
        updatedAt: '2026-12-28T01:00:00.000Z',
        needsLogistics: false,
        needsMarketplaceReply: true,
        needsHumanReview: true,
        reviewReason: '재고 확인 필요',
        draftAuthorType: 'bot',
      },
      {
        id: 'inq-proc',
        source: 'inquiry',
        workstream: 'cs',
        title: '고객문의',
        description: '원문 질문 B',
        answerText: null,
        answeredAt: null,
        status: 'processing',
        statusLabel: '처리중',
        type: 'callcenter',
        typeLabel: '고객문의',
        marketplaceId: 'coupang',
        marketplaceName: '쿠팡',
        marketplaceReferenceId: 'REF-PROC-2',
        orderId: null,
        internalNo: null,
        marketplaceOrderId: 'ORD-2',
        buyerName: '가명고객2',
        recipientName: null,
        productName: '가명상품2',
        requestedAt: '2026-12-28T02:00:00.000Z',
        updatedAt: '2026-12-28T02:00:00.000Z',
        needsLogistics: false,
        needsMarketplaceReply: true,
      },
    ]

    render(
      <CsWorkbench
        tickets={tickets}
        stats={{ total: 2, open: 2, logistics: 0, marketplaceReply: 2, completed: 0 }}
        total={2}
        marketplaces={[
          { value: 'ohouse', label: '오늘의집' },
          { value: 'coupang', label: '쿠팡' },
        ]}
        page={1}
        pageSize={25}
        basePath="/cs/inquiries"
        fixedSource="inquiry"
        title="문의"
        showBarcodeLookup={false}
        showInspectionTools={false}
        inquirySummary={SAMPLE_SUMMARY}
        replyStatus="active"
        filters={{
          source: 'inquiry',
          workstream: 'all',
          marketplace: '',
          status: 'active',
          search: '',
        }}
      />,
    )

    expect(screen.getByText('문의 원문')).toBeInTheDocument()
    expect(screen.getAllByText('확인 필요').length).toBeGreaterThanOrEqual(1)
    const textarea = (await screen.findByLabelText('문의 답변 초안')) as HTMLTextAreaElement
    expect(textarea.readOnly).toBe(false)

    // Unsaved edit -> switch row blocked when confirm is false
    fireEvent.change(textarea, { target: { value: '미저장 작성 중...' } })
    fireEvent.click(screen.getByText('가명상품2'))
    expect(confirmSpy).toHaveBeenCalled()
    expect(screen.getByText('가명고객1')).toBeInTheDocument()

    // Switch row allowed -> processing inquiry is read-only locked
    confirmSpy.mockReturnValue(true)
    fireEvent.click(screen.getByText('가명상품2'))
    expect(await screen.findByText('가명고객2')).toBeInTheDocument()
    const lockedTextarea = (await screen.findByDisplayValue('처리중 잠금 본문')) as HTMLTextAreaElement
    expect(lockedTextarea.readOnly).toBe(true)
    expect(screen.queryByRole('button', { name: '승인(몰 등록 요청)' })).toBeNull()
  })

  it('provides pageSize selector links, compact high-density rows, prev/next buttons, and safe keyboard navigation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        const id = url.split('/').pop() ?? 'inq-1'
        return new Response(
          JSON.stringify({
            canEdit: true,
            answeredAt: null,
            draft: null,
            reply: {
              state: 'drafted',
              draftText: `초안-${id}`,
              draftVersion: 1,
              authorType: 'bot',
              authorId: null,
              needsHumanReview: false,
              reviewReason: null,
              draftUpdatedAt: null,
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
            evidence: {
              orderId: null,
              orderStatus: null,
              collectedAt: null,
              orderUpdatedAt: null,
              marketplaceOrderId: null,
              order: null,
              items: [],
              masterProducts: [],
              delivery: [],
              inventory: [],
            },
          }),
          { status: 200 },
        )
      }),
    )

    const tickets: SerializableCsTicket[] = [
      {
        id: 'inq-1',
        source: 'inquiry',
        workstream: 'cs',
        title: '상품문의',
        description: '첫 번째 문의 내용입니다.',
        answerText: null,
        answeredAt: null,
        status: 'drafted',
        statusLabel: '초안 준비',
        type: 'product',
        typeLabel: '상품문의',
        marketplaceId: 'ohouse',
        marketplaceName: '오늘의집',
        marketplaceReferenceId: 'REF-1',
        orderId: null,
        internalNo: null,
        marketplaceOrderId: 'ORD-101',
        buyerName: '고객일',
        recipientName: null,
        productName: '상품일',
        requestedAt: '2026-12-28T01:00:00.000Z',
        updatedAt: '2026-12-28T01:00:00.000Z',
        needsLogistics: false,
        needsMarketplaceReply: true,
        draftAuthorType: 'bot',
      },
      {
        id: 'inq-2',
        source: 'inquiry',
        workstream: 'cs',
        title: '고객문의',
        description: '두 번째 문의 내용입니다.',
        answerText: null,
        answeredAt: null,
        status: 'pending',
        statusLabel: '미답변',
        type: 'callcenter',
        typeLabel: '고객문의',
        marketplaceId: 'coupang',
        marketplaceName: '쿠팡',
        marketplaceReferenceId: 'REF-2',
        orderId: null,
        internalNo: null,
        marketplaceOrderId: 'ORD-102',
        buyerName: '고객이',
        recipientName: null,
        productName: '상품이',
        requestedAt: '2026-12-28T02:00:00.000Z',
        updatedAt: '2026-12-28T02:00:00.000Z',
        needsLogistics: false,
        needsMarketplaceReply: true,
      },
      {
        id: 'inq-3',
        source: 'inquiry',
        workstream: 'cs',
        title: '온라인문의',
        description: '세 번째 문의 내용입니다.',
        answerText: null,
        answeredAt: null,
        status: 'pending',
        statusLabel: '미답변',
        type: 'online',
        typeLabel: '온라인문의',
        marketplaceId: 'naver',
        marketplaceName: '네이버',
        marketplaceReferenceId: 'REF-3',
        orderId: null,
        internalNo: null,
        marketplaceOrderId: 'ORD-103',
        buyerName: '고객삼',
        recipientName: null,
        productName: '상품삼',
        requestedAt: '2026-12-28T03:00:00.000Z',
        updatedAt: '2026-12-28T03:00:00.000Z',
        needsLogistics: false,
        needsMarketplaceReply: true,
      },
    ]

    const { container } = render(
      <CsWorkbench
        tickets={tickets}
        stats={{ total: 30, open: 30, logistics: 0, marketplaceReply: 30, completed: 0 }}
        total={30}
        marketplaces={[
          { value: 'ohouse', label: '오늘의집' },
          { value: 'coupang', label: '쿠팡' },
        ]}
        page={1}
        pageSize={15}
        basePath="/cs/inquiries"
        fixedSource="inquiry"
        title="문의"
        showBarcodeLookup={false}
        showInspectionTools={false}
        inquirySummary={SAMPLE_SUMMARY}
        replyStatus="unanswered"
        filters={{
          source: 'inquiry',
          workstream: 'all',
          marketplace: 'ohouse',
          status: 'unanswered',
          search: '',
        }}
      />,
    )

    // Compact rows rendered instead of wide table
    expect(container.querySelectorAll('[data-inquiry-row]').length).toBe(3)

    // Page size selector links preserve active filters and reset page=1
    const size15 = screen.getByRole('link', { name: '페이지당 15개 보기' })
    const size25 = screen.getByRole('link', { name: '페이지당 25개 보기' })
    const size50 = screen.getByRole('link', { name: '페이지당 50개 보기' })
    expect(size15.getAttribute('aria-current')).toBe('true')
    expect(size25.getAttribute('href')).toBe(
      '/cs/inquiries?marketplace=ohouse&replyStatus=unanswered&pageSize=25&page=1',
    )
    expect(size50.getAttribute('href')).toBe(
      '/cs/inquiries?marketplace=ohouse&replyStatus=unanswered&pageSize=50&page=1',
    )

    // Initial selection is ticket 1
    expect(await screen.findByDisplayValue('초안-inq-1')).toBeInTheDocument()
    expect(screen.getByText('고객일')).toBeInTheDocument()

    // Click '다음 문의' button -> moves to ticket 2
    fireEvent.click(screen.getByRole('button', { name: '다음 문의' }))
    expect(await screen.findByDisplayValue('초안-inq-2')).toBeInTheDocument()
    expect(screen.getByText('고객이')).toBeInTheDocument()

    // Keyboard 'j' while focused inside draft textarea must NOT navigate
    const textarea = screen.getByLabelText('문의 답변 초안')
    fireEvent.keyDown(textarea, { key: 'j' })
    expect(screen.getByText('고객이')).toBeInTheDocument()

    // Keyboard 'j' on window (outside editable fields) moves to ticket 3
    fireEvent.keyDown(window, { key: 'j' })
    expect(await screen.findByDisplayValue('초안-inq-3')).toBeInTheDocument()
    expect(screen.getByText('고객삼')).toBeInTheDocument()

    // Keyboard 'ArrowUp' moves back to ticket 2
    fireEvent.keyDown(window, { key: 'ArrowUp' })
    expect(await screen.findByDisplayValue('초안-inq-2')).toBeInTheDocument()
    expect(screen.getByText('고객이')).toBeInTheDocument()

    // Click '이전 문의' button moves back to ticket 1
    fireEvent.click(screen.getByRole('button', { name: '이전 문의' }))
    expect(await screen.findByDisplayValue('초안-inq-1')).toBeInTheDocument()
    expect(screen.getByText('고객일')).toBeInTheDocument()
  })

  it('renders KakaoBusiness sub-channel badge, safe chat link, and Kakao-specific approval copy without unsafe URLs', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') {
        return new Response(
          JSON.stringify({
            canEdit: true,
            inquiry: {
              id: 'inq-kakao-1',
              marketplaceId: 'kakaobiz',
              marketplaceInquiryId: 'kakaobiz-bulk-4992719149184918',
              channelName: '펀타스틱#대량구매 상담',
              sourceUrl: 'https://center-pf.kakao.com/_bulk/chats/4992719149184918',
            },
            answeredAt: null,
            draft: null,
            reply: {
              state: 'drafted',
              draftText: '안녕하세요. 대량구매 단가 안내드립니다.',
              draftVersion: 1,
              authorType: 'bot',
              authorId: null,
              botDraftBy: 'reply-bot',
              needsHumanReview: false,
              reviewReason: null,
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
            evidence: {
              orderId: null,
              orderStatus: null,
              collectedAt: null,
              orderUpdatedAt: null,
              marketplaceOrderId: null,
              order: null,
              items: [],
              masterProducts: [],
              delivery: [],
              inventory: [],
            },
          }),
          { status: 200 },
        )
      }

      const body = JSON.parse(String(init.body))
      return new Response(
        JSON.stringify({
          reply: {
            state: 'approved',
            draftText: body.text,
            draftVersion: 2,
            authorType: 'bot',
            authorId: 'staff-1',
            needsHumanReview: false,
            reviewReason: null,
            draftUpdatedAt: '2026-12-30T01:10:00.000Z',
            approvedText: body.text,
            approvedVersion: 2,
            approvedRevision: 'rev-kb-1',
            approvedBy: 'staff-1',
            approvedAt: '2026-12-30T01:10:00.000Z',
            holdReason: null,
            completionSource: null,
            completedAt: null,
            claimed: false,
            lastErrorCode: null,
            lastErrorSummary: null,
          },
          events: [],
        }),
        { status: 200 },
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    const kakaoSummary: SummaryData = {
      totals: {
        unanswered: 4,
        queued_processing: 0,
        completed: 0,
        failed_held: 0,
        pending: 0,
        drafted: 4,
        approved: 0,
        processing: 0,
        failed: 0,
        held: 0,
        total: 4,
      },
      rows: [
        {
          marketplaceId: 'kakaobiz',
          marketplaceName: '카카오비즈니스',
          counts: {
            unanswered: 4,
            queued_processing: 0,
            completed: 0,
            failed_held: 0,
            pending: 0,
            drafted: 4,
            approved: 0,
            processing: 0,
            failed: 0,
            held: 0,
            total: 4,
          },
        },
      ],
    }

    const kakaoTickets: SerializableCsTicket[] = [
      {
        id: 'inq-kakao-1',
        source: 'inquiry',
        workstream: 'cs',
        title: '온라인문의',
        description: '[카카오비즈니스] [대량구매] 견적 문의합니다.',
        answerText: null,
        answeredAt: null,
        status: 'drafted',
        statusLabel: '초안 준비',
        type: 'online',
        typeLabel: '온라인문의',
        marketplaceId: 'kakaobiz',
        marketplaceName: '카카오비즈니스',
        marketplaceReferenceId: 'kakaobiz-bulk-4992719149184918',
        orderId: null,
        internalNo: null,
        marketplaceOrderId: null,
        buyerName: null,
        recipientName: null,
        productName: null,
        requestedAt: '2026-12-30T01:00:00.000Z',
        updatedAt: '2026-12-30T01:00:00.000Z',
        needsLogistics: false,
        needsMarketplaceReply: true,
        draftAuthorType: 'bot',
        channelName: '펀타스틱#대량구매 상담',
        sourceUrl: 'https://center-pf.kakao.com/_bulk/chats/4992719149184918',
      },
    ]

    render(
      <CsWorkbench
        tickets={kakaoTickets}
        stats={{ total: 4, open: 4, logistics: 0, marketplaceReply: 4, completed: 0 }}
        total={4}
        marketplaces={[{ value: 'kakaobiz', label: '카카오비즈니스' }]}
        page={1}
        pageSize={15}
        basePath="/cs/inquiries"
        fixedSource="inquiry"
        title="문의"
        showBarcodeLookup={false}
        showInspectionTools={false}
        inquirySummary={kakaoSummary}
        replyStatus="active"
        filters={{
          source: 'inquiry',
          workstream: 'all',
          marketplace: 'kakaobiz',
          status: 'active',
          search: '',
        }}
      />,
    )

    // Summary card shows 카카오비즈니스 진행·미답변 4건
    expect(screen.getByRole('link', { name: '카카오비즈니스 진행·미답변 4건' })).toBeInTheDocument()

    // Sub-channel badge & concise 1-line helper & safe target=_blank link
    expect(await screen.findByText(/승인 시 문자 발송봇이 해당 카카오비즈니스 채널로 발송합니다/)).toBeInTheDocument()
    expect(screen.getAllByText('[펀타스틱#대량구매 상담]').length).toBeGreaterThanOrEqual(1)
    const chatLinks = screen.getAllByRole('link', { name: /채팅방 열기/ })
    expect(chatLinks.length).toBeGreaterThanOrEqual(1)
    for (const link of chatLinks) {
      expect(link.getAttribute('href')).toBe('https://center-pf.kakao.com/_bulk/chats/4992719149184918')
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    }

    // KakaoBusiness-specific approve button
    const approveBtn = screen.getByRole('button', { name: '승인(카톡 발송 요청)' })
    fireEvent.click(approveBtn)

    await waitFor(() => {
      expect(
        screen.getByText(/승인되었습니다\. 문자 발송봇이 해당 카카오비즈니스 채널로 답변을 발송합니다/),
      ).toBeInTheDocument()
    })
  })

  it('shows friendly empty-state notice and quick view buttons when active inquiries are 0 and completed inquiries exist', () => {
    const completedOnlySummary: SummaryData = {
      totals: {
        unanswered: 0,
        queued_processing: 0,
        completed: 24,
        failed_held: 0,
        pending: 0,
        drafted: 0,
        approved: 0,
        processing: 0,
        failed: 0,
        held: 0,
        total: 24,
      },
      rows: [
        {
          marketplaceId: 'ohouse',
          marketplaceName: '오늘의집',
          counts: {
            unanswered: 0,
            queued_processing: 0,
            completed: 24,
            failed_held: 0,
            pending: 0,
            drafted: 0,
            approved: 0,
            processing: 0,
            failed: 0,
            held: 0,
            total: 24,
          },
        },
      ],
    }

    render(
      <CsWorkbench
        tickets={[]}
        stats={{ total: 24, open: 0, logistics: 0, marketplaceReply: 0, completed: 24 }}
        total={0}
        marketplaces={[{ value: 'ohouse', label: '오늘의집' }]}
        page={1}
        pageSize={15}
        basePath="/cs/inquiries"
        fixedSource="inquiry"
        title="문의"
        showBarcodeLookup={false}
        showInspectionTools={false}
        inquirySummary={completedOnlySummary}
        replyStatus="active"
        filters={{
          source: 'inquiry',
          workstream: 'all',
          marketplace: 'ohouse',
          status: 'active',
          search: '',
        }}
      />,
    )

    expect(screen.getByText(/진행 중인 문의가 없습니다/)).toBeInTheDocument()
    expect(screen.getByText(/상단의 \[등록완료\] 또는 \[완료 포함\]을 눌러주세요/)).toBeInTheDocument()

    const viewCompletedBtn = screen.getByRole('link', { name: '등록완료 24건 보기' })
    expect(viewCompletedBtn.getAttribute('href')).toBe(
      '/cs/inquiries?marketplace=ohouse&replyStatus=completed&page=1',
    )
    const viewAllBtn = screen.getByRole('link', { name: '완료 포함 전체 보기' })
    expect(viewAllBtn.getAttribute('href')).toBe(
      '/cs/inquiries?marketplace=ohouse&replyStatus=all&page=1',
    )
  })

  it('uses compact left list (340~360px) with wide right main detail pane, renders full multiline question without clamping, shows safe photo gallery with error fallback, and blocks unsafe URLs', async () => {
    const longMultilineQuestion = [
      '■ 요청 사항',
      '오늘의집 고객센터에서 접수된 파손 교환 요청 건입니다.',
      '',
      '■ 확인된 내용',
      '배송 중 상단 모서리가 파손되어 수령하셨고, 고객님께서 현장 사진을 첨부해 주셨습니다.',
      '본문 첨부 사진: https://prs.ohouse.com/apne2/any/uploads/inline-photo.webp?w=1080',
      '차단되어야 하는 위험 링크: javascript:alert(1).jpg data:image/png;base64,AAAA.png',
      '',
      '■ 회신 부탁드릴 내용',
      '재출고 가능 일정과 회수 택배사 접수 여부를 상세히 회신 부탁드립니다.',
    ].join('\n')

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            canEdit: true,
            inquiry: {
              id: 'inq-ohouse-long',
              marketplaceId: 'ohouse',
              marketplaceInquiryId: 'OH-CS-99100',
              question: longMultilineQuestion,
              images: [
                'https://prs.ohouse.com/apne2/any/uploads/raw-photo-1.jpg',
                'javascript:alert(1)',
                'data:image/png;base64,iVBORw0KGgo=',
              ],
            },
            answeredAt: null,
            draft: null,
            reply: {
              state: 'drafted',
              draftText: '안녕하세요. 파손 사진 확인 후 신속히 교환 출고 도와드리겠습니다.',
              draftVersion: 1,
              authorType: 'bot',
              authorId: null,
              needsHumanReview: false,
              reviewReason: null,
              draftUpdatedAt: '2026-12-30T02:00:00.000Z',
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
            evidence: {
              orderId: null,
              orderStatus: null,
              collectedAt: null,
              orderUpdatedAt: null,
              marketplaceOrderId: 'OH-ORD-99100',
              order: null,
              items: [],
              masterProducts: [],
              delivery: [],
              inventory: [],
            },
          }),
          { status: 200 },
        ),
      ),
    )

    const tickets: SerializableCsTicket[] = [
      {
        id: 'inq-ohouse-long',
        source: 'inquiry',
        workstream: 'cs',
        title: '고객문의',
        description: longMultilineQuestion,
        answerText: null,
        answeredAt: null,
        status: 'drafted',
        statusLabel: '초안 준비',
        type: 'callcenter',
        typeLabel: '고객문의',
        marketplaceId: 'ohouse',
        marketplaceName: '오늘의집',
        marketplaceReferenceId: 'OH-CS-99100',
        orderId: null,
        internalNo: null,
        marketplaceOrderId: 'OH-ORD-99100',
        buyerName: '가명고객',
        recipientName: null,
        productName: '원목 수납장',
        requestedAt: '2026-12-30T01:00:00.000Z',
        updatedAt: '2026-12-30T01:00:00.000Z',
        needsLogistics: false,
        needsMarketplaceReply: true,
        draftAuthorType: 'bot',
        images: [
          'https://prs.ohouse.com/apne2/any/uploads/raw-photo-1.jpg',
          'javascript:alert(1)',
          'data:image/png;base64,iVBORw0KGgo=',
        ],
      },
    ]

    render(
      <CsWorkbench
        tickets={tickets}
        stats={{ total: 1, open: 1, logistics: 0, marketplaceReply: 1, completed: 0 }}
        total={1}
        marketplaces={[{ value: 'ohouse', label: '오늘의집' }]}
        page={1}
        pageSize={15}
        basePath="/cs/inquiries"
        fixedSource="inquiry"
        title="문의"
        showBarcodeLookup={false}
        showInspectionTools={false}
        inquirySummary={SAMPLE_SUMMARY}
        replyStatus="active"
        filters={{
          source: 'inquiry',
          workstream: 'all',
          marketplace: 'ohouse',
          status: 'active',
          search: '',
        }}
      />,
    )

    // 1. Split layout: compact left (340px / 360px) + main right (minmax(0,1fr))
    const splitLayout = screen.getByTestId('inquiry-split-layout')
    expect(splitLayout.className).toContain('lg:grid-cols-[340px_minmax(0,1fr)]')
    expect(splitLayout.className).toContain('xl:grid-cols-[360px_minmax(0,1fr)]')
    expect(screen.getByTestId('inquiry-list-pane')).toBeInTheDocument()
    expect(screen.getByTestId('inquiry-detail-pane')).toBeInTheDocument()

    // 2. Full multiline inquiry question rendered verbatim with whitespace-pre-wrap & zero clamping
    const fullQuestionEl = screen.getByTestId('inquiry-full-question')
    expect(fullQuestionEl.className).toContain('whitespace-pre-wrap')
    expect(fullQuestionEl.className).toContain('break-words')
    expect(fullQuestionEl.className).not.toContain('line-clamp')
    expect(fullQuestionEl.className).not.toContain('truncate')
    expect(fullQuestionEl.className).not.toContain('max-h-')
    expect(fullQuestionEl.textContent).toBe(longMultilineQuestion)

    // 3. Draft editor textarea has generous min-h-[220px] + resize-y
    const textarea = (await screen.findByLabelText('문의 답변 초안')) as HTMLTextAreaElement
    expect(textarea.className).toContain('min-h-[220px]')
    expect(textarea.className).toContain('resize-y')

    // 4. Attachment photo gallery renders both raw_data image and inline question image, blocking javascript:/data:
    const gallery = await screen.findByTestId('inquiry-attachment-gallery')
    expect(screen.getByTestId('inquiry-attachment-count')).toHaveTextContent('2장')

    const links = gallery.querySelectorAll('a')
    expect(links).toHaveLength(2)
    expect(links[0].getAttribute('href')).toBe('https://prs.ohouse.com/apne2/any/uploads/raw-photo-1.jpg')
    expect(links[0].getAttribute('target')).toBe('_blank')
    expect(links[0].getAttribute('rel')).toBe('noopener noreferrer')
    expect(links[1].getAttribute('href')).toBe('https://prs.ohouse.com/apne2/any/uploads/inline-photo.webp?w=1080')
    expect(links[1].getAttribute('target')).toBe('_blank')
    expect(links[1].getAttribute('rel')).toBe('noopener noreferrer')
    expect(gallery.innerHTML).not.toContain('javascript:')
    expect(gallery.innerHTML).not.toContain('data:image')

    // 5. Image load failure renders safe fallback link opening original in new tab
    const firstImg = gallery.querySelector('img') as HTMLImageElement
    expect(firstImg).toBeTruthy()
    fireEvent.error(firstImg)
    expect(screen.getByText('미리보기 불가')).toBeInTheDocument()
    expect(screen.getByText('원본 새 탭 열기')).toBeInTheDocument()
  })
})
