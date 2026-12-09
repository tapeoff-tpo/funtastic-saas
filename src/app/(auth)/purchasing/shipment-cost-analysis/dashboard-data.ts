import { client } from '@/lib/db'

export type CostPoint = { sku: string; name: string; option?: string; unitKrw: number | null; works?: number | null; freight: number; qty: number; unitCny?: number | null; cbm?: number | null }
export type CostRound = { id: string; date: string; label: string; rows: CostPoint[]; issues: string[] }

export async function loadCostRounds(owner: string): Promise<CostRound[]> {
  const [tables] = await client`select to_regclass('historical_trade_rounds') as archive, to_regclass('shipment_landed_costs') as live`
  const archive = tables.archive ? await client<CostRound[]>`
    select 'imported:' || source_key as id, shipment_date::text as date, record->>'folder' as label,
      coalesce(calc->'issues','[]') as issues,
      coalesce((select jsonb_agg(jsonb_build_object('sku',r->'sku','name',r->'name','option',r->'option',
        'unitKrw',r->'unitKrw','works',r->'works','qty',r->'qty','freight',r->'freight','unitCny',r->'unitCny',
        'cbm',(r->>'base')::numeric+(r->>'extra')::numeric))
        from jsonb_array_elements(calc->'rows') r),'[]') as rows
    from historical_trade_rounds cross join lateral (select coalesce(record->'weeklyCalculation', record->'recalculation') as calc) c
    where user_id=${owner}` : []
  const live = tables.live ? await client<CostRound[]>`
    select shipment_id::text as id,cost_date::text as date,bl as label,'[]'::jsonb as issues,
      (select jsonb_agg(jsonb_build_object('sku',r->'sku','name',r->'name','unitKrw',r->'unitCost',
        'qty',r->'quantity','freight',r->'allocated')) from jsonb_array_elements(result->'rows') r) as rows
    from shipment_landed_costs where user_id=${owner}` : []
  return [...archive,...live].sort((a,b)=>a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
}
