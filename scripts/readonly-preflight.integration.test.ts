import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import postgres from 'postgres'

const ownerUrl = process.env.AIVEN_TEST_DATABASE_URL
const readerUrl = process.env.AIVEN_TEST_READER_URL

function isSafeLocalPostgresUrl(url: string | undefined): url is string {
  if (!url) return false
  try {
    const parsed = new URL(url)
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'
  } catch {
    return false
  }
}

const enabled = isSafeLocalPostgresUrl(ownerUrl) && isSafeLocalPostgresUrl(readerUrl)
const run = enabled ? describe : describe.skip

run('Aiven PostgreSQL 18.6 read-only preflight verification', () => {
  const db = postgres(ownerUrl!, { max: 1 })
  const check = (extraEnv: Record<string, string> = {}) =>
    spawnSync('node', ['scripts/verify-readonly-build.mjs'], {
      env: {
        ...process.env,
        DATABASE_URL: readerUrl!,
        BUILD_DATABASE_URL: readerUrl!,
        VERCEL_ENV: 'preview',
        ...extraEnv,
      },
      encoding: 'utf8',
    })

  afterAll(async () => {
    await db`REVOKE ALL ON TABLE quote_clients FROM PUBLIC`
    await db`REVOKE SELECT (id) ON quote_clients FROM PUBLIC`
    await db.end()
  })

  it('passes cleanly on restored Aiven PG 18.6 with production seed check using a read-only role', () => {
    const res = check({ VERCEL_ENV: 'production' })
    expect(res.status, res.stderr).toBe(0)
    expect(res.stdout).toContain('Read-only Aiven build preflight passed')
  })

  it('rejects PUBLIC table and column privilege grants on restricted tables', async () => {
    await db`GRANT SELECT (id) ON quote_clients TO PUBLIC`
    try {
      const denied = check()
      expect(denied.status).not.toBe(0)
      expect(denied.stderr).toContain('unexpected column privileges: PUBLIC/quote_clients')
    } finally {
      await db`REVOKE SELECT (id) ON quote_clients FROM PUBLIC`
    }

    await db`GRANT SELECT ON app_auth_accounts TO PUBLIC`
    try {
      const denied = check()
      expect(denied.status).not.toBe(0)
      expect(denied.stderr).toContain('unexpected table privileges: PUBLIC/app_auth_accounts')
    } finally {
      await db`REVOKE SELECT ON app_auth_accounts FROM PUBLIC`
    }

    expect(check().status).toBe(0)
  })

  it('rejects missing required column without applying DDL', async () => {
    await db`ALTER TABLE saas_china_shipment_purchase_allocations RENAME COLUMN inspection_boxes TO fixture_inspection_boxes`
    try {
      const denied = check()
      expect(denied.status).not.toBe(0)
      expect(denied.stderr).toContain('missing column: saas_china_shipment_purchase_allocations.inspection_boxes')
      const [row] = await db`
        SELECT count(*)::int AS n
        FROM information_schema.columns
        WHERE table_name = 'saas_china_shipment_purchase_allocations'
          AND column_name = 'inspection_boxes'
      `
      expect(row.n).toBe(0)
    } finally {
      await db`ALTER TABLE saas_china_shipment_purchase_allocations RENAME COLUMN fixture_inspection_boxes TO inspection_boxes`
    }
    expect(check().status).toBe(0)
  })

  it('rejects index definition, column type, RLS, and CHECK constraint drift', async () => {
    await db`DROP INDEX quote_clients_user_name_idx`
    await db`CREATE INDEX quote_clients_user_name_idx ON quote_clients (id)`
    try {
      expect(check().stderr).toContain('index definition differs')
    } finally {
      await db`DROP INDEX quote_clients_user_name_idx`
      await db`CREATE INDEX quote_clients_user_name_idx ON quote_clients (user_id, client_name)`
    }

    await db`ALTER TABLE quote_clients ALTER COLUMN client_group TYPE varchar(100)`
    try {
      expect(check().stderr).toContain('column definition differs')
    } finally {
      await db`ALTER TABLE quote_clients ALTER COLUMN client_group TYPE text`
    }

    await db`ALTER TABLE quote_clients DISABLE ROW LEVEL SECURITY`
    try {
      expect(check().stderr).toContain('missing table or RLS: quote_clients')
    } finally {
      await db`ALTER TABLE quote_clients ENABLE ROW LEVEL SECURITY`
    }

    try {
      await db`ALTER TABLE ssj_fund_events DROP CONSTRAINT ssj_fund_events_kind_check`
      await db`ALTER TABLE ssj_fund_events ADD CONSTRAINT ssj_fund_events_kind_check CHECK (kind IN ('opening', 'advance', 'remittance')) NOT VALID`
      expect(check().stderr).toContain('constraint differs: ssj_fund_events')
    } finally {
      await db`ALTER TABLE ssj_fund_events DROP CONSTRAINT IF EXISTS ssj_fund_events_kind_check`
      await db`ALTER TABLE ssj_fund_events ADD CONSTRAINT ssj_fund_events_kind_check CHECK (kind IN ('opening', 'advance', 'remittance', 'other'))`
    }

    expect(check().status).toBe(0)
  })

  it('rejects isolated prebuilt invocation if runtime DATABASE_URL is leaked into build env', () => {
    const res = spawnSync('node', ['scripts/build-isolated-prebuilt.mjs'], {
      env: {
        ...process.env,
        BUILD_DATABASE_URL: readerUrl!,
        DATABASE_URL: ownerUrl!,
      },
      encoding: 'utf8',
    })
    expect(res.status).not.toBe(0)
    expect(res.stderr).toContain('runtime DATABASE_URL must not be present')
  })
})
