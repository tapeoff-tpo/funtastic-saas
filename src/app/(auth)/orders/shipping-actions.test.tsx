import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ShippingActions, formatExportButtonLabel } from './shipping-actions'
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
        return new Response(
          JSON.stringify({
            templates: [
              { id: 'tpl-cj', name: 'CJ대한통운 발주서 양식', carrierId: 'cj' },
              { id: 'tpl-kd', name: '경동택배 발주서 양식', carrierId: 'kd' },
            ],
          }),
          { status: 200 },
        )
      }
      if (url.startsWith('/api/shipping/export')) {
        return new Response(new Blob(['excel']), { status: 200 })
      }
      if (url === '/api/orders/apply-mappings') {
        return new Response(JSON.stringify({ applied: 2, failed: 0, hasMore: false }), { status: 200 })
      }
      if (url === '/api/orders/split-sets') {
        return new Response(JSON.stringify({ splitOrders: 1, createdCopies: 1 }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    window.localStorage.clear()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('confirm', confirmMock)
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:mock-excel'),
      revokeObjectURL: vi.fn(),
    })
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

    // 세트분리 & post-mapping buttons from 확정 onward must not exist in 신규 tab
    expect(screen.queryByRole('button', { name: '세트분리' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^확정/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '사은품세팅' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '사은품 규칙 설정' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /발주서 다운로드|엑셀 다운로드/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '다운로드 양식 변경' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '엑셀양식등록' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '물류메세지 등록' })).not.toBeInTheDocument()
    // Old separate buttons must not exist
    expect(screen.queryByRole('button', { name: '전체 매핑' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^매핑(\s*\(\d+\))?$/ })).not.toBeInTheDocument()

    // 0 selected -> 전체상품 매핑하기 & 전체 재고매핑하기 & 매핑관리 & 매핑해제
    const allButton = screen.getByRole('button', { name: '전체상품 매핑하기' })
    expect(screen.getByRole('button', { name: '전체 재고매핑하기' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '매핑관리' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '매핑해제' })).toBeInTheDocument()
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

    // Clicking 전체 재고매핑하기 opens dialog with all 3 orders' targets
    fireEvent.click(screen.getByRole('button', { name: '전체 재고매핑하기' }))
    expect(screen.getByText('신규 주문 재고매핑')).toBeInTheDocument()
    expect(screen.getByText('미매핑 상품 (3건)')).toBeInTheDocument()
    expect(screen.getByText('테스트 상품 o1')).toBeInTheDocument()
    expect(screen.getByText('테스트 상품 o2')).toBeInTheDocument()
    expect(screen.getByText('테스트 상품 o3')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))

    // 2 selected -> 선택상품 매핑 (2개) & 선택 재고매핑 (2개)
    fetchMock.mockClear()
    rerender(
      <ShippingActions
        selectedOrderIds={['o1', 'o2']}
        selectedOrders={[orders[0], orders[1]]}
        allOrders={orders}
        showMappingAction
        showAllMappingsAction
        showConfirmMappedAction={false}
        showInventoryMappingAction
        showMappingManagementLink
        showSplitSetsAction={false}
      />,
    )

    expect(screen.queryByRole('button', { name: '전체상품 매핑하기' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '전체 재고매핑하기' })).not.toBeInTheDocument()
    const selectedButton = screen.getByRole('button', { name: '선택상품 매핑 (2개)' })
    const selectedStockBtn = screen.getByRole('button', { name: '선택 재고매핑 (2개)' })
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

    // Clicking 선택 재고매핑 (2개) opens dialog with ONLY the 2 selected orders' targets
    fireEvent.click(selectedStockBtn)
    expect(screen.getByText('선택 주문 미매핑 상품 (2건)')).toBeInTheDocument()
    expect(screen.getByText('테스트 상품 o1')).toBeInTheDocument()
    expect(screen.getByText('테스트 상품 o2')).toBeInTheDocument()
    expect(screen.queryByText('테스트 상품 o3')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))

    // 1 selected -> 실시간 반영 선택상품 매핑 (1개) & 선택 재고매핑 (1개)
    rerender(
      <ShippingActions
        selectedOrderIds={['o3']}
        selectedOrders={[orders[2]]}
        allOrders={orders}
        showMappingAction
        showAllMappingsAction
        showConfirmMappedAction={false}
        showInventoryMappingAction
        showMappingManagementLink
        showSplitSetsAction={false}
      />,
    )
    expect(screen.getByRole('button', { name: '선택상품 매핑 (1개)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '선택 재고매핑 (1개)' })).toBeInTheDocument()
  })

  it('shortens CJ order form download label on tabs that show export while preserving dropdown options and export behavior', async () => {
    expect(formatExportButtonLabel('CJ대한통운 발주서 양식', 'filtered', 0)).toBe('CJ 발주서 다운로드 · 전체')
    expect(formatExportButtonLabel('CJ대한통운 발주서 양식', 'selected', 0)).toBe('CJ 발주서 다운로드 · 선택')
    expect(formatExportButtonLabel('CJ대한통운 발주서 양식', 'selected', 2)).toBe('CJ 발주서 다운로드 · 선택 (2건)')

    const orders = [makeOrder('o1', 'mapped'), makeOrder('o2', 'mapped')]
    const { rerender } = render(
      <ShippingActions
        selectedOrderIds={[]}
        selectedOrders={[]}
        allOrders={orders}
        showMappingAction={false}
        showAllMappingsAction={false}
        showConfirmMappedAction={false}
        hidePostMappingActions={false}
        showSplitSetsAction={false}
      />,
    )

    const exportBtn = await screen.findByRole('button', { name: 'CJ 발주서 다운로드 · 전체' })
    expect(exportBtn).toBeInTheDocument()
    expect(exportBtn).toHaveAttribute('title', '양식: CJ대한통운 발주서 양식 — 검색된 전체자료')

    // Dropdown still lists full template names and scope options without duplicating 발주서 양식등록
    expect(screen.getByRole('link', { name: '엑셀양식등록' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '물류메세지 등록' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '다운로드 양식 변경' }))
    expect(screen.getByText('CJ대한통운 발주서 양식')).toBeInTheDocument()
    expect(screen.getByText('경동택배 발주서 양식')).toBeInTheDocument()
    expect(screen.getByText('검색된 전체자료')).toBeInTheDocument()
    expect(screen.getByText('선택자료')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '발주서 양식등록' })).not.toBeInTheDocument()

    // Switch scope to selected and verify compact label updates with selection count
    fireEvent.click(screen.getByText('선택자료'))
    expect(screen.getByRole('button', { name: 'CJ 발주서 다운로드 · 선택' })).toBeInTheDocument()

    rerender(
      <ShippingActions
        selectedOrderIds={['o1', 'o2']}
        selectedOrders={orders}
        allOrders={orders}
        showMappingAction={false}
        showAllMappingsAction={false}
        showConfirmMappedAction={false}
        hidePostMappingActions={false}
        showSplitSetsAction={false}
      />,
    )

    const selectedExportBtn = screen.getByRole('button', { name: 'CJ 발주서 다운로드 · 선택 (2건)' })
    fireEvent.click(selectedExportBtn)

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/shipping/export',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            orderIds: ['o1', 'o2'],
            type: 'carrier',
            templateId: 'tpl-cj',
          }),
        }),
      )
    })
  })

  it('cleans up mapping-done toolbar: hides 물류메세지/선택 다운로드/외부 엑셀양식등록 and moves 발주서 양식등록 into dropdown', async () => {
    // Even if another tab persisted selected scope in localStorage, mapping-done must stay on 전체
    window.localStorage.setItem('orders.export.scope', 'selected')
    const mappedOrders = [makeOrder('m1', 'mapped'), makeOrder('m2', 'mapped')]

    const { rerender } = render(
      <ShippingActions
        selectedOrderIds={[]}
        selectedOrders={[]}
        allOrders={mappedOrders}
        showMappingAction
        showAllMappingsAction={false}
        showConfirmMappedAction={false}
        showInventoryMappingAction={false}
        showMappingManagementLink={false}
        showSplitSetsAction
        showLogisticsMessageAction={false}
        allowSelectedExport={false}
        templateRegistrationInDropdown
      />,
    )

    // Unnecessary buttons must not exist on 매핑 완료 tab
    expect(screen.queryByRole('button', { name: /전체상품 매핑|선택상품 매핑|^매핑(\s*\(\d+\))?$/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /전체\s*확인\s*완료/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /재고매핑/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '매핑관리' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '물류메세지 등록' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '엑셀양식등록' })).not.toBeInTheDocument()

    // With 0 selected -> always CJ 발주서 다운로드 · 전체
    expect(await screen.findByRole('button', { name: 'CJ 발주서 다운로드 · 전체' })).toBeInTheDocument()

    // With N selected -> still CJ 발주서 다운로드 · 전체 (never switches to 선택)
    rerender(
      <ShippingActions
        selectedOrderIds={['m1', 'm2']}
        selectedOrders={mappedOrders}
        allOrders={mappedOrders}
        showMappingAction
        showAllMappingsAction={false}
        showConfirmMappedAction={false}
        showInventoryMappingAction={false}
        showMappingManagementLink={false}
        showSplitSetsAction
        showLogisticsMessageAction={false}
        allowSelectedExport={false}
        templateRegistrationInDropdown
      />,
    )

    expect(screen.getByRole('button', { name: '매핑해제 (2)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '확정 (2)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '사은품세팅' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '사은품 규칙 설정' })).toBeInTheDocument()
    const exportBtn = screen.getByRole('button', { name: 'CJ 발주서 다운로드 · 전체' })
    expect(exportBtn).toBeInTheDocument()
    expect(exportBtn).toHaveAttribute('title', '양식: CJ대한통운 발주서 양식 — 검색된 전체자료')
    expect(screen.queryByRole('button', { name: /선택/ })).not.toBeInTheDocument()

    // Clicking export on 매핑 완료 always downloads filtered scope even with rows selected
    fireEvent.click(exportBtn)
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/shipping/export?scope=filtered'),
        undefined,
      )
    })

    // Dropdown hides scope picker (선택자료) and exposes 발주서 양식등록 link
    fireEvent.click(screen.getByRole('button', { name: '다운로드 양식 변경' }))
    expect(screen.queryByText('다운로드 자료 선택')).not.toBeInTheDocument()
    expect(screen.queryByText('선택자료')).not.toBeInTheDocument()
    expect(screen.getByText('CJ대한통운 발주서 양식')).toBeInTheDocument()
    const registerLink = screen.getByRole('link', { name: '발주서 양식등록' })
    expect(registerLink).toHaveAttribute('href', '/shipping/templates')
    expect(registerLink).toHaveAttribute('target', '_blank')
    fireEvent.click(registerLink)
    expect(screen.queryByRole('link', { name: '발주서 양식등록' })).not.toBeInTheDocument()

    const splitBtn = screen.getByRole('button', { name: '세트분리' })
    expect(splitBtn).toBeEnabled()
    fireEvent.click(splitBtn)

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/orders/split-sets',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ orderIds: ['m1', 'm2'] }),
        }),
      )
    })
  })
})
