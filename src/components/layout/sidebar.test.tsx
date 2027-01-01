import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Sidebar } from './sidebar'
import { SIDEBAR_MENU_ORDER_VERSION, type SidebarMenuOrder } from './sidebar-menu-order'

const { prefetch, saveOrder, loadOrder } = vi.hoisted(() => ({
  prefetch: vi.fn(), saveOrder: vi.fn(), loadOrder: vi.fn<() => Promise<SidebarMenuOrder | null>>(async () => null),
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ prefetch }),
}))
vi.mock('@/app/(auth)/actions', () => ({ signOut: vi.fn() }))
vi.mock('./nav-state', () => ({
  useNavState: () => ({ favorites: [], toggleFavorite: vi.fn(), isFavorite: () => false }),
}))
vi.mock('./sidebar-menu-order', async (importOriginal) => ({
  ...await importOriginal<typeof import('./sidebar-menu-order')>(),
  readSidebarMenuOrder: () => null,
  fetchSidebarMenuOrder: loadOrder,
  SIDEBAR_MENU_ORDER_EVENT: 'test-menu-order',
  saveSidebarMenuOrderRemote: saveOrder,
}))

describe('Sidebar navigation prefetch', () => {
  beforeEach(() => { prefetch.mockReset(); vi.useFakeTimers() })
  afterEach(() => vi.useRealTimers())

  it('does not prefetch a route when the link stays hovered or focused', () => {
    render(<Sidebar />)
    const link = screen.getByRole('link', { name: '매출 · 손익 보고' })
    fireEvent.mouseEnter(link)
    fireEvent.focus(link)
    act(() => vi.advanceTimersByTime(15_000))
    expect(prefetch).not.toHaveBeenCalled()
  })

  it('does not load routes when the pointer briefly crosses them', () => {
    render(<Sidebar />)
    const link = screen.getByRole('link', { name: '매출 · 손익 보고' })
    fireEvent.mouseEnter(link); fireEvent.mouseLeave(link)
    act(() => vi.advanceTimersByTime(200))
    expect(prefetch).not.toHaveBeenCalled()
  })
})

it('places order-related always expanded at the top without duplicate grey headers and consolidates analytics', async () => {
  const { navSections } = await import('./sidebar')
  expect(navSections[0]?.id).toBe('order-related')
  expect(navSections[0]?.title).toBeUndefined()
  expect(navSections[0]?.collapsible).toBeFalsy()
  expect(navSections[0]?.defaultCollapsed).toBeFalsy()

  const routes = navSections.flatMap(section => section.items.map(item => item.href))
  expect(routes).not.toContain('/analytics/overview')
  expect(routes).not.toContain('/analytics/channels')
  expect(routes).not.toContain('/analytics/data-uploads')
  expect(routes).not.toContain('/analytics/rocket-outbound')
  expect(routes).not.toContain('/settings/market-settings')
  expect(routes).not.toContain('/settings/marketplaces')
  expect(navSections.some((section) => section.title === '설정')).toBe(false)
  expect(routes).toContain('/analytics/sales-report')
  expect(routes).toContain('/analytics')
  expect(routes).toContain('/inventory/dead-stock')
  expect(SIDEBAR_MENU_ORDER_VERSION).toBe(8)

  const flow = ['/operations/sourcing', '/purchasing/orders', '/purchasing/china-inventory', '/inventory', '/inventory/dead-stock', '/costs', '/analytics/price-table', '/operations/detail-pages', '/operations/marketplace-registration', '/operations/coupang-registration', '/analytics/sales-report', '/analytics']
  for (let i = 1; i < flow.length; i++) expect(routes.indexOf(flow[i])).toBeGreaterThan(routes.indexOf(flow[i - 1]))
  expect(new Set(routes).size).toBe(routes.length)
})

it('puts operational links in 운영 and renders settings as a compact bottom-left gear icon', async () => {
  loadOrder.mockResolvedValueOnce({
    version: 8,
    sections: ['inventory-flow', 'operations'],
    items: {
      'inventory-flow': ['/outbound-reflection'],
      operations: ['/purchasing/inbound-board', '/operations/ai-accounts'],
    },
  })
  render(<Sidebar />)

  const operations = await screen.findByRole('button', { name: '운영 순서 변경' })
  expect(operations.parentElement?.parentElement).toContainElement(screen.getByRole('link', { name: '게시판' }))
  expect(operations.parentElement?.parentElement).toContainElement(screen.getByRole('link', { name: '출고반영' }))
  expect(operations.parentElement?.parentElement).toContainElement(screen.getByRole('link', { name: 'AI 계정공유' }))
  expect(screen.queryByText('주문관련')).not.toBeInTheDocument()
  expect(screen.queryByText('자료 업로드')).not.toBeInTheDocument()
  expect(screen.queryByText('로켓배송/대량 매출')).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: '설정' })).toHaveAttribute('href', '/settings')
})

