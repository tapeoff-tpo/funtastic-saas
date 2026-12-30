import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getWorkspaceUserId: vi.fn(),
  getUserMenuAccess: vi.fn(),
  getInquiryWorkbenchData: vi.fn(),
  getInquiryDetail: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}))
vi.mock('@/lib/auth/current-user', () => ({
  getCurrentUser: mocks.getCurrentUser,
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: mocks.getWorkspaceUserId,
}))
vi.mock('@/lib/auth/menu-access', () => ({
  getUserMenuAccess: mocks.getUserMenuAccess,
}))
vi.mock('@/lib/cs/manual-registration-config', () => ({
  isManualCsRegistrationPaused: () => false,
}))
vi.mock('@/lib/cs/inquiry-workbench-queries', () => ({
  getInquiryWorkbenchData: mocks.getInquiryWorkbenchData,
}))
vi.mock('@/app/api/cs/inquiries/[id]/route', () => ({
  GET: mocks.getInquiryDetail,
}))
vi.mock('@/components/cs/cs-collect-panel', () => ({
  CsCollectPanel: ({ buttonLabel }: { buttonLabel: string }) => <div>{buttonLabel}</div>,
}))
vi.mock('@/components/cs/manual-registration', () => ({
  ManualRegistration: () => <div>manual-registration-panel</div>,
}))
vi.mock('@/components/cs/bot-batch-ingest-panel', () => ({
  BotBatchIngestPanel: ({ title }: { title: string }) => <div>{title}</div>,
}))
vi.mock('../cs-workbench', () => ({
  CsWorkbench: ({
    title,
    replyStatus,
    pageSize,
    initialInquiryDraft,
  }: {
    title: string
    replyStatus?: string
    pageSize?: number
    initialInquiryDraft?: { inquiryId: string } | null
  }) => (
    <div data-testid="cs-workbench" data-page-size={String(pageSize ?? '')}>
      {title}:{replyStatus ?? ''}:{initialInquiryDraft?.inquiryId ?? 'none'}
    </div>
  ),
}))

import CsInquiriesPage from './page'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('/cs/inquiries page top cleanup & preserved panels', () => {
  it('removes the top guidance banner completely and preserves collection/registration panels and workbench', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: '00000000-0000-4000-8000-000000000010',
      mustChangePassword: false,
    })
    mocks.getWorkspaceUserId.mockResolvedValue('00000000-0000-4000-8000-000000000001')
    mocks.getUserMenuAccess.mockResolvedValue({
      superAdmin: true,
      allowedMenus: null,
    })
    mocks.getInquiryWorkbenchData.mockResolvedValue({
      tickets: [
        {
          id: 'inq-1',
          source: 'inquiry',
          workstream: 'cs',
          title: '상품문의',
          description: '가명 문의',
          answerText: null,
          answeredAt: null,
          status: 'pending',
          statusLabel: '미답변',
          type: 'product',
          typeLabel: '상품문의',
          marketplaceId: 'ohouse',
          marketplaceName: '오늘의집',
          marketplaceReferenceId: 'REF-1',
          orderId: null,
          internalNo: null,
          marketplaceOrderId: null,
          buyerName: null,
          recipientName: null,
          productName: null,
          requestedAt: new Date('2026-12-29T01:00:00Z'),
          updatedAt: new Date('2026-12-29T01:00:00Z'),
          needsLogistics: false,
          needsMarketplaceReply: true,
        },
      ],
      stats: { total: 1, open: 1, logistics: 0, marketplaceReply: 1, completed: 0 },
      summary: {
        rows: [],
        totals: {
          unanswered: 1,
          queued_processing: 0,
          completed: 0,
          failed_held: 0,
          pending: 1,
          drafted: 0,
          approved: 0,
          processing: 0,
          failed: 0,
          held: 0,
          total: 1,
        },
      },
      total: 1,
      marketplaces: [{ value: 'ohouse', label: '오늘의집' }],
      normalizedReplyStatus: 'unanswered',
    })
    mocks.getInquiryDetail.mockResolvedValue(
      new Response(
        JSON.stringify({
          canEdit: true,
          answeredAt: null,
          draft: null,
          reply: {
            state: 'pending',
            draftText: '',
            draftVersion: 0,
            authorType: 'manual',
            authorId: null,
            botDraftBy: null,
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
            externalAnsweredAt: null,
            marketplaceReceiptId: null,
            workerId: null,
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
      ),
    )

    const element = await CsInquiriesPage({
      searchParams: Promise.resolve({ replyStatus: 'unanswered' }),
    })
    const { container } = render(element)

    const fullText = container.textContent ?? ''
    expect(fullText).not.toContain('문의 수집 →')
    expect(fullText).not.toContain('과거 답변')
    expect(fullText).not.toContain('미구현')
    expect(fullText).not.toContain('비활성')
    expect(fullText).not.toContain('Phase 1')

    expect(screen.getByText('API 문의 수집')).toBeInTheDocument()
    expect(screen.getByText('RPA 문의 수집')).toBeInTheDocument()
    expect(screen.getByText('manual-registration-panel')).toBeInTheDocument()
    expect(screen.getByText('문의 JSON / CSV 일괄 안전 등록')).toBeInTheDocument()
    expect(screen.getByTestId('cs-workbench')).toHaveTextContent('문의:unanswered:inq-1')
    expect(screen.getByTestId('cs-workbench')).toHaveAttribute('data-page-size', '15')
    expect(mocks.getInquiryWorkbenchData).toHaveBeenCalledWith(
      '00000000-0000-4000-8000-000000000001',
      expect.objectContaining({ pageSize: 15 }),
    )
  })

  it('passes valid pageSize (25 or 50) from searchParams and falls back to 15 on invalid values', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: '00000000-0000-4000-8000-000000000010',
      mustChangePassword: false,
    })
    mocks.getWorkspaceUserId.mockResolvedValue('00000000-0000-4000-8000-000000000001')
    mocks.getUserMenuAccess.mockResolvedValue({
      superAdmin: true,
      allowedMenus: null,
    })
    mocks.getInquiryWorkbenchData.mockResolvedValue({
      tickets: [],
      stats: { total: 0, open: 0, logistics: 0, marketplaceReply: 0, completed: 0 },
      summary: {
        rows: [],
        totals: {
          unanswered: 0,
          queued_processing: 0,
          completed: 0,
          failed_held: 0,
          pending: 0,
          drafted: 0,
          approved: 0,
          processing: 0,
          failed: 0,
          held: 0,
          total: 0,
        },
      },
      total: 0,
      marketplaces: [],
      normalizedReplyStatus: 'active',
    })

    const el50 = await CsInquiriesPage({
      searchParams: Promise.resolve({ pageSize: '50' }),
    })
    render(el50)
    expect(screen.getByTestId('cs-workbench')).toHaveAttribute('data-page-size', '50')
    expect(mocks.getInquiryWorkbenchData).toHaveBeenLastCalledWith(
      '00000000-0000-4000-8000-000000000001',
      expect.objectContaining({ pageSize: 50 }),
    )

    cleanup()

    const elInvalid = await CsInquiriesPage({
      searchParams: Promise.resolve({ pageSize: '999' }),
    })
    render(elInvalid)
    expect(screen.getByTestId('cs-workbench')).toHaveAttribute('data-page-size', '15')
    expect(mocks.getInquiryWorkbenchData).toHaveBeenLastCalledWith(
      '00000000-0000-4000-8000-000000000001',
      expect.objectContaining({ pageSize: 15 }),
    )
  })
})
