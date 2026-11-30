import type { Metadata } from 'next'
import Link from 'next/link'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getCurrentUser } from '@/lib/auth/current-user'
import { buildShortMeetingDayTotal, getCachedShortMeetingData } from '@/lib/analytics/short-meeting'
import { ShortMeetingTabs } from './short-meeting-tabs'
import { ShortMeetingUpload } from './short-meeting-upload'
import { ShortMeetingDayTotal } from './short-meeting-day-total'
import { isMeetingDate, listLegacyShortMeetingUploads, todayInSeoul } from '@/lib/analytics/short-meeting-uploads'

export const metadata: Metadata = { title: '숏미팅' }

type MeetingView = '1' | '2' | 'legacy' | 'total'

export default async function ShortMeetingPage({ searchParams }: { searchParams: Promise<{ date?: string; round?: string; uploadId?: string }> }) {
  const user = await getCurrentUser()
  if (!user) return null
  const params = await searchParams
  const meetingDate = typeof params.date === 'string' && isMeetingDate(params.date) ? params.date : todayInSeoul()
  const meetingRound: MeetingView = params.round === '2' || params.round === 'legacy' || params.round === 'total' ? params.round : '1'
  const workspaceUserId = await getWorkspaceUserId(user.id)
  const result = await (async () => {
    if (meetingRound === 'total') return { kind: 'total' as const, total: await buildShortMeetingDayTotal(workspaceUserId, meetingDate) }
    let legacyUploads = meetingRound === 'legacy' ? await listLegacyShortMeetingUploads(workspaceUserId, meetingDate) : []
    const requestedId = typeof params.uploadId === 'string' ? params.uploadId : undefined
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
    if (meetingRound === 'legacy' && requestedId && (!uuidPattern.test(requestedId) || !legacyUploads.some((item) => item.id === requestedId))) {
      return { kind: 'legacy-missing' as const, legacyUploads }
    }
    const legacyUploadId = meetingRound === 'legacy' ? requestedId ?? legacyUploads[0]?.id : undefined
    const data = await getCachedShortMeetingData(workspaceUserId, meetingDate, meetingRound, legacyUploadId)
    if (meetingRound !== 'legacy' && !data.upload) legacyUploads = await listLegacyShortMeetingUploads(workspaceUserId, meetingDate)
    return { kind: 'round' as const, data, legacyUploads }
  })().catch((error) => {
    console.error('short meeting error:', error instanceof Error ? error.name : 'unknown error')
    return null
  })

  if (!result) {
    return <div className="space-y-4"><h1 className="text-xl font-bold">숏미팅</h1><p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">숏미팅 데이터를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.</p></div>
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold">숏미팅</h1>
        <p className="text-sm text-muted-foreground">{meetingDate} 주문서 기준 상품별 출고·재고 현황</p>
      </div>
      <form className="flex flex-wrap items-end gap-2" action="/analytics/short-meeting">
        <input type="hidden" name="round" value={meetingRound} />
        <label className="grid gap-1 text-sm">조회 기준일<input type="date" name="date" defaultValue={meetingDate} className="h-9 rounded-md border bg-background px-3" /></label>
        <button type="submit" className="h-9 rounded-md border px-3 text-sm">조회</button>
      </form>
      <nav aria-label="숏미팅 차수" className="flex flex-wrap gap-2">
        {([['1', '1차 오전'], ['2', '2차 오후'], ['total', '당일 합계'], ['legacy', '이전 기록']] as const).map(([round, label]) => <Link key={round} href={`/analytics/short-meeting?date=${encodeURIComponent(meetingDate)}&round=${round}`} aria-current={meetingRound === round ? 'page' : undefined} className={`rounded-md border px-3 py-2 text-sm ${meetingRound === round ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted'}`}>{label}</Link>)}
      </nav>
      {result.kind !== 'total' && meetingRound === 'legacy' && <section className="space-y-2 rounded-lg border bg-card p-4" aria-labelledby="legacy-upload-title">
        <h2 id="legacy-upload-title" className="font-semibold">이전 업로드 기록</h2>
        <p className="text-xs text-muted-foreground">차수를 지정하기 전에 올린 파일입니다. 날짜와 파일을 확인해 선택해 주세요.</p>
        {result.legacyUploads.length === 0 ? <p className="py-3 text-sm text-muted-foreground">이 기준일에 이전 업로드 기록이 없습니다.</p> : <ul className="space-y-1">{result.legacyUploads.map((item) => <li key={item.id}><Link className={`inline-block rounded-md px-2 py-1 text-sm hover:bg-muted ${result.kind === 'round' && result.data.upload?.id === item.id ? 'bg-muted font-medium' : ''}`} href={`/analytics/short-meeting?date=${encodeURIComponent(meetingDate)}&round=legacy&uploadId=${encodeURIComponent(item.id)}`}><span data-no-translate>{item.fileName}</span> · {formatSnapshotAt(item.appliedAt)} · {item.rowCount.toLocaleString('ko-KR')}행</Link></li>)}</ul>}
      </section>}
      {result.kind === 'legacy-missing' ? <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">선택한 이전 업로드 기록을 찾을 수 없습니다. 위 목록에서 다시 선택해 주세요.</p> : result.kind === 'total' ? <ShortMeetingDayTotal data={result.total} meetingDate={meetingDate} isToday={meetingDate === todayInSeoul()} /> : <>
        {(meetingRound === '1' || meetingRound === '2') && <ShortMeetingUpload key={`${meetingDate}:${meetingRound}`} defaultDate={meetingDate} defaultRound={meetingRound} />}
        {meetingRound !== 'legacy' && !result.data.upload && result.legacyUploads.length > 0 && <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">이 날짜에 차수 지정 전 업로드한 기록이 있습니다. <Link href={`/analytics/short-meeting?date=${encodeURIComponent(meetingDate)}&round=legacy`} className="font-medium underline">이전 기록에서 확인</Link>할 수 있습니다.</p>}
        <p className="text-sm text-muted-foreground">{result.data.upload ? `${result.data.upload.fileName} · 원본 ${result.data.upload.rowCount.toLocaleString('ko-KR')}행 반영` : '이 기준일과 차수에 반영된 주문서가 없습니다.'}{result.data.snapshotStatus === 'captured' ? ` · 반영 당시 현황${result.data.snapshotAt ? ` · ${formatSnapshotAt(result.data.snapshotAt)}` : ''}` : result.data.snapshotStatus === 'live-legacy' ? ' · 이전 기록은 회의 당시 재고를 저장하지 않아 현재 현황으로 표시합니다.' : ''}</p>
        {result.data.upload && result.data.sheetStatus === 'unavailable' && (
          <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            품절 구글시트를 불러오지 못해 품절 목록 여부를 확인할 수 없습니다. 시트 공유 설정과 연결 상태를 확인해 주세요.
          </p>
        )}
        <ShortMeetingTabs rows={result.data.rows} sheetStatus={result.data.sheetStatus} rawAvailable={result.data.upload?.rawAvailable ?? false} uploadFileName={result.data.upload?.fileName ?? null} uploadVersion={result.data.upload?.appliedAt ?? null} uploadId={meetingRound === 'legacy' ? result.data.upload?.id ?? null : null} meetingDate={meetingDate} meetingRound={meetingRound as '1' | '2' | 'legacy'} />
      </>}
    </div>
  )
}

function formatSnapshotAt(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? value : new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date)
}