it('drags a menu item within its category and saves the new account order', async () => {
  saveOrder.mockReset().mockResolvedValue(undefined)
  render(<Sidebar />)
  const grip = await screen.findByRole('button', { name: '발주 순서 변경' })
  const first = screen.getByRole('link', { name: '발주검토' })
  const moved = screen.getByRole('link', { name: '발주' })
  const dataTransfer = { setData: vi.fn(), effectAllowed: 'none', dropEffect: 'none' }
  fireEvent.dragStart(grip, { dataTransfer })
  fireEvent.dragOver(first, { dataTransfer })
  fireEvent.drop(first, { dataTransfer })

  expect(moved.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(saveOrder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    items: expect.objectContaining({
      purchasing: ['/purchasing/orders', '/purchasing/purchases', '/purchasing/payment-flow', '/purchasing/raw-data', '/purchasing/overdue'],
    }),
  }))
  await waitFor(() => expect(grip).toHaveAttribute('aria-disabled', 'false'))
})

it('moves a category with the grip arrow keys and restores its order if saving fails', async () => {
  saveOrder.mockReset().mockRejectedValue(new Error('저장 실패'))
  render(<Sidebar />)
  const grip = await screen.findByRole('button', { name: '발주·입고 순서 변경' })
  const before = screen.getByRole('link', { name: '소싱' })
  const moved = screen.getByRole('link', { name: '발주검토' })
  fireEvent.keyDown(grip, { key: 'ArrowUp' })

  expect(moved.compareDocumentPosition(before) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(saveOrder).toHaveBeenCalledOnce()
  expect(saveOrder.mock.calls[0][0].sections.slice(0, 3)).toEqual(['order-related', 'purchasing', 'product-preparation'])
  await waitFor(() => expect(before.compareDocumentPosition(moved) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy())
})

it('reorders items inside a nested menu group without moving them to another group', async () => {
  saveOrder.mockReset().mockResolvedValue(undefined)
  render(<Sidebar />)
  // order-related is always expanded at the top (no collapse toggle button needed)
  expect(screen.queryByRole('button', { name: '주문관련' })).not.toBeInTheDocument()
  const grip = await screen.findByRole('button', { name: '주문 수집 순서 변경' })
  const first = screen.getByRole('link', { name: '전체 주문' })
  const otherGroup = screen.getByRole('link', { name: '반품/상품 검수' })
  const dataTransfer = { setData: vi.fn(), effectAllowed: 'none', dropEffect: 'none' }
  fireEvent.dragStart(grip, { dataTransfer })
  fireEvent.drop(otherGroup, { dataTransfer })
  expect(saveOrder).not.toHaveBeenCalled()
  fireEvent.drop(first, { dataTransfer })

  expect(screen.getByRole('link', { name: '주문 수집' }).compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(saveOrder.mock.calls[0][0].items['order-related'].slice(0, 4)).toEqual(['/orders/collect', '/orders', '/shipping/held', '/cs/inquiries'])
  await waitFor(() => expect(grip).toHaveAttribute('aria-disabled', 'false'))
})

it('moves China stock into purchasing by dropping it on the category title and restores the saved placement', async () => {
  saveOrder.mockReset().mockResolvedValue(undefined)
  const view = render(<Sidebar />)
  const grip = await screen.findByRole('button', { name: '중국재고 순서 변경' })
  const category = screen.getByText('발주·입고', { exact: true })
  const dataTransfer = { setData: vi.fn(), effectAllowed: 'none', dropEffect: 'none' }
  fireEvent.dragStart(grip, { dataTransfer })
  fireEvent.dragOver(category, { dataTransfer })
  fireEvent.drop(category, { dataTransfer })

  const order = saveOrder.mock.calls[0][0] as SidebarMenuOrder
  expect(order.items.purchasing.at(-1)).toBe('/purchasing/china-inventory')
  expect(order.items['inventory-flow']).not.toContain('/purchasing/china-inventory')
  const moved = screen.getByRole('link', { name: '중국재고' })
  expect(moved.compareDocumentPosition(screen.getByText('중국재고·출고')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  await waitFor(() => expect(screen.getByRole('button', { name: '중국재고 순서 변경' })).toHaveAttribute('aria-disabled', 'false'))

  view.unmount()
  loadOrder.mockResolvedValueOnce(order)
  render(<Sidebar />)
  await screen.findByRole('button', { name: '중국재고 순서 변경' })
  const links = screen.getAllByRole('link', { name: '중국재고' })
  expect(links).toHaveLength(1)
  expect(links[0].compareDocumentPosition(screen.getByText('중국재고·출고')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it('uses SSR initialMenuOrder without calling /api/settings/menu-order on mount and still reacts to client menu-order updates', async () => {
  loadOrder.mockClear()
  const ssrOrder: SidebarMenuOrder = {
    version: 8,
    sections: ['purchasing', 'product-preparation'],
    items: {
      purchasing: ['/purchasing/orders', '/purchasing/purchases'],
    },
  }

  render(<Sidebar initialMenuOrder={ssrOrder} />)

  expect(loadOrder).not.toHaveBeenCalled()
  const ordersLink = screen.getByRole('link', { name: '발주' })
  const reviewLink = screen.getByRole('link', { name: '발주검토' })
  expect(ordersLink.compareDocumentPosition(reviewLink) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.getByRole('button', { name: '발주 순서 변경' })).toBeInTheDocument()

  // Also skips remote fetch when SSR explicitly reports null (default account order)
  render(<Sidebar initialMenuOrder={null} />)
  expect(loadOrder).not.toHaveBeenCalled()
})
