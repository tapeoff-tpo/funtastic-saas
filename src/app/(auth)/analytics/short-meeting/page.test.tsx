import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ user: vi.fn(), workspace: vi.fn(), getData: vi.fn(), getTotal: vi.fn(), legacy: vi.fn(), access: vi.fn(), preview: vi.fn() }))
vi.mock('@/lib/auth/current-user', () => ({ getCurrentUser: mocks.user }))
vi.mock('@/lib/auth/menu-access', () => ({ getUserMenuAccess: mocks.access }))
vi.mock('@/lib/purchasing/purchase-recommendations', () => ({ previewShortMeetingPurchaseRecommendations: mocks.preview }))
vi.mock('@/lib/admin-accounts/queries', () => ({ getWorkspaceUserId: mocks.workspace }))
vi.mock('@/lib/analytics/short-meeting', () => ({ getCachedShortMeetingData: mocks.getData, buildShortMeetingDayTotal: mocks.getTotal }))
vi.mock('@/lib/analytics/short-meeting-uploads', () => ({ isMeetingDate: (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value), todayInSeoul: () => '2026-11-30', listLegacyShortMeetingUploads: mocks.legacy }))
vi.mock('./short-meeting-upload', () => ({ ShortMeetingUpload: ({ defaultRound }: { defaultRound: string }) => <div>업로드 {defaultRound}차</div> }))
vi.mock('./short-meeting-tabs', () => ({ ShortMeetingTabs: ({ meetingRound }: { meetingRound: string }) => <div>상품별 및 원본 {meetingRound}</div> }))
vi.mock('./short-meeting-day-total', () => ({ ShortMeetingDayTotal: () => <div>회차별 합계표</div> }))
import ShortMeetingPage from './page'

