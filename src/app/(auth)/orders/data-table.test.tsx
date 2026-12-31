import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DataTable } from './data-table'
import type { OrderRow } from './columns'

const mockRouter = { refresh: vi.fn(), push: vi.fn() }
const mockSearchParams = new URLSearchParams('status=new')
const mockSetQuery = vi.fn()
const mockEmptyColumnSizing = {}
const mockSetColumnSizing = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  usePathname: () => '/orders',
  useSearchParams: () => mockSearchParams,
}))

vi.mock('nuqs', () => ({
  useQueryState: () => [1, mockSetQuery],
  parseAsInteger: {
    withDefault: () => ({
      withOptions: () => ({}),
    }),
  },
}))

vi.mock('@/lib/hooks/use-column-sizing', () => ({
  useColumnSizing: () => [mockEmptyColumnSizing, mockSetColumnSizing],
}))

vi.mock('./actions', () => ({
  bulkDeleteOrdersAction: vi.fn(),
  changeStatusAction: vi.fn(),
  bulkChangeStatusAction: vi.fn(),
  forceBulkChangeStatusAction: vi.fn(),
  forceBulkHoldOrdersAction: vi.fn(),
  forceBulkReleaseOrdersAction: vi.fn(),
  shipCurrentOrdersBatchAction: vi.fn(),
  bulkUploadInvoiceAction: vi.fn(),
  unlockOrderSnapshotsAction: vi.fn(),
}))

vi.mock('./shipping-actions', () => ({
  ShippingActions: () => (
    <div data-testid="mock-shipping-actions">
      <button type="button">주요 액션</button>
    </div>
  ),
}))

vi.mock('./order-detail-dialog', () => ({
  OrderDetailDialog: () => null,
}))

function makeOrder(id: string): OrderRow {
  return {
    id,
    internalNo: `INT-${id}`,
    marketplaceId: 'smartstore',
    marketplaceName: '스마트스토어',
    orderSourceType: 'saas',
    connectionId: 'conn-1',
    marketplaceOrderId: `MKT-${id}`,
    marketplaceStatus: 'PAYED',
    marketplaceCollectionStatus: null,
    buyerName: '테스터',
    buyerPhone: '010-0000-0000',
    recipientName: '테스터',
    recipientPhone: '010-0000-0000',
    status: 'new',
    orderedAt: new Date('2026-12-20T00:00:00Z'),
    collectedAt: new Date('2026-12-20T00:05:00Z'),
    totalAmount: '10000',
    isHeld: false,
    holdReason: null,
    claimType: null,
    claimStatus: null,
    invoiceStatus: null,
    trackingNumber: null,
    mappingStatus: 'unmapped',
    items: [
      {
        id: `item-${id}`,
        marketplaceItemId: `prod-${id}`,
        productName: `테스트 상품 ${id}`,
        optionText: '기본',
        quantity: 1,
        sku: null,
      },
    ],
  }
}

describe('DataTable orders toolbar layout', () => {
  it('separates primary actions on the left and right-aligns secondary actions from 전체 출고완료 onward', () => {
    render(
      <DataTable
        data={[makeOrder('o1')]}
        total={1}
        page={1}
        pageSize={25}
      />,
    )

    const toolbar = screen.getByTestId('orders-toolbar')
    const primary = screen.getByTestId('orders-toolbar-primary')
    const secondary = screen.getByTestId('orders-toolbar-secondary')

    expect(toolbar.className).toContain('lg:flex-row')
    expect(toolbar.className).toContain('lg:justify-between')
    expect(toolbar.className).toContain('lg:items-start')

    expect(within(primary).getByTestId('mock-shipping-actions')).toBeInTheDocument()
    expect(within(primary).queryByRole('button', { name: '전체 출고완료' })).not.toBeInTheDocument()

    expect(secondary.className).toContain('sm:flex-wrap')
    expect(secondary.className).toContain('sm:justify-end')
    expect(secondary.className).toContain('lg:ml-auto')
    expect(secondary.className).toContain('xl:min-w-[484px]')

    const expectedButtons = [
      '전체 출고완료',
      '주문 삭제',
      '열 표시',
      '주문상태변경',
      '송장 수기등록',
    ]
    for (const label of expectedButtons) {
      const btn = within(secondary).getByRole('button', { name: label })
      expect(btn).toBeInTheDocument()
      expect(btn.className).toContain('whitespace-nowrap')
    }

    // Page size selector stays inside the right-aligned secondary group without splitting it with sm:ml-auto
    const pageSizeText = within(secondary).getByText('페이지당')
    const pageSizeContainer = pageSizeText.parentElement
    expect(pageSizeContainer).not.toBeNull()
    expect(pageSizeContainer?.className).toContain('justify-end')
    expect(pageSizeContainer?.className).toContain('items-center')
    expect(pageSizeContainer?.className).toContain('col-span-2')
    expect(within(pageSizeContainer as HTMLElement).getByText('총 1건')).toBeInTheDocument()
    expect(pageSizeContainer?.className).not.toContain('sm:ml-auto')
  })

  it('keeps page size selection and page navigation functional', () => {
    mockSetQuery.mockClear()
    render(<DataTable data={[makeOrder('o1')]} total={100} page={1} pageSize={25} />)

    fireEvent.change(screen.getByRole('combobox'), { target: { value: '50' } })
    expect(mockSetQuery).toHaveBeenCalledWith(50)
    expect(mockSetQuery).toHaveBeenCalledWith(1)

    mockSetQuery.mockClear()
    fireEvent.click(screen.getByRole('button', { name: '2' }))
    expect(mockSetQuery).toHaveBeenCalledWith(2)
  })
})
