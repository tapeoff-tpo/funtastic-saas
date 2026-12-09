import Link from 'next/link'
import { client } from '@/lib/db'

const pages = {
  'import-documents': '무역서류',
  'shipment-costs': '원가계산',
  'shipment-cost-analysis': '원가분석',
}

type Page = keyof typeof pages
type Calculation = {
  rate?: number; invoice?: string; gross?: number; vat?: number; domestic?: number | null; pool?: number
  baseCbm?: number; finalCbm?: number; billed?: number; issues: string[]
  rows: { sku: string; name: string; option: string; qty: number; base: number; extra: number; freight: number; unitCny: number | null; unitKrw: number | null; reference: number | null }[]
}
type CostLine = { row: number; sku: string; product: string; option: string; quantity: number; unitCostKrw: number; purchaseCny: number | null }
type Round = {
  weeklyCalculation?: Calculation
  recalculation?: Calculation
  folder: string
  documents: { name: string; kind: string }[]
  forwarder: { bl: string }[]
  cost: { file: string; rows: CostLine[]; missing: { sku: string }[] } | null
  candidates: { file: string }[]
  errors: string[]
  note?: string
}
const format = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 })
const historyUrl = (page: Page, key = 'all') => `/purchasing/${page}?history=${encodeURIComponent(key)}`

export function HistoricalTradeLink({ page }: { page: Page }) {
  return <Link className="text-sm underline" href={historyUrl(page)}>과거 회차</Link>
}

export function mergeTradeRoundList<T extends { date: string | null }>(current: T[], imported: T[]) {
  return [...current, ...imported].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
}

function importedRoundLabel(date: string, folder: string) {
  const region = folder.replace(/^\d{6}(?!\d)\s*[-_·]?\s*/u, '').trim()
  return region && region !== folder ? `${date} · ${region}` : date
}

export async function listImportedTradeRounds(userId: string, analysis = false) {
  const [table] = await client<{ available: boolean }[]>`SELECT to_regclass('historical_trade_rounds') IS NOT NULL AS available`
  if (!table?.available) return []
  const rounds = await client<{ id: string; label: string; date: string; hasCost: boolean; week: string | null; rate: number | null; bl: string | null }[]>`
    SELECT 'imported:' || source_key AS id, record->>'folder' AS label, shipment_date::text AS date,
      record->'weeklyCalculation'->>'week' AS week,
      (record->'weeklyCalculation'->>'rate')::float8 AS rate,
      COALESCE(record->'documentData'->'forwarding'->>'bl', record->'forwarder'->0->>'bl') AS bl,
      jsonb_path_exists(COALESCE(record->'weeklyCalculation',record->'recalculation'), '$.rows[*] ? (@.unitKrw.type() == "number")') AS "hasCost"
    FROM historical_trade_rounds WHERE user_id = ${userId}
      AND (NOT ${analysis} OR jsonb_path_exists(COALESCE(record->'weeklyCalculation',record->'recalculation'), '$.rows[*] ? (@.unitKrw.type() == "number")'))
    ORDER BY shipment_date DESC, source_key
  `
  const byLabel = new Map<string, Array<(typeof rounds)[number]>>()
  for (const round of rounds) {
    if (round.id.startsWith('imported:manual:')) continue
    const label = importedRoundLabel(round.date, round.label)
    const entries = byLabel.get(label) ?? []
    entries.push(round)
    byLabel.set(label, entries)
  }
  return rounds.map((round) => {
    if (round.id.startsWith('imported:manual:')) return round
    const label = importedRoundLabel(round.date, round.label)
    const sameLabel = byLabel.get(label)!
    const identifier = sameLabel.length > 1
      ? round.bl && sameLabel.filter((entry) => entry.bl === round.bl).length === 1
        ? round.bl : `회차 ${sameLabel.indexOf(round) + 1}`
      : ''
    return { ...round, label: identifier ? `${label} · ${identifier}` : label }
  })
}

