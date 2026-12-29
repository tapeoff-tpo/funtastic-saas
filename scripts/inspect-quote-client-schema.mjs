// Read-only diagnostic. BUILD_DATABASE_URL must explicitly target the build database.
import postgres from 'postgres'

if (!process.env.BUILD_DATABASE_URL) throw new Error('BUILD_DATABASE_URL required')
const sql = postgres(process.env.BUILD_DATABASE_URL, {
  max: 1,
  prepare: false,
  connection: { default_transaction_read_only: 'on' },
})
try {
  await sql.begin('isolation level repeatable read read only', async tx => {
    const columns = await tx`
      SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
             a.attnotnull AS required, pg_get_expr(d.adbin, d.adrelid) AS default_expression
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
      WHERE n.nspname = 'public' AND c.relname = 'quote_clients'
        AND a.attname = 'client_group' AND NOT a.attisdropped
    `
    // Avoid querying or printing customer values. The count informs whether a
    // proposed NOT NULL change would need a separate data-preservation plan.
    const [{ null_count }] = columns.length ? await tx`
      SELECT count(*)::int AS null_count FROM public.quote_clients WHERE client_group IS NULL
    ` : [{ null_count: null }]
    console.log(JSON.stringify({ columns, null_count }))
  })
} finally {
  await sql.end()
}
