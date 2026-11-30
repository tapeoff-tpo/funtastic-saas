import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ user: vi.fn(), workspace: vi.fn(), getData: vi.fn(), getTotal: vi.fn(), legacy: vi.fn() }))
vi.mock('@/lib/auth/current-user', () => ({ getCurrentUser: mocks.user }))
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
})