export async function HistoricalTradeRounds({ page, userId, selection }: { page: Page; userId: string; selection: string }) {
  selection = selection.replace(/^imported:/, '')
  const rounds = await client<{ source_key: string; folder: string; has_cost: boolean }[]>`
    SELECT source_key, record->>'folder' AS folder, record->'cost' <> 'null'::jsonb AS has_cost
    FROM historical_trade_rounds WHERE user_id = ${userId}
    ORDER BY shipment_date DESC, source_key
  `
  const [selected] = selection === 'all' ? [] : await client<{ record: Round }[]>`
    SELECT record FROM historical_trade_rounds WHERE user_id = ${userId} AND source_key = ${selection}
  `
  const round = selected?.record
  const calculation = round?.weeklyCalculation ?? round?.recalculation
  const previous = page === 'shipment-cost-analysis' && round?.cost ? await client<{ sku: string; date: string; amount: number }[]>`
    SELECT DISTINCT ON (line->>'sku') line->>'sku' AS sku, shipment_date::text AS date,
      SUM((line->>'unitCostKrw')::numeric * (line->>'quantity')::numeric)
      / NULLIF(SUM((line->>'quantity')::numeric), 0) AS amount
    FROM historical_trade_rounds, LATERAL jsonb_array_elements(record->'cost'->'rows') AS line
    WHERE user_id = ${userId} AND shipment_date < (
      SELECT shipment_date FROM historical_trade_rounds WHERE user_id = ${userId} AND source_key = ${selection}
    ) AND line->>'sku' = ANY(${round.cost.rows.map(({ sku }) => sku)}::text[])
    GROUP BY line->>'sku', shipment_date, source_key
    ORDER BY line->>'sku', shipment_date DESC, source_key
  ` : []
  const bySku = new Map(previous.map((item) => [item.sku, item]))
  return <div className="space-y-4">
    <header className="flex items-center justify-between">
      <h1 className="text-2xl font-semibold">과거 회차 · {pages[page]}</h1>
      <Link className="text-sm underline" href={`/purchasing/${page}`}>현재 회차</Link>
    </header>
    <div className="grid gap-4 lg:grid-cols-[17rem_minmax(0,1fr)]">
      <nav aria-label="과거 회차 목록" className="max-h-[75vh] overflow-auto rounded-lg border bg-background">
        {rounds.map(({ source_key, folder, has_cost }) => <Link key={source_key}
          aria-current={source_key === selection ? 'page' : undefined}
          className={`flex justify-between gap-2 border-b px-3 py-2 text-sm hover:bg-muted ${source_key === selection ? 'bg-muted' : ''}`}
          href={historyUrl(page, source_key)}><span>{folder}</span><span className="text-muted-foreground">{has_cost ? '원가표 있음' : '검토 필요'}</span></Link>)}
      </nav>
      <section className="min-w-0 space-y-3 rounded-lg border bg-background p-4">
        {!round ? <p className="text-sm text-muted-foreground">{selection === 'all' ? '목록에서 회차를 선택하세요.' : '회차를 찾을 수 없습니다.'}</p> : <>
          <h2 className="font-semibold">{round.folder}</h2>
          {round.forwarder.length > 0 && <p className="text-sm">B/L {round.forwarder.map(({ bl }) => bl).join(' · ')}</p>}
          {round.note && <p role="note" className="text-sm text-amber-800">{round.note}</p>}
          {page === 'import-documents' ? <ul className="divide-y text-sm" aria-label="공유폴더 원본 파일 목록">
            {round.documents.map(({ name }) => <li className="break-all py-2" key={name}>{name}</li>)}
          </ul> : calculation ? <>
            <Link className="text-sm underline" href={historyUrl('shipment-cost-analysis', selection)}>원가분석 대시보드</Link>
            {calculation.rate != null && <p>주간 환율 {calculation.rate.toFixed(2)}원/위안</p>}
            {calculation.issues.map(issue => <p key={issue} className="text-sm text-amber-800">{issue}</p>)}
            <div className="overflow-auto"><table className="w-full text-left text-sm [&_td]:p-2 [&_th]:p-2">
              <thead><tr><th>품목코드</th><th>상품 / 옵션</th><th>수량</th><th>배분 운임</th><th>개당 원가</th></tr></thead>
              <tbody>{calculation.rows.map(row => <tr key={row.sku} className="border-b"><td>{row.sku}</td><td>{row.name} {row.option}</td><td>{format.format(row.qty)}</td><td>{format.format(row.freight)}원</td><td>{row.unitKrw == null ? '미산출' : format.format(row.unitKrw) + '원'}</td></tr>)}</tbody>
            </table></div>
          </> : round.cost ? <>
            <p className="text-sm">{round.cost.file} · 원가 {round.cost.rows.length}행{round.cost.missing.length ? ` · 원가 빈 행 ${round.cost.missing.length}개` : ''}</p>
            <div className="overflow-auto">
              <table className="w-full whitespace-nowrap text-left text-sm [&_td]:p-2 [&_th]:p-2">
                <thead className="bg-muted"><tr>
                  <th>품목코드</th><th>상품명 / 옵션</th><th>수량</th><th>매입단가 (元)</th><th>개당 원가 (₩)</th>
                  {page === 'shipment-cost-analysis' && <><th>이전 원가 (₩)</th><th>차이 (₩)</th></>}
                </tr></thead>
                <tbody>{round.cost.rows.map((row) => {
                  const prior = bySku.get(row.sku)
                  return <tr key={row.row} className="border-b">
                    <td>{row.sku}</td><td>{[row.product, row.option].filter(Boolean).join(' / ')}</td><td>{format.format(row.quantity)}</td>
                    <td>{row.purchaseCny === null ? '' : format.format(row.purchaseCny)}</td><td>{format.format(row.unitCostKrw)}</td>
                    {page === 'shipment-cost-analysis' && <><td>{prior && `${format.format(prior.amount)} (${prior.date})`}</td><td>{prior && format.format(row.unitCostKrw - prior.amount)}</td></>}
                  </tr>
                })}</tbody>
              </table>
            </div>
          </> : <div className="space-y-2 text-sm text-muted-foreground">
            <p>{round.candidates.length > 1 ? '원가표 버전 간 계산값이 달라 검토가 필요합니다.' : '확인된 회차 원가표가 없습니다.'}</p>
            {[...round.candidates.map(({ file }) => file), ...round.errors].map((file) => <p key={file}>{file}</p>)}
          </div>}
        </>}
      </section>
    </div>
  </div>
}
