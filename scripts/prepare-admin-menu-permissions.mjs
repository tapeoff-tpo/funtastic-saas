// Production builds must never execute DDL, privilege mutations, or seed writes.
// On Vercel (or when RUN_DB_PREFLIGHT=1 is set), run only the read-only Aiven
// schema/privilege/seed preflight check before `next build`.
if (process.env.VERCEL === '1' || process.env.RUN_DB_PREFLIGHT === '1') {
  await import('./verify-readonly-build.mjs')
}
