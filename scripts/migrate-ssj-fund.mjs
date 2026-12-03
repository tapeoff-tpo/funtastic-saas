import { readFile } from 'node:fs/promises'
import postgres from 'postgres'

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL이 필요합니다.')
const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1 })
try {
  await sql.unsafe(await readFile(new URL('../supabase/migrations/20261130000000_ssj_fund_events.sql', import.meta.url), 'utf8'))
} finally {
  await sql.end()
}
