import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CsWorkbench, type SerializableCsTicket } from '@/app/(auth)/cs/cs-workbench'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}))

vi.mock('@/components/cs/inquiry-draft', () => ({
  InquiryDraft: () => <div data-testid="mock-inquiry-draft" />,
}))

vi.mock('@/components/cs/cs-order-detail-modal', () => ({
  CsOrderDetailModal: () => null,
}))

vi.mock('@/components/cs/claim-inspection-panel', () => ({
  ClaimInspectionPanel: () => null,
}))

describe('/cs/inquiries detail header [원본 문의 열기] link', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders [원본 문의 열기] with target=_blank rel=noopener noreferrer using smart fallback when sourceUrl is empty', () => {
    const tickets: SerializableCsTicket[] = [
      {
        id: 'inq-ownerclan-1',
        source: 'inquiry',
        workstream: 'cs',
        title: '온라인문의',
        description: '배송 언제 되나요?',
        answerText: null,
        answeredAt: null,
        status: 'pending',
        statusLabel: '미답변',
        type: 'online',
        typeLabel: '온라인문의',
        marketplaceId: 'ownerclan',
        marketplaceName: '오너클랜',
        marketplaceReferenceId: 'ownerclan-13243',
        orderId: null,
        internalNo: null,
        marketplaceOrderId: null,
        buyerName: '홍길동',
        recipientName: null,
        productName: null,
        requestedAt: '2026-12-31T00:00:00.000Z',
        updatedAt: '2026-12-31T00:00:00.000Z',
        needsLogistics: false,
        needsMarketplaceReply: true,
        sourceUrl: null,
      },
    ]

    render(
      <CsWorkbench
        tickets={tickets}
        stats={{ total: 1, open: 1, logistics: 0, marketplaceReply: 1, completed: 0 }}
        total={1}
        marketplaces={[{ value: 'ownerclan', label: '오너클랜' }]}
        page={1}
        pageSize={25}
        basePath="/cs/inquiries"
        fixedSource="inquiry"
        title="문의"
        showBarcodeLookup={false}
        showInspectionTools={false}
        filters={{
          source: 'inquiry',
          workstream: 'all',
          marketplace: '',
          status: 'active',
          search: '',
        }}
      />,
    )

    const link = screen.getByTestId('inquiry-origin-link')
    expect(link).toHaveTextContent('원본 문의 열기')
    expect(link).toHaveTextContent('ownerclan.com')
    expect(link.getAttribute('href')).toBe(
      'https://www.ownerclan.com/vender/shop_counsel_view.php?num=13243',
    )
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('never renders unsafe javascript: href even if injected into sourceUrl', () => {
    const tickets: SerializableCsTicket[] = [
      {
        id: 'inq-unknown-xss',
        source: 'inquiry',
        workstream: 'cs',
        title: '온라인문의',
        description: '테스트',
        answerText: null,
        answeredAt: null,
        status: 'pending',
        statusLabel: '미답변',
        type: 'online',
        typeLabel: '온라인문의',
        marketplaceId: 'unknown-custom-mall',
        marketplaceName: '미등록몰',
        marketplaceReferenceId: 'custom-1',
        orderId: null,
        internalNo: null,
        marketplaceOrderId: null,
        buyerName: null,
        recipientName: null,
        productName: null,
        requestedAt: '2026-12-31T00:00:00.000Z',
        updatedAt: '2026-12-31T00:00:00.000Z',
        needsLogistics: false,
        needsMarketplaceReply: true,
        sourceUrl: 'javascript:alert(1)',
      },
    ]

    render(
      <CsWorkbench
        tickets={tickets}
        stats={{ total: 1, open: 1, logistics: 0, marketplaceReply: 1, completed: 0 }}
        total={1}
        marketplaces={[{ value: 'unknown-custom-mall', label: '미등록몰' }]}
        page={1}
        pageSize={25}
        basePath="/cs/inquiries"
        fixedSource="inquiry"
        title="문의"
        showBarcodeLookup={false}
        showInspectionTools={false}
        filters={{
          source: 'inquiry',
          workstream: 'all',
          marketplace: '',
          status: 'active',
          search: '',
        }}
      />,
    )

    expect(screen.queryByTestId('inquiry-origin-link')).not.toBeInTheDocument()
  })
})
