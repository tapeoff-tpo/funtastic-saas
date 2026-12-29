import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table'
import { ShippingActions } from './shipping-actions'
import { columns, type OrderRow } from './columns'
import { OrderDetailDialog } from './order-detail-dialog'
import { OrderFilters } from './filters'
import { GiftRulesDialog } from './gift-rules-dialog'

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn(),
  setQueryStates: vi.fn(),
  queryStates: {
    status: 'new',
    mapping: null as string | null,
    scan: null as string | null,
    scanResult: null as string | null,
    orderSource: null as string | null,
    archive: null as string | null,
    carrier: null as string | null,
    marketplace: null as string | null,
    hasGift: null as boolean | null,
    search: null as string | null,
    searchField: null as string | null,
    dateField: null as string | null,
    dateFrom: null as string | null,
    dateTo: null as string | null,
    datePreset: null as string | null,
    page: 1,
    pageSize: 25,
  },
  toastSuccess: vi.fn(),
  toastInfo: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh, push: mocks.push }),
  usePathname: () => '/orders',
  useSearchParams: () => new URLSearchParams('tab=mapping-done'),
}))

vi.mock('nuqs', () => ({
  useQueryStates: () => [mocks.queryStates, mocks.setQueryStates],
  parseAsString: {},
  parseAsBoolean: {},
  parseAsInteger: {
    withDefault: () => ({}),
  },
}))

vi.mock('sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    info: mocks.toastInfo,
    error: mocks.toastError,
    warning: mocks.toastWarning,
  },
}))

vi.mock('./invoice-upload-dialog', () => ({ InvoiceUploadDialog: () => null }))
vi.mock('./excel-import-dialog', () => ({ ExcelImportDialog: () => null }))
vi.mock('./logistics-message-dialog', () => ({ LogisticsMessageDialog: () => null }))
vi.mock('./combined-actions', () => ({ bulkCombineByContactAction: vi.fn() }))
vi.mock('./actions', () => ({
  forceBulkChangeStatusAction: vi.fn(),
  copyOrderAction: vi.fn(),
}))

function makeMappedOrder(id: string, withGift = false): OrderRow {
  return {
    id,
    internalNo: '88001122',
    marketplaceId: 'naver',
    marketplaceName: '스마트스토어',
    orderSourceType: 'saas',
    connectionId: 'conn-1',
    marketplaceOrderId: `ORD-${id}`,
    marketplaceStatus: 'PAYED',
    marketplaceCollectionStatus: null,
    buyerName: '가명테스터',
    buyerPhone: '010-0000-0000',
    recipientName: '가명수령인',
    recipientPhone: '010-0000-0000',
    status: 'new',
    orderedAt: new Date('2026-12-28T00:00:00Z'),
    collectedAt: new Date('2026-12-28T00:05:00Z'),
    totalAmount: '35000',
    isHeld: false,
    holdReason: null,
    claimType: null,
    claimStatus: null,
    invoiceStatus: null,
    trackingNumber: null,
    mappingStatus: 'mapped',
    items: [
      {
        id: `item-main-${id}`,
        marketplaceItemId: `prod-${id}`,
        productName: '본품 풍선세트',
        displayName: '내부 풍선세트',
        optionText: '화이트',
        quantity: 1,
        sku: 'MAIN-100',
        fulfillmentCode: 'normal',
      },
      ...(withGift
        ? [
            {
              id: `item-gift-${id}`,
              marketplaceItemId: 'gift:00000000-0000-4000-8000-000000000999',
              productName: '사은품 핸드펌프',
              displayName: '사은품 핸드펌프',
              optionText: '핑크',
              quantity: 1,
              sku: 'GIFT-PUMP-01',
              fulfillmentCode: 'gift',
            },
          ]
        : []),
    ],
  }
}

