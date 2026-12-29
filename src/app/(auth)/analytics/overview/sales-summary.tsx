const money = (value: number) => `${Math.round(value).toLocaleString('ko-KR')}원`

export function SalesSummary({ sales, paidShippingFee }: { sales: number | null; paidShippingFee: number | null }) {
  const cards = [
    { label: '현 매출', value: sales == null || paidShippingFee == null ? '-' : money(sales + paidShippingFee) },
    { label: '출고완료 매출예상', value: '-' },
    { label: '현 매출 총 이익', value: '-' },
    { label: '매출 총 이익률', value: '-' },
    { label: '배송비 제외 현 매출', value: sales == null ? '-' : money(sales) },
    { label: '배송비 제외 현 이익금', value: '-' },
  ]
  return <section aria-label="매출 요약" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">{cards.map((card) => <div key={card.label} className="rounded-md border bg-card p-4"><div className="text-xs text-muted-foreground">{card.label}</div><div className="mt-2 text-xl font-semibold tabular-nums">{card.value}</div></div>)}</section>
}
