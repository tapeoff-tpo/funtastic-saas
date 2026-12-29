import postgres from 'postgres'
import { readdir, readFile } from 'node:fs/promises'

const connectionString = process.env.BUILD_DATABASE_URL || process.env.DATABASE_URL
if (!connectionString) {
  throw new Error('BUILD_DATABASE_URL or DATABASE_URL required for read-only verification')
}

const sql = postgres(connectionString, {
  max: 1,
  prepare: false,
  connection: { default_transaction_read_only: 'on' },
})

const requiredTables = [
  'user_menu_permissions',
  'purchase_inspection_label_files',
  'purchase_inspection_issues',
  'purchase_inspection_issue_attachments',
  'quote_clients',
  'quote_sales',
  'quote_sale_items',
  'quote_sale_attachments',
  'quotes',
  'quote_items',
  'inventory_month_end_imports',
  'inventory_month_end_stock',
  'ssj_fund_events',
  'ssj_fund_bulk_payments',
  'app_auth_accounts',
  'app_auth_identities',
  'app_auth_sessions',
  'app_auth_password_tokens',
  'app_auth_login_limits',
  'claims',
  'inquiries',
]

// Tables that must never grant table-level or column-level privileges to PUBLIC
// (or legacy Supabase roles if any still exist in the cluster).
const restrictedTables = [
  'purchase_inspection_issues',
  'purchase_inspection_issue_attachments',
  'quote_clients',
  'quote_sales',
  'quote_sale_items',
  'quote_sale_attachments',
  'quotes',
  'quote_items',
  'inventory_month_end_imports',
  'inventory_month_end_stock',
  'ssj_fund_events',
  'ssj_fund_bulk_payments',
  'app_auth_accounts',
  'app_auth_identities',
  'app_auth_sessions',
  'app_auth_password_tokens',
  'app_auth_login_limits',
  'claims',
  'inquiries',
]

const columns = [
  ['user_menu_permissions', 'can_delete_purchases'],
  ['user_menu_permissions', 'new_products_read_only'],
  ['user_menu_permissions', 'read_only_menus'],
  ['purchase_request_items', 'purchase_inspection'],
  ['saas_china_shipment_purchase_allocations', 'inspection_boxes'],
  ['quote_sales', 'client_id'],
  ['quote_sales', 'customer_id'],
  ['quotes', 'client_id'],
  ['quotes', 'customer_id'],
  ['quote_clients', 'client_group'],
  ['quote_clients', 'funtastic_id'],
  ['ssj_fund_events', 'remittance_conversion'],
  ['ssj_fund_events', 'voided_at'],
  ['ssj_fund_events', 'voided_by'],
]

