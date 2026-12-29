/**
 * Keep warm serverless PostgreSQL sockets alive long enough for active multi-click
 * workflows without pinning Vercel invocations open via post-response `after()` timers.
 *
 * If Vercel suspends a warm container before `postgres.js`'s client-side `idle_timeout`
 * fires, PostgreSQL's server-side `idle_session_timeout` reclaims the backend slot.
 */
export const DATABASE_IDLE_SECONDS = 18
export const SERVERLESS_IDLE_SESSION_TIMEOUT_SECONDS = 25
export const SERVERLESS_IDLE_SESSION_TIMEOUT_MS = SERVERLESS_IDLE_SESSION_TIMEOUT_SECONDS * 1_000

/**
 * Retained as a no-op for caller compatibility. Previously this registered a
 * 2.1s `after(setTimeout)` hook on every query, which pinned concurrent serverless
 * invocations and exhausted Aiven's 16 non-superuser connection slots.
 */
export function keepDatabaseAliveUntilIdle(): void {
  // Intentionally empty: connection reclamation is handled by client `idle_timeout`
  // while warm and PostgreSQL `idle_session_timeout` when suspended.
}
