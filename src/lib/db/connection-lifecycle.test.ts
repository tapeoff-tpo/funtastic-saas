import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DATABASE_IDLE_SECONDS,
  SERVERLESS_IDLE_SESSION_TIMEOUT_MS,
  SERVERLESS_IDLE_SESSION_TIMEOUT_SECONDS,
  keepDatabaseAliveUntilIdle,
} from './connection-lifecycle'

const { after } = vi.hoisted(() => ({ after: vi.fn() }))
vi.mock('next/server', () => ({ after }))
beforeEach(() => { after.mockReset(); vi.useFakeTimers() })
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers() })

describe('serverless DB connection lifecycle', () => {
  it('keeps warm idle sockets within 15-20s and strictly below server idle_session_timeout', () => {
    expect(DATABASE_IDLE_SECONDS).toBeGreaterThanOrEqual(15)
    expect(DATABASE_IDLE_SECONDS).toBeLessThanOrEqual(20)
    expect(SERVERLESS_IDLE_SESSION_TIMEOUT_SECONDS).toBeGreaterThan(DATABASE_IDLE_SECONDS)
    expect(SERVERLESS_IDLE_SESSION_TIMEOUT_MS).toBe(SERVERLESS_IDLE_SESSION_TIMEOUT_SECONDS * 1_000)
  })

  it('never registers post-response after() timers that pin serverless connection slots', () => {
    vi.stubEnv('VERCEL', '1')
    vi.stubEnv('VERCEL_REGION', 'bom1')
    keepDatabaseAliveUntilIdle()
    keepDatabaseAliveUntilIdle()
    expect(after).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
