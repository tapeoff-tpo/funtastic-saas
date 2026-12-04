import type { getConfirmedShipmentCost, ShipmentCostHistoryRow } from '@/lib/purchasing/shipment-cost-store'

const cny = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 4 })
const number = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 })
const won = (value: number) => `${number.format(value)}원`
const signed = (value: number) => `${value >= 0.005 ? '+' : ''}${won(Math.abs(value) < 0.005 ? 0 : value)}`

function difference(current: number, previous: number) {
  const delta = current - previous
  const percent = previous > 0 ? delta / previous * 100 : null
  return `${signed(delta)}${percent === null ? '' : ` (${percent >= 0.005 ? '+' : ''}${number.format(Math.abs(percent) < 0.005 ? 0 : percent)}%)`}`
}

export function ShipmentCostAnalysis({ confirmed, history, works, masterPrices }: {
  confirmed: NonNullable<Awaited<ReturnType<typeof getConfirmedShipmentCost>>>
  history: readonly ShipmentCostHistoryRow[]
  works: ReadonlyMap<string, number>
  masterPrices: ReadonlyMap<string, { unitPriceCny: number | null }>
}) {
  const previousBySku = new Map<string, ShipmentCostHistoryRow>()
  for (const entry of history) {
    const sku = entry.sku.trim()
    if (!previousBySku.has(sku)) previousBySku.set(sku, entry)
  }

  return <section className="space-y-3 rounded-lg border bg-background p-4" aria-label="확정 원가 분석">
    <h2 className="text-lg font-semibold">확정 원가 분석</h2>
    <p className="text-sm text-muted-foreground">
      {confirmed.date} · B/L {confirmed.bl} · 적용 환율 {won(confirmed.inputs.exchangeRate)}/위안 · 배분 부대비용 {won(confirmed.result.distributable)}
    </p>
    <p className="text-sm text-muted-foreground">같은 품목의 직전 확정 회차와 개당 매입액 및 부대비용을 비교합니다. 위안화 매입단가는 수수료와 부대비용을 더하기 전의 개당 금액입니다.</p>
    <div className="overflow-auto">
      <table className="w-full text-left text-sm">
        <thead className="bg-muted"><tr>
          {['품목', '웍스 위안화 기준', '이번 매입단가 (위안)', '이번 단위원가', '웍스 기준 원가', '직전 회차 원가', '직전 대비 변동 내역'].map((label) =>
            <th key={label} className="whitespace-nowrap p-2">{label}</th>)}
        </tr></thead>
        <tbody>{confirmed.result.rows.map((row) => {
          const sku = row.sku.trim()
          const previous = previousBySku.get(sku)
          const worksCost = works.get(sku)
          const masterCny = masterPrices.get(sku)?.unitPriceCny
          const currentCny = confirmed.purchasePricesCny[sku]
          const deltaCny = masterCny != null && currentCny != null
            ? Number((currentCny - masterCny).toFixed(4)) : null
          const goodsDelta = previous?.quantity && previous.goods != null ? row.goods / row.quantity - previous.goods / previous.quantity : null
          const allocatedDelta = previous?.quantity && previous.allocated != null ? row.allocated / row.quantity - previous.allocated / previous.quantity : null
          return <tr key={row.sku} className="border-t align-top">
            <td className="p-2">{row.name}<div className="text-xs text-muted-foreground">{row.sku}</div></td>
            <td className="whitespace-nowrap p-2">{masterCny == null ? '미입력' : `${cny.format(masterCny)} 위안`}</td>
            <td className="whitespace-nowrap p-2">
              {currentCny == null ? '확정 단가 없음' : `${cny.format(currentCny)} 위안`}
              {deltaCny !== null && <div className="text-xs text-muted-foreground">
                웍스 대비 {deltaCny > 0 ? '+' : ''}{cny.format(deltaCny)} 위안
              </div>}
            </td>
            <td className="whitespace-nowrap p-2 font-medium">{won(row.unitCost)}</td>
            <td className="whitespace-nowrap p-2">{worksCost === undefined ? '미입력' : <>
              <div>{won(worksCost)}</div><div className="text-xs text-muted-foreground">{difference(row.unitCost, worksCost)}</div>
            </>}</td>
            <td className="whitespace-nowrap p-2">{previous ? <>
              <div>{won(previous.unitCost)} · {difference(row.unitCost, previous.unitCost)}</div>
              <div className="text-xs text-muted-foreground">{previous.date} · {previous.bl}</div>
            </> : '확정 이력 없음'}</td>
            <td className="p-2">{goodsDelta !== null && allocatedDelta !== null ? <>
              <div>개당 매입액 {signed(goodsDelta)} · 개당 부대비용 {signed(allocatedDelta)}</div>
              {previous?.exchangeRate != null && previous.exchangeRate !== confirmed.inputs.exchangeRate &&
                <div className="text-xs text-muted-foreground">적용 환율 {won(previous.exchangeRate)} → {won(confirmed.inputs.exchangeRate)}/위안</div>}
              {previous?.cbm != null && <div className="text-xs text-muted-foreground">
                개당 배분 CBM {(previous.cbm / previous.quantity).toFixed(4)} → {(row.cbm / row.quantity).toFixed(4)}
              </div>}
            </> : <span className="text-muted-foreground">직전 매입액·부대비용 상세 없음</span>}</td>
          </tr>
        })}</tbody>
      </table>
    </div>
  </section>
}