describe('short meeting round page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.user.mockResolvedValue({ id: 'user' })
    mocks.workspace.mockResolvedValue('workspace')
    mocks.getData.mockResolvedValue({ rows: [], upload: null, sheetStatus: 'unavailable', snapshotStatus: 'none', snapshotAt: null })
    mocks.getTotal.mockResolvedValue({ rows: [], firstAvailable: false, secondAvailable: false })
    mocks.access.mockResolvedValue({ superAdmin: true, allowedMenus: null })
    mocks.preview.mockResolvedValue([])
    mocks.legacy.mockResolvedValue([])
  })

  it('defaults to first round and keeps the date on every round link', async () => {
    render(await ShortMeetingPage({ searchParams: Promise.resolve({ date: '2026-11-30' }) }))
    expect(mocks.getData).toHaveBeenCalledWith('workspace', '2026-11-30', '1', undefined)
    expect(screen.getByText('업로드 1차')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '2차 오후' })).toHaveAttribute('href', '/analytics/short-meeting?date=2026-11-30&round=2')
    expect(screen.getByRole('link', { name: '1차 오전' })).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps the second round selected for upload and displays its saved time', async () => {
    mocks.getData.mockResolvedValue({ rows: [], upload: { fileName: 'second.xlsx', rowCount: 2 }, sheetStatus: 'available', snapshotStatus: 'captured', snapshotAt: '2026-11-30T06:30:00Z' })
    render(await ShortMeetingPage({ searchParams: Promise.resolve({ date: '2026-11-30', round: '2' }) }))
    expect(mocks.getData).toHaveBeenCalledWith('workspace', '2026-11-30', '2', undefined)
    expect(screen.getByText('업로드 2차')).toBeInTheDocument()
    expect(screen.getByText('상품별 및 원본 2')).toBeInTheDocument()
    expect(screen.getByText(/반영 당시 현황/)).toBeInTheDocument()
  })

  it('treats total and legacy as read-only and labels the old live data', async () => {
    const first = render(await ShortMeetingPage({ searchParams: Promise.resolve({ date: '2026-11-30', round: 'total' }) }))
    expect(mocks.getTotal).toHaveBeenCalledWith('workspace', '2026-11-30')
    expect(screen.getByText('회차별 합계표')).toBeInTheDocument()
    expect(screen.queryByText(/업로드 [12]차/)).not.toBeInTheDocument()
    first.unmount()
    mocks.getData.mockResolvedValue({ rows: [], upload: { fileName: 'old.xlsx', rowCount: 1 }, sheetStatus: 'available', snapshotStatus: 'live-legacy', snapshotAt: null })
    render(await ShortMeetingPage({ searchParams: Promise.resolve({ date: '2026-11-30', round: 'legacy' }) }))
    expect(screen.getByText(/회의 당시 재고를 저장하지 않아 현재 현황/)).toBeInTheDocument()
    expect(screen.queryByText(/업로드 [12]차/)).not.toBeInTheDocument()
  })

  it('offers earlier undated uploads and selects one by its validated ID', async () => {
    const id = '01234567-89ab-cdef-0123-456789abcdef'
    mocks.legacy.mockResolvedValue([{ id, fileName: 'old.xlsx', appliedAt: '2026-11-30T01:00:00Z', rowCount: 1 }])
    const first = render(await ShortMeetingPage({ searchParams: Promise.resolve({ date: '2026-11-30' }) }))
    expect(screen.getByRole('link', { name: '이전 기록에서 확인' })).toHaveAttribute('href', '/analytics/short-meeting?date=2026-11-30&round=legacy')
    first.unmount()
    mocks.getData.mockResolvedValue({ rows: [], upload: { id, fileName: 'old.xlsx', rowCount: 1 }, sheetStatus: 'available', snapshotStatus: 'live-legacy', snapshotAt: null })
    const second = render(await ShortMeetingPage({ searchParams: Promise.resolve({ date: '2026-11-30', round: 'legacy', uploadId: id }) }))
    expect(mocks.getData).toHaveBeenCalledWith('workspace', '2026-11-30', 'legacy', id)
    expect(screen.getByRole('link', { name: /old\.xlsx/ })).toHaveAttribute('href', `/analytics/short-meeting?date=2026-11-30&round=legacy&uploadId=${id}`)
    second.unmount()
    const count = mocks.getData.mock.calls.length
    render(await ShortMeetingPage({ searchParams: Promise.resolve({ date: '2026-11-30', round: 'legacy', uploadId: 'invalid' }) }))
    expect(screen.getByRole('alert')).toHaveTextContent('선택한 이전 업로드 기록을 찾을 수 없습니다')
    expect(mocks.getData).toHaveBeenCalledTimes(count)
  })

  it('does not calculate purchase recommendations without purchase review access', async () => {
    mocks.access.mockResolvedValue({ superAdmin: false, allowedMenus: ['/analytics/short-meeting'] })
    mocks.getTotal.mockResolvedValue({ rows: [], firstAvailable: true, secondAvailable: true })
    render(await ShortMeetingPage({ searchParams: Promise.resolve({ date: '2026-11-30', round: 'total', view: 'purchase' }) }))
    expect(screen.getByRole('status')).toHaveTextContent('발주검토 메뉴 권한이 필요')
    expect(mocks.preview).not.toHaveBeenCalled()
  })

  it('does not mix past orders with current stock or calculate when the first round is missing', async () => {
    mocks.getTotal.mockResolvedValue({ rows: [], firstAvailable: true, secondAvailable: true })
    const historical = render(await ShortMeetingPage({ searchParams: Promise.resolve({ date: '2026-11-29', round: 'total', view: 'purchase' }) }))
    expect(screen.getByRole('status')).toHaveTextContent('과거 주문서와 현재 재고를 섞어')
    expect(mocks.preview).not.toHaveBeenCalled()
    historical.unmount()
    mocks.getTotal.mockResolvedValue({ rows: [], firstAvailable: false, secondAvailable: true })
    render(await ShortMeetingPage({ searchParams: Promise.resolve({ date: '2026-11-30', round: 'total', view: 'purchase' }) }))
    expect(screen.getByRole('status')).toHaveTextContent('1차')
    expect(mocks.preview).not.toHaveBeenCalled()
  })

  it('previews first-round outbound only, then recalculates with both rounds once the second is uploaded', async () => {
    const first = { sku: 'A', productName: '사과', optionName: '소', todayOutbound: 10, inventoryKnown: true }
    mocks.getTotal.mockResolvedValue({ rows: [first], firstAvailable: true, secondAvailable: false })
    mocks.preview.mockResolvedValue([{
      sku: 'A', productName: '사과', optionName: '소', domesticAvailableStock: 40,
      chinaAvailableStock: 0, pipelineQuantity: 0, targetStockQuantity: 50, recommendedQuantity: 10,
      rawData: {}, relatedOption: false, inventoryUncertain: false, incompleteSet: false,
    }])
    const view = render(await ShortMeetingPage({ searchParams: Promise.resolve({ date: '2026-11-30', round: 'total', view: 'purchase' }) }))
    expect(mocks.preview).toHaveBeenLastCalledWith({ userId: 'workspace', targetStockMonths: 1.2, outgoingBySku: new Map([['A', 10]]), uncertainSkus: new Set() })
    expect(screen.getByRole('table')).toHaveTextContent('사과')
    expect(screen.getByText(/2차.*1차.*예상/)).toBeInTheDocument()
    view.unmount()

    mocks.getTotal.mockResolvedValue({ rows: [{ ...first, todayOutbound: 17 }], firstAvailable: true, secondAvailable: true })
    render(await ShortMeetingPage({ searchParams: Promise.resolve({ date: '2026-11-30', round: 'total', view: 'purchase' }) }))
    expect(mocks.preview).toHaveBeenLastCalledWith({ userId: 'workspace', targetStockMonths: 1.2, outgoingBySku: new Map([['A', 17]]), uncertainSkus: new Set() })
    expect(screen.queryByText(/2차.*1차.*예상/)).not.toBeInTheDocument()
  })

  it('passes both rounds once and hides quantities for uncertain stock and sets', async () => {
    mocks.getTotal.mockResolvedValue({
      firstAvailable: true, secondAvailable: true,
      rows: [
        { sku: 'A', productName: '사과', optionName: '소', todayOutbound: 12, inventoryKnown: true },
        { sku: 'B', productName: '바나나', optionName: '', todayOutbound: 5, inventoryKnown: false },
        { sku: 'C', productName: '포도', optionName: '', todayOutbound: 1, inventoryKnown: true },
      ],
    })
    const base = { domesticAvailableStock: 31, chinaAvailableStock: 4, pipelineQuantity: 2, targetStockQuantity: 50, recommendedQuantity: 13, rawData: {}, relatedOption: false, inventoryUncertain: false, incompleteSet: false }
    mocks.preview.mockResolvedValue([
      { ...base, sku: 'A', productName: '사과', optionName: '소' },
      { ...base, sku: 'C', productName: '포도', optionName: '', incompleteSet: true },
    ])
    render(await ShortMeetingPage({ searchParams: Promise.resolve({ date: '2026-11-30', round: 'total', view: 'purchase', targetMonths: '1.5' }) }))
    expect(mocks.preview).toHaveBeenCalledWith({ userId: 'workspace', targetStockMonths: 1.5, outgoingBySku: new Map([['A', 12], ['B', 5], ['C', 1]]), uncertainSkus: new Set(['B']) })
    expect(screen.getByRole('link', { name: '발주' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('spinbutton', { name: /목표 재고 기간/ })).toHaveValue(1.5)
    const table = screen.getByRole('table')
    expect(table).toHaveTextContent('13')
    expect(table).toHaveTextContent('국내 재고 확인 필요')
    expect(table).toHaveTextContent('세트 구성품 확인 필요')
    expect(screen.getByText(/실제 재고나 발주 기록은 변경하지 않습니다/)).toBeInTheDocument()
  })
})
