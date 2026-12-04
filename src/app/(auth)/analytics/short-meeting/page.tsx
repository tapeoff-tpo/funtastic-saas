import type { Metadata } from 'next'
import Link from 'next/link'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canUseMenu } from '@/lib/auth/menu-permissions'
import { buildShortMeetingDayTotal, getCachedShortMeetingData } from '@/lib/analytics/short-meeting'
import { previewShortMeetingPurchaseRecommendations } from '@/lib/purchasing/purchase-recommendations'
import { getPurchaseReviewReason } from '@/lib/purchasing/recommendation-basis'
import { ShortMeetingTabs } from './short-meeting-tabs'
import { ShortMeetingUpload } from './short-meeting-upload'
import { ShortMeetingDayTotal } from './short-meeting-day-total'
import { ShortMeetingPurchase, type ShortMeetingPurchaseRow } from './short-meeting-purchase'
import { isMeetingDate, listLegacyShortMeetingUploads, todayInSeoul } from '@/lib/analytics/short-meeting-uploads'

export const metadata: Metadata = { title: '숏미팅' }

type MeetingView = '1' | '2' | 'legacy' | 'total'

export default async function ShortMeetingPage({ searchParams }: { searchParams: Promise<{ date?: string; round?: string; uploadId?: string; view?: string; targetMonths?: string }> }) {
  const user = await getCurrentUser()
  if (!user) return null
  const params = await searchParams
  const meetingDate = typeof params.date === 'string' && isMeetingDate(params.date) ? params.date : todayInSeoul()
  const meetingRound: MeetingView = params.round === '2' || params.round === 'legacy' || params.round === 'total' ? params.round : '1'
  const totalView = params.view === 'purchase' ? 'purchase' : 'summary'
  const parsedMonths = Number(params.targetMonths)
  const targetStockMonths = params.targetMonths && Number.isFinite(parsedMonths) ? Math.max(0.1, Math.min(12, parsedMonths)) : 1.2
  const workspaceUserId = await getWorkspaceUserId(user.id)
  const result = await (async () => {
    if (meetingRound === 'total') {
      const total = await buildShortMeetingDayTotal(workspaceUserId, meetingDate)
      if (totalView !== 'purchase') return { kind: 'total' as const, total, purchase: null }
      const access = await getUserMenuAccess(user.id, user)
      if (!access || !canUseMenu(access, '/purchasing/purchases')) return { kind: 'total' as const, total, purchase: { status: 'forbidden' as const } }
      if (meetingDate !== todayInSeoul()) return { kind: 'total' as const, total, purchase: { status: 'historical' as const } }
      if (!total.firstAvailable) return { kind: 'total' as const, total, purchase: { status: 'incomplete' as const } }

      try {
        const outgoingBySku = new Map(total.rows.map((row) => [row.sku, row.todayOutbound]))
        const unknownRows = total.rows.filter((row) => row.inventoryKnown === false)
        const preview = await previewShortMeetingPurchaseRecommendations({ userId: workspaceUserId, targetStockMonths, outgoingBySku, uncertainSkus: new Set(unknownRows.map((row) => row.sku)) })
        const rows: ShortMeetingPurchaseRow[] = preview.map((item) => {
          const uncertain = item.inventoryUncertain || item.incompleteSet
          const reason = uncertain ? (item.incompleteSet ? '세트 구성품 확인 필요' : '국내 재고 확인 필요') : getPurchaseReviewReason(item.rawData, item.recommendedQuantity)
          return {
            sku: item.sku, productName: item.productName, optionName: item.optionName,
            outgoing: outgoingBySku.get(item.sku) ?? 0, domestic: uncertain ? null : item.domesticAvailableStock,
            china: uncertain ? null : item.chinaAvailableStock, pipeline: uncertain ? null : item.pipelineQuantity,
            target: uncertain ? null : item.targetStockQuantity, recommended: uncertain ? null : item.recommendedQuantity,
            reason: typeof reason === 'string' ? reason : [reason?.main, reason?.detail].filter(Boolean).join(' · ').replace(/(\d)개/g, '$1'),
            relatedOption: item.relatedOption,
          }
        })
        const shown = new Set(rows.map((row) => row.sku))
        for (const row of unknownRows) if (!shown.has(row.sku)) rows.push({
          sku: row.sku, productName: row.productName, optionName: row.optionName, outgoing: row.todayOutbound,
          domestic: null, china: null, pipeline: null, target: null, recommended: null,
          reason: '국내 재고 확인 필요', relatedOption: false,
        })
        return { kind: 'total' as const, total, purchase: { status: 'ready' as const, rows } }
      } catch (error) {
        console.error('short meeting purchase preview error:', error instanceof Error ? error.name : 'unknown error')
        return { kind: 'total' as const, total, purchase: { status: 'error' as const } }
      }
    }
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
        {meetingRound === 'total' && totalView === 'purchase' && <><input type="hidden" name="view" value="purchase" /><input type="hidden" name="targetMonths" value={targetStockMonths} /></>}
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
      {result.kind === 'legacy-missing' ? <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">선택한 이전 업로드 기록을 찾을 수 없습니다. 위 목록에서 다시 선택해 주세요.</p> : result.kind === 'total' ? <>
        <nav aria-label="당일 합계 보기" className="flex gap-2">{([['summary', '합계'], ['purchase', '발주']] as const).map(([view, label]) => <Link key={view} href={`/analytics/short-meeting?date=${encodeURIComponent(meetingDate)}&round=total&view=${view}&targetMonths=${targetStockMonths}`} aria-current={totalView === view ? 'page' : undefined} className={`rounded-md border px-3 py-2 text-sm ${totalView === view ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted'}`}>{label}</Link>)}</nav>
        {totalView === 'summary' ? <ShortMeetingDayTotal data={result.total} meetingDate={meetingDate} isToday={meetingDate === todayInSeoul()} /> : result.purchase?.status === 'ready' ? <>
          <p className="rounded-md border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">발주검토와 동일한 추천 규칙으로 계산하며 예산은 적용하지 않습니다. 국내 예상 재고에는 1창고·쿠팡·2창고가 포함되고, 중국재고와 진행 발주도 발주검토 기준을 사용하므로 합계 탭과 재고 범위가 다를 수 있습니다. 1차·2차 당일 출고수량은 예상 계산에만 반영하며 실제 재고나 발주 기록은 변경하지 않습니다. 출고가 이미 현재고에 반영되었다면 중복 차감될 수 있습니다.</p>
          <form action="/analytics/short-meeting" className="flex flex-wrap items-end gap-2"><input type="hidden" name="date" value={meetingDate} /><input type="hidden" name="round" value="total" /><input type="hidden" name="view" value="purchase" /><label className="grid gap-1 text-sm">목표 재고 기간 (개월)<input type="number" name="targetMonths" min="0.1" max="12" step="0.1" defaultValue={targetStockMonths} className="h-9 w-28 rounded-md border bg-background px-3" /></label><button type="submit" className="h-9 rounded-md border px-3 text-sm">다시 계산</button><Link href="/purchasing/purchases" className="px-2 py-2 text-sm underline underline-offset-2">발주검토 열기</Link></form>
          <ShortMeetingPurchase rows={result.purchase.rows} meetingDate={meetingDate} firstRoundOnly={!result.total.secondAvailable} />
        </> : <p role="status" className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{result.purchase?.status === 'forbidden' ? '발주 추천을 보려면 발주검토 메뉴 권한이 필요합니다.' : result.purchase?.status === 'historical' ? '과거 주문서와 현재 재고를 섞어 발주량을 계산하지 않습니다. 오늘 날짜를 선택해 주세요.' : result.purchase?.status === 'incomplete' ? '1차 주문서를 반영한 후 발주 추천을 확인할 수 있습니다.' : '발주 추천을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.'}</p>}
      </> : <>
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
