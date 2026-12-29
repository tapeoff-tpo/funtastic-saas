import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from './schema'
import {
  DATABASE_IDLE_SECONDS,
  SERVERLESS_IDLE_SESSION_TIMEOUT_MS,
} from './connection-lifecycle'

const connectionString = process.env.DATABASE_URL!
const isServerless = Boolean(process.env.VERCEL && process.env.VERCEL_REGION)
const applicationName = ['funtastic-saas', process.env.VERCEL_ENV ?? 'local', process.env.VERCEL_REGION ?? 'local', process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 8)].filter(Boolean).join(':').slice(0, 63)

const databaseGlobal = globalThis as typeof globalThis & { funtasticDatabaseClient?: ReturnType<typeof postgres> }
export const client = databaseGlobal.funtasticDatabaseClient ??= postgres(connectionString, {
  prepare: false,
  max: 1,
  idle_timeout: DATABASE_IDLE_SECONDS,
  max_lifetime: 300,
  connect_timeout: 10,
  connection: {
    application_name: applicationName,
    // Server-side fallback (in ms, PostgreSQL GUC_UNIT_MS) if the function is
    // suspended before its client idle timer runs. Never interrupts active queries/tx.
    ...(isServerless ? { idle_session_timeout: SERVERLESS_IDLE_SESSION_TIMEOUT_MS } : {}),
  },
})

export const db = drizzle(client, {
  schema,
})