try {
  await sql.begin('isolation level repeatable read read only', async (tx) => {
    // Generated from PostgreSQL 18 baseline; minimum read-only structural contract
    // for Aiven PostgreSQL 18.6 + AUTH_PROVIDER=local. Never executes DDL or DML.
    const contract = JSON.parse(
      await readFile(new URL('./cs-preflight-schema.json', import.meta.url), 'utf8'),
    )
    const contractTables = [...new Set(contract.cols.map((c) => c.tbl))]
    const actualCols = await tx`
      SELECT c.relname AS tbl, a.attname AS name,
             format_type(a.atttypid, a.atttypmod) AS type,
             a.attnotnull AS required,
             pg_get_expr(d.adbin, d.adrelid) AS def
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
      WHERE n.nspname = 'public'
        AND c.relname = ANY(${contractTables})
        AND a.attnum > 0
        AND NOT a.attisdropped
    `
    for (const expected of contract.cols) {
      const actual = actualCols.find((c) => c.tbl === expected.tbl && c.name === expected.name)
      if (
        !actual ||
        actual.type !== expected.type ||
        actual.required !== expected.required ||
        actual.def !== expected.def
      ) {
        if (expected.tbl === 'quote_clients' && expected.name === 'client_group') {
          // The build connection may be a protected Preview secret. Report only
          // schema metadata, never the URL, row values, or arbitrary SQL literals.
          const safeDefault = (value) => value === null ? null
            : /^''::(?:text|character varying)$/.test(value) ? value : 'other expression'
          console.error('quote_clients.client_group schema:', JSON.stringify(actual ? {
            type: actual.type,
            nullable: !actual.required,
            default: safeDefault(actual.def),
          } : { missing: true }))
        }
        throw new Error(`column definition differs: ${expected.tbl}.${expected.name}`)
      }
    }

    const constraints = await tx`
      SELECT c.relname AS tbl, con.contype AS type, pg_get_constraintdef(con.oid, true) AS def
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY(${contractTables})
    `
    for (const expected of contract.con) {
      if (!constraints.some((c) => c.tbl === expected.tbl && c.type === expected.type && c.def === expected.def)) {
        throw new Error(`constraint differs: ${expected.tbl}`)
      }
    }

    const indexNames = contract.idx.map((i) => i.name)
    const definitions = await tx`
      SELECT c.relname AS name, pg_get_indexdef(c.oid) AS def, i.indisvalid AS valid
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_index i ON i.indexrelid = c.oid
      WHERE n.nspname = 'public' AND c.relname = ANY(${indexNames})
    `
    for (const expected of contract.idx) {
      if (!definitions.some((i) => i.name === expected.name && i.valid && i.def === expected.def)) {
        throw new Error(`index definition differs: ${expected.name}`)
      }
    }

    const tables = await tx`
      SELECT tablename, rowsecurity
      FROM pg_tables
      WHERE schemaname = 'public' AND tablename = ANY(${requiredTables})
    `
    for (const name of requiredTables) {
      if (!tables.some((t) => t.tablename === name && t.rowsecurity)) {
        throw new Error(`missing table or RLS: ${name}`)
      }
    }

    // Check PUBLIC table and column privileges on restricted tables (Aiven local auth safe).
    const unsafePublicTables = await tx`
      SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = ANY(${restrictedTables})
        AND (
          has_table_privilege('public', c.oid, 'SELECT')
          OR has_table_privilege('public', c.oid, 'INSERT')
          OR has_table_privilege('public', c.oid, 'UPDATE')
          OR has_table_privilege('public', c.oid, 'DELETE')
          OR has_table_privilege('public', c.oid, 'TRUNCATE')
          OR has_table_privilege('public', c.oid, 'REFERENCES')
          OR has_table_privilege('public', c.oid, 'TRIGGER')
        )
    `
    if (unsafePublicTables.length) {
      throw new Error(`unexpected table privileges: PUBLIC/${unsafePublicTables[0].relname}`)
    }

    const unsafePublicColumns = await tx`
      SELECT c.relname, a.attname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE n.nspname = 'public'
        AND c.relname = ANY(${restrictedTables})
        AND (
          has_column_privilege('public', c.oid, a.attnum, 'SELECT')
          OR has_column_privilege('public', c.oid, a.attnum, 'INSERT')
          OR has_column_privilege('public', c.oid, a.attnum, 'UPDATE')
          OR has_column_privilege('public', c.oid, a.attnum, 'REFERENCES')
        )
    `
    if (unsafePublicColumns.length) {
      throw new Error(`unexpected column privileges: PUBLIC/${unsafePublicColumns[0].relname}.${unsafePublicColumns[0].attname}`)
    }

    // If legacy anon/authenticated roles still exist in the cluster, ensure they have no access either.
    const unsafeLegacyTables = await tx`
      SELECT r.rolname, c.relname
      FROM pg_roles r
      CROSS JOIN pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE r.rolname IN ('anon', 'authenticated')
        AND n.nspname = 'public'
        AND c.relname = ANY(${restrictedTables})
        AND (
          has_table_privilege(r.oid, c.oid, 'SELECT')
          OR has_table_privilege(r.oid, c.oid, 'INSERT')
          OR has_table_privilege(r.oid, c.oid, 'UPDATE')
          OR has_table_privilege(r.oid, c.oid, 'DELETE')
          OR has_table_privilege(r.oid, c.oid, 'TRUNCATE')
          OR has_table_privilege(r.oid, c.oid, 'REFERENCES')
          OR has_table_privilege(r.oid, c.oid, 'TRIGGER')
        )
    `
    if (unsafeLegacyTables.length) {
      throw new Error(`unexpected table privileges: ${unsafeLegacyTables[0].rolname}/${unsafeLegacyTables[0].relname}`)
    }

    const unsafeLegacyColumns = await tx`
      SELECT r.rolname, c.relname, a.attname
      FROM pg_roles r
      CROSS JOIN pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE r.rolname IN ('anon', 'authenticated')
        AND n.nspname = 'public'
        AND c.relname = ANY(${restrictedTables})
        AND (
          has_column_privilege(r.oid, c.oid, a.attnum, 'SELECT')
          OR has_column_privilege(r.oid, c.oid, a.attnum, 'INSERT')
          OR has_column_privilege(r.oid, c.oid, a.attnum, 'UPDATE')
          OR has_column_privilege(r.oid, c.oid, a.attnum, 'REFERENCES')
        )
    `
    if (unsafeLegacyColumns.length) {
      throw new Error(`unexpected column privileges: ${unsafeLegacyColumns[0].rolname}/${unsafeLegacyColumns[0].relname}.${unsafeLegacyColumns[0].attname}`)
    }

    const found = await tx`
      SELECT c.relname AS table_name,
             a.attname AS column_name,
             format_type(a.atttypid, a.atttypmod) AS data_type,
             NOT a.attnotnull AS is_nullable
      FROM pg_attribute a
      JOIN pg_class c ON c.oid = a.attrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = ANY(${[...new Set(columns.map((x) => x[0]).concat('claims'))]})
        AND a.attnum > 0
        AND NOT a.attisdropped
    `
    for (const [table, name] of columns) {
      if (!found.some((c) => c.table_name === table && c.column_name === name)) {
        throw new Error(`missing column: ${table}.${name}`)
      }
    }
    if (!found.some((c) => c.table_name === 'claims' && c.column_name === 'order_id' && c.is_nullable === true)) {
      throw new Error('claims.order_id must be nullable')
    }
    for (const [name, type] of [
      ['remittance_conversion', 'jsonb'],
      ['voided_at', 'timestamp with time zone'],
      ['voided_by', 'uuid'],
    ]) {
      if (!found.some((c) => c.table_name === 'ssj_fund_events' && c.column_name === name && c.data_type === type)) {
        throw new Error(`invalid SSJ type: ${name}`)
      }
    }

    const enums = await tx`
      SELECT t.typname, e.enumlabel
      FROM pg_enum e
      JOIN pg_type t ON t.oid = e.enumtypid
      WHERE (t.typname = 'purchase_request_status' AND e.enumlabel = 'inspecting')
         OR (t.typname = 'audit_action' AND e.enumlabel = 'account.menu_permissions_change')
    `
    if (enums.length !== 2) throw new Error('required enum values missing')

    const indexes = await tx`
      SELECT c.relname, i.indisvalid, i.indisunique
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname IN (
          'outbound_reflection_applied_user_sku_date_idx',
          'claims_marketplace_unique',
          'inquiries_user_market_external_uniq'
        )
    `
    if (
      !indexes.some((i) => i.relname === 'outbound_reflection_applied_user_sku_date_idx' && i.indisvalid) ||
      !indexes.some((i) => i.relname === 'claims_marketplace_unique' && i.indisvalid && i.indisunique) ||
      !indexes.some((i) => i.relname === 'inquiries_user_market_external_uniq' && i.indisvalid && i.indisunique)
    ) {
      throw new Error('required index missing or invalid')
    }

    if (process.env.VERCEL_ENV === 'production' || process.env.VERIFY_PRODUCTION_SEEDS === '1') {
      const [owner] = await tx`
        SELECT id FROM (
          (SELECT id, 0 AS priority, created_at FROM user_profiles WHERE deactivated_at IS NULL AND (email ILIKE 'admin123%' OR display_name ILIKE 'admin123%') ORDER BY created_at ASC LIMIT 1)
          UNION ALL
          (SELECT user_id AS id, 1 AS priority, created_at FROM marketplace_connections ORDER BY created_at ASC LIMIT 1)
          UNION ALL
          (SELECT user_id AS id, 2 AS priority, created_at FROM orders ORDER BY created_at ASC LIMIT 1)
          UNION ALL
          (SELECT user_id AS id, 3 AS priority, created_at FROM products ORDER BY created_at ASC LIMIT 1)
          UNION ALL
          (SELECT id, 4 AS priority, created_at FROM user_profiles WHERE role = 'super_admin' AND deactivated_at IS NULL ORDER BY created_at ASC LIMIT 1)
        ) owners ORDER BY priority, created_at ASC LIMIT 1
      `
      if (!owner) throw new Error('workspace owner missing')
      const directory = new URL('./inventory-month-end-seeds/', import.meta.url)
      for (const name of (await readdir(directory)).filter((x) => x.endsWith('.json')).sort()) {
        const envelope = JSON.parse(await readFile(new URL(name, directory), 'utf8'))
        const [row] = await tx`
          SELECT source_hash, row_count,
                 (SELECT count(*)::int FROM inventory_month_end_stock s WHERE s.user_id = i.user_id AND s.reference_month = i.reference_month) AS actual
          FROM inventory_month_end_imports i
          WHERE user_id = ${owner.id} AND reference_month = ${envelope.month}
        `
        if (!row || row.source_hash !== envelope.sourceHash || row.row_count !== row.actual) {
          throw new Error(`inventory seed missing or inconsistent: ${envelope.month}`)
        }
      }
    }
  })
  console.log('Read-only Aiven build preflight passed; no migrations or seeds applied.')
} finally {
  await sql.end()
}
