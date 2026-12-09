const weekdays = ['일', '월', '화', '수', '목', '금', '토']
const arrivalOffsets: Partial<Record<number, number>> = { 1: 4, 3: 6, 5: 5 }

export function expectedInboundDate(shipmentDate?: string | null) {
  if (!shipmentDate) return null
  const date = new Date(shipmentDate + 'T00:00:00Z')
  const offset = arrivalOffsets[date.getUTCDay()]
  if (offset === undefined) return null
  date.setUTCDate(date.getUTCDate() + offset)
  return date.toISOString().slice(0, 10)
}

export function inboundDateTitle(date: string) {
  const weekday = weekdays[new Date(date + 'T00:00:00Z').getUTCDay()]
  return `${Number(date.slice(5, 7))}월 ${date.slice(8, 10)}일 (${weekday}) 입고리스트`
}
