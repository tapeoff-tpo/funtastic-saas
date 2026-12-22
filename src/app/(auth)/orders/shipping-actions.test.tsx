import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ShippingActions } from './shipping-actions'
import type { OrderRow } from './columns'

const { refreshMock, toastSuccess, toastInfo, toastError, toastWarning } = vi.hoisted(() => ({
  refreshMock: vi.fn(),
  toastSuccess: vi.fn(),
  toastInfo: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: refreshMock, push: vi.fn() }),
  useSearchParams: () => new URLSearchParams('status=new'),
}))

vi.mock('sonner', () => ({
  toast: {
    success: toastSuccess,
    info: toastInfo,
    error: toastError,
    warning: toastWarning,
  },
}))

vi.mock('./invoice-upload-dialog', () => ({ InvoiceUploadDialog: () => null }))
vi.mock('./excel-import-dialog', () => ({ ExcelImportDialog: () => null }))
vi.mock('./logistics-message-dialog', () => ({ LogisticsMessageDialog: () => null }))
vi.mock('./gift-rules-dialog', () => ({ GiftRulesDialog: () => null }))
vi.mock('./combined-actions', () => ({ bulkCombineByContactAction: vi.fn() }))
vi.mock('./actions', () => ({ forceBulkChangeStatusAction: vi.fn() }))

function makeOrder(id: string, mappingStatus: OrderRow['mappingStatus'] = 'unmapped'): OrderRow {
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
    mappingStatus,
    items: [
      {
        id: `item-${id}`,
        marketplaceItemId: `prod-${id}`,
        productName: `테스트 상품 ${id}`,
        optionText: '기본',
        quantity: 1,
        sku: mappingStatus === 'mapped' ? `SKU-${id}` : null,
      },
    ],
  }
}

describe('ShippingActions mapping toolbar on /orders', () => {
  const fetchMock = vi.fn()
  const confirmMock = vi.fn()

  beforeEach(() => {
    refreshMock.mockReset()
    toastSuccess.mockReset()
    toastInfo.mockReset()
    toastError.mockReset()
    toastWarning.mockReset()
    fetchMock.mockReset()
    confirmMock.mockReset().mockReturnValue(true)

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === '/api/shipping/templates') {
        return new Response(JSON.stringify({ templates: [] }), { status: 200 })
      }
      if (url === '/api/orders/apply-mappings') {
        return new Response(JSON.stringify({ applied: 2, failed: 0, hasMore: false }), { status: 200 })
      }
      if (url === '/api/orders/split-sets') {
        return new Response(JSON.stringify({ splitOrders: 1, createdCopies: 1 }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('confirm', confirmMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('removes 세트분리 and renders a single unified mapping button on the 신규 tab', async () => {
    const orders = [makeOrder('o1'), makeOrder('o2'), makeOrder('o3')]

    const { rerender } = render(
      <ShippingActions
        selectedOrderIds={[]}
        selectedOrders={[]}
        allOrders={orders}
        showMappingAction
        showAllMappingsAction
        showConfirmMappedAction={false}
        showSplitSetsAction={false}
      />,
    )

    // 세트분리 button must not exist in 신규 tab
    expect(screen.queryByRole('button', { name: '세트분리' })).not.toBeInTheDocument()
    // Old separate buttons must not exist
    expect(screen.queryByRole('button', { name: '전체 매핑' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^매핑(\s*\(\d+\))?$/ })).not.toBeInTheDocument()

    // 0 selected -> 전체상품 매핑하기
    const allButton = screen.getByRole('button', { name: '전체상품 매핑하기' })
    fireEvent.click(allButton)

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/orders/apply-mappings',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ scope: 'all-unmapped', cursor: null }),
        }),
      )
    })

    // 2 selected -> 선택상품 매핑 (2개)
    fetchMock.mockClear()
    rerender(
      <ShippingActions
        selectedOrderIds={['o1', 'o2']}
        selectedOrders={[orders[0], orders[1]]}
        allOrders={orders}
        showMappingAction
        showAllMappingsAction
        showConfirmMappedAction={false}
        showSplitSetsAction={false}
      />,
    )

    expect(screen.queryByRole('button', { name: '전체상품 매핑하기' })).not.toBeInTheDocument()
    const selectedButton = screen.getByRole('button', { name: '선택상품 매핑 (2개)' })
    fireEvent.click(selectedButton)

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/orders/apply-mappings',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ orderIds: ['o1', 'o2'] }),
        }),
      )
    })

    // 1 selected -> 실시간 반영 선택상품 매핑 (1개)
    rerender(
      <ShippingActions
        selectedOrderIds={['o3']}
        selectedOrders={[orders[2]]}
        allOrders={orders}
        showMappingAction
        showAllMappingsAction
        showConfirmMappedAction={false}
        showSplitSetsAction={false}
      />,
    )
    expect(screen.getByRole('button', { name: '선택상품 매핑 (1개)' })).toBeInTheDocument()
  })

  it('keeps 세트분리 and existing mapping actions on the 매핑 완료 tab', async () => {
    const mappedOrders = [makeOrder('m1', 'mapped')]

    render(
      <ShippingActions
        selectedOrderIds={['m1']}
        selectedOrders={mappedOrders}
        allOrders={mappedOrders}
        showMappingAction
        showAllMappingsAction={false}
        showConfirmMappedAction
        showSplitSetsAction
      />,
    )

    expect(screen.getByRole('button', { name: '매핑 (1)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '전체 확인 완료' })).toBeInTheDocument()

    const splitBtn = screen.getByRole('button', { name: '세트분리' })
    expect(splitBtn).toBeEnabled()
    fireEvent.click(splitBtn)

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/orders/split-sets',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ orderIds: ['m1'] }),
        }),
      )
    })
  })
})
