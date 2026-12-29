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
    pending: 3,
    in_progress: 2,
    drafted: 1,
    approved: 1,
    processing: 0,
    completed: 4,
    failed_held: 1,
    failed: 0,
    held: 1,
    total: 10,
  },
  rows: [
    {
      marketplaceId: 'ohouse',
      marketplaceName: '오늘의집',
      counts: {
        pending: 3,
        in_progress: 2,
        drafted: 1,
        approved: 1,
        processing: 0,
        completed: 1,
        failed_held: 0,
        failed: 0,
        held: 0,
        total: 6,
      },
    },
    {
      marketplaceId: 'coupang',
      marketplaceName: '쿠팡',
      counts: {
        pending: 0,
        in_progress: 0,
        drafted: 0,
        approved: 0,
        processing: 0,
        completed: 3,
        failed_held: 1,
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

describe('InquiryMarketplaceSummary UI', () => {
  it('renders total row, marketplace rows, clickable 0-count cells, active state, and reset link', () => {
    render(
      <InquiryMarketplaceSummary
        summary={SAMPLE_SUMMARY}
        basePath="/cs/inquiries"
        selectedMarketplace="ohouse"
        selectedReplyStatus="processing"
        search="배송"
        workstream="all"
        hasActiveFilters={true}
      />,
    )

    const zeroActiveCell = screen.getByRole('link', { name: '오늘의집 처리중 0건' })
    expect(zeroActiveCell.getAttribute('aria-current')).toBe('true')
    expect(zeroActiveCell.getAttribute('href')).toBe(
      '/cs/inquiries?marketplace=ohouse&replyStatus=processing&search=%EB%B0%B0%EC%86%A1&page=1',
    )

    const coupangFailedHeldCell = screen.getByRole('link', { name: '쿠팡 실패/보류 1건' })
    expect(coupangFailedHeldCell.getAttribute('href')).toBe(
      '/cs/inquiries?marketplace=coupang&replyStatus=failed_held&search=%EB%B0%B0%EC%86%A1&page=1',
    )

    const resetLink = screen.getByRole('link', { name: /전체 초기화/ })
    expect(resetLink.getAttribute('href')).toBe('/cs/inquiries')
  })
})

describe('InquiryDraft & CsWorkbench Phase 1 UI', () => {
  it('supports draft save, approval snapshot lock, pre-claim cancel, and 409 conflict diff display', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') {
        return new Response(
          JSON.stringify({
            canEdit: true,
            answeredAt: null,
            draft: null,
            reply: {
              state: 'drafted',
              draftText: '봇 초안: 안내드립니다.',
              draftVersion: 1,
              authorType: 'bot',
              authorId: null,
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
              botDispatchEnabled: false,
            },
            events: [],
            evidence: {
              orderId: null,
              orderStatus: null,
              collectedAt: null,
              orderUpdatedAt: null,
              marketplaceOrderId: null,
              items: [],
              masterProducts: [],
              delivery: [],
              history: [],
            },
          }),
          { status: 200 },
        )
      }

      const body = JSON.parse(String(init.body))
      if (body.action === 'save' && body.text === '충돌 테스트 본문') {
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

      if (body.action === 'save') {
        return new Response(
          JSON.stringify({
            reply: {
              state: 'drafted',
              draftText: body.text,
              draftVersion: 2,
              authorType: 'manual',
              authorId: 'staff-1',
              draftUpdatedAt: '2026-12-28T02:00:00.000Z',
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
              botDispatchEnabled: false,
            },
            events: [],
          }),
          { status: 200 },
        )
      }

      if (body.action === 'approve') {
        return new Response(
          JSON.stringify({
            reply: {
              state: 'approved',
              draftText: body.text,
              draftVersion: 3,
              authorType: 'manual',
              authorId: 'staff-1',
              draftUpdatedAt: '2026-12-28T02:00:00.000Z',
              approvedText: body.text,
              approvedVersion: 3,
              approvedRevision: 'rev-33334444',
              approvedBy: 'staff-1',
              approvedAt: '2026-12-28T02:05:00.000Z',
              holdReason: null,
              completionSource: null,
              completedAt: null,
              claimed: false,
              lastErrorCode: null,
              lastErrorSummary: null,
              botDispatchEnabled: false,
            },
            events: [
              {
                id: 'ev-1',
                eventType: 'approved',
                fromState: 'drafted',
                toState: 'approved',
                actorType: 'staff',
                actorId: 'staff-1',
                draftVersion: 3,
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
    render(<InquiryDraft id="inq-1" onDirtyChange={dirtySpy} />)

    const textarea = (await screen.findByLabelText('문의 답변 초안')) as HTMLTextAreaElement
    expect(textarea.value).toBe('봇 초안: 안내드립니다.')
    expect(screen.getByText(/출처: 봇 초안/)).toBeInTheDocument()
    expect(screen.getByText(/외부 판매처 자동 등록 및 답변봇 발송은 현재/)).toBeInTheDocument()

    // Trigger 409 conflict and verify comparison panel renders
    fireEvent.change(textarea, { target: { value: '충돌 테스트 본문' } })
    expect(dirtySpy).toHaveBeenLastCalledWith(true)
    fireEvent.click(screen.getByRole('button', { name: '임시 저장' }))

    await waitFor(() => {
      expect(screen.getByText(/버전 충돌 감지/)).toBeInTheDocument()
      expect(screen.getByText('다른 담당자가 먼저 저장한 최신 본문')).toBeInTheDocument()
    })

    // Save edited manual draft -> approve -> verify readOnly lock & cancel button
    fireEvent.change(textarea, { target: { value: '수기 수정 완료 답변입니다.' } })
    fireEvent.click(screen.getByRole('button', { name: '임시 저장' }))

    await waitFor(() => {
      expect(screen.getByText('v2')).toBeInTheDocument()
    })

    fireEvent.click(screen.getByRole('button', { name: '승인 / 등록 요청' }))

    await waitFor(() => {
      expect(textarea.readOnly).toBe(true)
      expect(screen.getByRole('button', { name: '승인 취소 (수정 전환)' })).toBeInTheDocument()
    })
  })

  it('keeps processing and completed inquiries read-only and warns on dirty row switch in CsWorkbench', async () => {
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
              state: isLocked ? 'processing' : 'pending',
              draftText: isLocked ? '처리중 잠금 본문' : '',
              draftVersion: isLocked ? 2 : 0,
              authorType: 'manual',
              authorId: null,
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
              botDispatchEnabled: false,
            },
            events: [],
            evidence: {
              orderId: null,
              orderStatus: null,
              collectedAt: null,
              orderUpdatedAt: null,
              marketplaceOrderId: null,
              items: [],
              masterProducts: [],
              delivery: [],
              history: [],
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
        description: '원문 질문 A (읽기 전용 확인)',
        answerText: null,
        answeredAt: null,
        status: 'pending',
        statusLabel: '미답변',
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
        replyStatus=""
        filters={{
          source: 'inquiry',
          workstream: 'all',
          marketplace: '',
          status: '',
          search: '',
        }}
      />,
    )

    expect(screen.getByText('문의 원문 (읽기 전용 보존)')).toBeInTheDocument()
    const textarea = (await screen.findByLabelText('문의 답변 초안')) as HTMLTextAreaElement
    expect(textarea.readOnly).toBe(false)

    // Type unsaved draft and click second row -> confirm returns false, stays on first row!
    fireEvent.change(textarea, { target: { value: '미저장 작성 중...' } })
    fireEvent.click(screen.getByText('가명상품2'))
    expect(confirmSpy).toHaveBeenCalled()
    expect(screen.getByText('가명고객1')).toBeInTheDocument()

    // Allow navigation -> switches to processing inquiry, editor is locked read-only!
    confirmSpy.mockReturnValue(true)
    fireEvent.click(screen.getByText('가명상품2'))
    expect(await screen.findByText('가명고객2')).toBeInTheDocument()
    const lockedTextarea = (await screen.findByDisplayValue('처리중 잠금 본문')) as HTMLTextAreaElement
    expect(lockedTextarea.readOnly).toBe(true)
    expect(screen.queryByRole('button', { name: '임시 저장' })).toBeNull()
  })
})