function MiniOrderTable({ rows }: { rows: OrderRow[] }) {
  const table = useReactTable({
    data: rows,
    columns,
    getCoreRowModel: getCoreRowModel(),
  })
  return (
    <table>
      <tbody>
        {table.getRowModel().rows.map((row) => (
          <tr key={row.id}>
            {row.getVisibleCells().map((cell) => (
              <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

describe('Gift UI improvements (result modal, badges, detail deletion, filter, rules dialog)', () => {
  const fetchMock = vi.fn()
  const confirmMock = vi.fn()

  beforeEach(() => {
    mocks.refresh.mockReset()
    mocks.push.mockReset()
    mocks.setQueryStates.mockReset()
    mocks.toastSuccess.mockReset()
    mocks.toastInfo.mockReset()
    mocks.toastError.mockReset()
    mocks.toastWarning.mockReset()
    mocks.queryStates.hasGift = null
    fetchMock.mockReset()
    confirmMock.mockReset().mockReturnValue(true)

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === '/api/shipping/templates') {
        return new Response(JSON.stringify({ templates: [] }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('confirm', confirmMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('opens "사은품 적용 결과 (N건)" modal when applied > 0, supports opening detail & deleting a gift item, and skips modal when applied === 0', async () => {
    const orders = [makeMappedOrder('1'), makeMappedOrder('2')]
    const openDetailSpy = vi.fn()

    // Case 1: applied === 0 -> toast.info only, NO result modal
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === '/api/shipping/templates') {
        return new Response(JSON.stringify({ templates: [] }), { status: 200 })
      }
      if (url === '/api/orders/apply-gifts') {
        return new Response(JSON.stringify({ applied: 0, skipped: 2, appliedItems: [] }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    render(
      <ShippingActions
        selectedOrderIds={['1', '2']}
        selectedOrders={orders}
        allOrders={orders}
        showMappingAction
        showAllMappingsAction={false}
        showSplitSetsAction
        onOpenOrderDetail={openDetailSpy}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '사은품세팅' }))
    await waitFor(() => {
      expect(mocks.toastInfo).toHaveBeenCalledWith('적용할 사은품이 없습니다.')
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // Case 2: applied === 2 -> opens modal with details, opens order detail, and deletes 1 gift
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === '/api/orders/apply-gifts') {
        return new Response(
          JSON.stringify({
            applied: 2,
            skipped: 0,
            appliedItems: [
              {
                orderId: '1',
                internalNo: '88001122',
                marketplaceId: 'naver',
                marketplaceOrderId: 'ORD-1',
                itemId: 'gift-item-1',
                ruleId: 'rule-1',
                ruleName: '3만원 이상 핸드펌프 증정',
                giftSku: 'GIFT-PUMP-01',
                giftProductName: '사은품 핸드펌프',
                giftOptionName: '핑크',
                giftQuantity: 1,
              },
              {
                orderId: '2',
                internalNo: '88001123',
                marketplaceId: 'coupang',
                marketplaceOrderId: 'ORD-2',
                itemId: 'gift-item-2',
                ruleId: 'rule-1',
                ruleName: '3만원 이상 핸드펌프 증정',
                giftSku: 'GIFT-PUMP-01',
                giftProductName: '사은품 핸드펌프',
                giftOptionName: '핑크',
                giftQuantity: 2,
              },
            ],
          }),
          { status: 200 },
        )
      }
      if (url === '/api/orders/1/items/gift-item-1' && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ deleted: true }), { status: 200 })
      }
      return new Response(JSON.stringify({ templates: [] }), { status: 200 })
    })

    fireEvent.click(screen.getByRole('button', { name: '사은품세팅' }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('사은품 적용 결과 (2건)')).toBeInTheDocument()
    expect(within(dialog).getByText('ORD-1')).toBeInTheDocument()
    expect(within(dialog).getByText('ORD-2')).toBeInTheDocument()
    expect(within(dialog).getAllByText('3만원 이상 핸드펌프 증정')).toHaveLength(2)
    expect(within(dialog).getAllByText('GIFT-PUMP-01')).toHaveLength(2)

    const detailButtons = within(dialog).getAllByRole('button', { name: /주문상세/ })
    fireEvent.click(detailButtons[0])
    expect(openDetailSpy).toHaveBeenCalledWith('1')

    const deleteButtons = within(dialog).getAllByRole('button', { name: /사은품 삭제/ })
    fireEvent.click(deleteButtons[0])

    await waitFor(() => {
      expect(confirmMock).toHaveBeenCalled()
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/orders/1/items/gift-item-1',
        expect.objectContaining({ method: 'DELETE' }),
      )
    })
    expect(await within(dialog).findByText('사은품 적용 결과 (1건)')).toBeInTheDocument()
    expect(within(dialog).getByText('취소됨')).toBeInTheDocument()
  })

  it('renders prominent 사은품 badges in order table cells for fulfillmentCode === "gift" items', () => {
    render(<MiniOrderTable rows={[makeMappedOrder('gift-row', true)]} />)

    const badges = screen.getAllByText('사은품')
    expect(badges.length).toBeGreaterThanOrEqual(2) // ProductNameCell + OptionInfoCell
    expect(screen.getByText('사은품 핸드펌프')).toBeInTheDocument()
    expect(screen.getByText('GIFT-PUMP-01')).toBeInTheDocument()
  })

  it('shows friendly gift rule label instead of raw gift:<uuid> in OrderDetailDialog, allows pre-shipment gift deletion, and hides delete after shipment', async () => {
    const rawGiftMarker = 'gift:123e4567-e89b-12d3-a456-426614174000'
    let currentItems = [
      {
        id: 'main-item',
        marketplaceItemId: 'MKT-PROD-99',
        productName: '가명 본품 세트',
        displayName: '내부 본품 세트',
        optionText: '블루',
        quantity: 1,
        unitPrice: '32000',
        sku: 'MAIN-99',
        fulfillmentCode: 'normal',
      },
      {
        id: 'gift-item',
        marketplaceItemId: rawGiftMarker,
        productName: '사은품 파우치',
        displayName: '사은품 파우치',
        optionText: '로즈',
        quantity: 1,
        unitPrice: '0',
        sku: 'GIFT-POUCH-1',
        fulfillmentCode: 'gift',
        giftRuleName: '3만원 이상 파우치 증정',
      },
    ]
    let currentStatus = 'confirmed'

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === '/api/orders/order-1' && (!init?.method || init.method === 'GET')) {
        return new Response(
          JSON.stringify({
            order: {
              id: 'order-1',
              marketplaceOrderId: 'MKT-ORDER-100',
              marketplaceId: 'naver',
              marketplaceDisplayName: '스마트스토어',
              status: currentStatus,
              orderedAt: '2026-12-28T01:00:00Z',
              totalAmount: '32000',
              buyerName: '가명구매자',
              buyerPhone: '010-0000-0000',
              recipientName: '가명수취인',
              recipientPhone: '010-0000-0000',
              shippingAddress: null,
              isHeld: false,
              holdReason: null,
              items: currentItems,
              claims: [],
              memos: [],
              shipment: null,
              changeLogs: [
                {
                  id: 'log-1',
                  action: 'gift.applied',
                  title: '사은품 적용',
                  description: '규칙 "3만원 이상 파우치 증정" 적용',
                  createdAt: '2026-12-28T01:05:00Z',
                },
              ],
            },
          }),
          { status: 200 },
        )
      }
      if (url === '/api/orders/order-1/items/gift-item' && init?.method === 'DELETE') {
        currentItems = currentItems.filter((item) => item.id !== 'gift-item')
        return new Response(JSON.stringify({ deleted: true }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const { unmount } = render(
      <OrderDetailDialog orderId="order-1" open onOpenChange={vi.fn()} />,
    )

    expect(await screen.findByText('적용 규칙: 3만원 이상 파우치 증정')).toBeInTheDocument()
    expect(screen.queryByText(rawGiftMarker)).not.toBeInTheDocument()

    const removeBtn = screen.getByRole('button', { name: '사은품 삭제' })
    fireEvent.click(removeBtn)

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/orders/order-1/items/gift-item',
        expect.objectContaining({ method: 'DELETE' }),
      )
    })
    await waitFor(() => {
      expect(screen.queryByText('적용 규칙: 3만원 이상 파우치 증정')).not.toBeInTheDocument()
    })

    unmount()

    // Re-open with status === 'shipped' and gift item restored -> delete button must NOT be rendered
    currentStatus = 'shipped'
    currentItems = [
      ...currentItems,
      {
        id: 'gift-item-shipped',
        marketplaceItemId: rawGiftMarker,
        productName: '사은품 파우치',
        displayName: '사은품 파우치',
        optionText: '로즈',
        quantity: 1,
        unitPrice: '0',
        sku: 'GIFT-POUCH-1',
        fulfillmentCode: 'gift',
        giftRuleName: '',
      },
    ]

    render(<OrderDetailDialog orderId="order-1" open onOpenChange={vi.fn()} />)
    expect(await screen.findByText('적용 구분: 사은품')).toBeInTheDocument()
    expect(screen.queryByText(rawGiftMarker)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '사은품 삭제' })).not.toBeInTheDocument()
  })

  it('toggles and resets "사은품 포함 주문" (hasGift) filter in OrderFilters', () => {
    render(<OrderFilters marketplaceOptions={[]} />)

    const checkbox = screen.getByRole('checkbox', { name: /사은품 포함 주문/ })
    expect(checkbox).not.toBeChecked()

    fireEvent.click(checkbox)
    expect(mocks.setQueryStates).toHaveBeenCalledWith(
      expect.objectContaining({
        hasGift: true,
        page: 1,
      }),
    )

    fireEvent.click(screen.getByRole('button', { name: '초기화' }))
    expect(mocks.setQueryStates).toHaveBeenCalledWith(
      expect.objectContaining({
        hasGift: null,
        page: 1,
      }),
    )
  })

  it('preserves GiftRulesDialog rule management and displays applied summary/history tab + shortcut', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === '/api/orders/gift-rules') {
        return new Response(
          JSON.stringify({
            rules: [
              {
                id: 'rule-1',
                name: '5만원 이상 사은품',
                marketplaceId: null,
                conditionType: 'amount',
                minAmount: '50000',
                triggerSku: null,
                conditions: [{ type: 'amount', value: '50000' }],
                giftSku: 'GIFT-01',
                giftQuantity: 1,
                isActive: true,
                giftProductName: '사은품 미니백',
                giftOptionName: '아이보리',
              },
            ],
            summary: {
              totalGiftOrders: 4,
              preShipmentGiftOrders: 3,
              shippedGiftOrders: 1,
              byRuleId: {
                'rule-1': { orderCount: 4, totalGiftQuantity: 4 },
              },
              recentLogs: [
                {
                  id: 'log-1',
                  orderId: 'ord-1',
                  internalNo: '11223344',
                  marketplaceId: 'naver',
                  marketplaceOrderId: 'MKT-1122',
                  action: 'gift.applied',
                  title: '사은품 적용',
                  description: '규칙 "5만원 이상 사은품" 적용',
                  createdAt: '2026-12-28T10:00:00Z',
                },
              ],
            },
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    const onOpenChange = vi.fn()
    render(<GiftRulesDialog open onOpenChange={onOpenChange} />)

    expect(await screen.findByText('5만원 이상 사은품')).toBeInTheDocument()
    expect(screen.getByText('적용 주문 4건')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '규칙 저장' })).toBeInTheDocument()

    // Switch to summary/history tab
    fireEvent.click(screen.getByRole('button', { name: /적용 현황 · 이력/ }))
    expect(screen.getByText('최근 사은품 적용 · 삭제 이력')).toBeInTheDocument()
    expect(screen.getByText('MKT-1122')).toBeInTheDocument()

    // Click shortcut to gift-filtered orders
    fireEvent.click(screen.getByRole('button', { name: /사은품 포함 주문 보기/ }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(mocks.push).toHaveBeenCalledWith('/orders?tab=all&datePreset=all&hasGift=true')
  })
})
