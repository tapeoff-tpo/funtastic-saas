import { readFile } from 'node:fs/promises'
import postgres from 'postgres'

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL이 필요합니다.')
const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1 })
try {
  await sql.unsafe(await readFile(new URL('../supabase/migrations/20261130000000_ssj_fund_events.sql', import.meta.url), 'utf8'))
  const remittanceMigration = await readFile(new URL('../supabase/migrations/20261204021036_ssj_remittance_conversion.sql', import.meta.url), 'utf8')
  await sql.begin(async (tx) => {
    await tx`SET LOCAL lock_timeout = '5s'`
    const [existing] = await tx`
      SELECT data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'ssj_fund_events' AND column_name = 'remittance_conversion'
    `
    if (existing?.data_type === 'jsonb') return
    if (existing) throw new Error('SSJ 입금 환산 열의 유형을 확인해 주세요.')

    await tx`LOCK TABLE public.ssj_fund_events IN ACCESS EXCLUSIVE MODE`
    const totals = () => tx`
      SELECT count(*)::text AS entries, sum(account_cents)::text AS account, sum(debt_cents)::text AS debt
      FROM public.ssj_fund_events
    `
    const [before] = await totals()
    await tx.unsafe(remittanceMigration)
    const [after] = await totals()
    if (before.entries !== after.entries || before.account !== after.account || before.debt !== after.debt) {
      throw new Error('SSJ 장부 행 수 또는 잔액 합계가 변경되었습니다.')
    }
  })
  console.log('SSJ 입금 환산 스키마 준비 완료. 기존 장부 보존 확인.')
} finally {
  await sql.end()
}
