'use client'

import type { ShortMeetingRow } from '@/lib/analytics/short-meeting'
import { ShortMeetingTable, type ShortMeetingTotalDetails } from './short-meeting-table'

export type ShortMeetingDayTotalData = ShortMeetingTotalDetails & {
  rows: ShortMeetingRow[]
  sheetStatus: 'available' | 'unavailable'
  calculatedAt: string | null
}

export function ShortMeetingDayTotal({ data, meetingDate, isToday }: { data: ShortMeetingDayTotalData; meetingDate: string; isToday: boolean }) {
  const complete = data.firstAvailable && data.secondAvailable
  const time = data.calculatedAt ? new Date(data.calculatedAt) : null
  const timeLabel = time && !Number.isNaN(time.valueOf())
    ? new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(time)
    : null

  return (
    <div className="space-y-3">
      <p className="rounded-md border bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
        기준일: {meetingDate}{timeLabel && <> · 조회 시각: {timeLabel}</>} · 국내 재고는 조회 시점의 가용재고입니다.{!isToday && ' 과거 시점의 실제 재고가 아닌 현재 조회 시점 기준 예상입니다.'} 예상 출고 후 재고 = 현재 가용재고 − 1차·2차 당일 출고수량입니다. 실제 재고를 차감하지 않으며, 출고가 이미 현재고에 반영된 경우 중복 차감될 수 있습니다.
        {' '}재고 위험 필터에는 예상 재고 소진·7일 이내 위험, 품절리스트 등록 상품과 재고 또는 평균 확인이 필요한 상품이 포함됩니다.
      </p>
      {!complete && <p role="status" className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{!data.firstAvailable && !data.secondAvailable ? '1차와 2차 주문서가 미반영되어 당일 합계와 예상 재고를 확인할 수 없습니다.' : `${data.firstAvailable ? '2차' : '1차'} 주문서가 미반영되어 당일 합계와 예상 재고를 확인할 수 없습니다.`} 재고 위험 필터는 두 차수 반영 후 사용할 수 있습니다.</p>}
      {data.sheetStatus === 'unavailable' && data.rows.length > 0 && <p role="alert" className="rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">품절 구글시트를 불러오지 못해 품절 여부를 확인할 수 없습니다.</p>}
      <ShortMeetingTable rows={data.rows} sheetStatus={data.sheetStatus} totalDetails={{ quantities: data.quantities, firstAvailable: data.firstAvailable, secondAvailable: data.secondAvailable }} />
    </div>
  )
}
