import { readFile } from 'node:fs/promises'
import postgres from 'postgres'

const [manifestPath] = process.argv.slice(2)
if (!manifestPath || !process.env.DATABASE_URL) throw new Error('Manifest path and DATABASE_URL are required.')
const rounds = JSON.parse(await readFile(manifestPath, 'utf8'))
if (!Array.isArray(rounds) || !rounds.length) throw new Error('No historical rounds were found.')
const keys = new Set()
for (const round of rounds) {
  if (!/^2026-\d{2}-\d{2}$/.test(round.date) || !round.key || keys.has(round.key)) {
    throw new Error('The manifest contains a missing or duplicate round key, or an invalid date.')
  }
  keys.add(round.key)
}
rounds.sort((left, right) => right.date.localeCompare(left.date))
const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false })
try {
  const result = await sql.begin(async (tx) => {
    const [owner] = await tx`
      SELECT COALESCE(
        (SELECT id FROM user_profiles WHERE deactivated_at IS NULL
          AND (email ILIKE 'admin123%' OR display_name ILIKE 'admin123%') ORDER BY created_at LIMIT 1),
        (SELECT user_id FROM marketplace_connections ORDER BY created_at LIMIT 1),
        (SELECT user_id FROM orders ORDER BY created_at LIMIT 1),
        (SELECT user_id FROM products ORDER BY created_at LIMIT 1)
      ) AS id
    `
    if (!owner?.id) throw new Error('The shared operational workspace owner could not be resolved.')
    await tx.file(new URL('../src/lib/db/migrations/0065_historical_trade_rounds.sql', import.meta.url).pathname)
    const inserted = await tx`
      INSERT INTO historical_trade_rounds (user_id, source_key, shipment_date, record)
      SELECT ${owner.id}, entry->>'key', (entry->>'date')::date, entry
      FROM jsonb_array_elements(${tx.json(rounds)}::jsonb) AS entry
      ON CONFLICT (user_id, source_key) DO NOTHING
      RETURNING source_key
    `
    const [counts] = await tx`
      SELECT count(*)::int AS rounds,
        count(*) FILTER (WHERE record->'cost' <> 'null'::jsonb)::int AS rounds_with_cost,
        sum(COALESCE(jsonb_array_length(record->'cost'->'rows'), 0))::int AS cost_rows,
        sum(jsonb_array_length(record->'documents'))::int AS document_entries
      FROM historical_trade_rounds WHERE user_id = ${owner.id} AND source_key = ANY(${[...keys]}::text[])
    `
    if (counts.rounds !== keys.size) throw new Error('Historical round count did not match the manifest.')
    return { inserted: inserted.length, ...counts }
  })
  console.log(result)
} finally {
  await sql.end()
}
