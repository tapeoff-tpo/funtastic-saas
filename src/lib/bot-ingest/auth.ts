import { createHash, timingSafeEqual } from 'node:crypto'
import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import { marketplaceConnections, orders, products, userProfiles } from '@/lib/db/schema'
import { createClient } from '@/lib/auth/server'
import { assertMenuAccess, assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'

export interface BotTokenEntry {
  botId: string
  token: string
  allowedMarketplaces: string[] | null
}

export interface BotIngestAuthContext {
  authType: 'bot_token' | 'session'
  workspaceUserId: string
  botId: string | null
  allowedMarketplaces: string[] | null
}

export type BotIngestAuthResult =
  | { ok: true; context: BotIngestAuthContext }
  | { ok: false; status: 401 | 403 | 503; error: string }

function sha256Buffer(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest()
}

function constantTimeEquals(a: string, b: string): boolean {
  return timingSafeEqual(sha256Buffer(a), sha256Buffer(b))
}

export function readBotTokenFromRequest(request: Request): string | null {
  const authHeader = request.headers.get('authorization')?.trim() ?? ''
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i)
    if (match?.[1]?.trim()) return match[1].trim()
  }
  const directHeader = request.headers.get('x-bot-token')?.trim() ?? ''
  return directHeader || null
}

export function hasBotAuthHeader(request: Request): boolean {
  return Boolean(readBotTokenFromRequest(request))
}

export function loadConfiguredBotTokens(): BotTokenEntry[] {
  const entries: BotTokenEntry[] = []

  const singleTokens = [
    { env: process.env.BOT_INGEST_API_TOKEN?.trim(), botId: 'default-bot' },
    { env: process.env.BOT_INQUIRY_API_TOKEN?.trim(), botId: 'inquiry-bot' },
  ]
  for (const item of singleTokens) {
    if (item.env) {
      entries.push({
        botId: item.botId,
        token: item.env,
        allowedMarketplaces: null,
      })
    }
  }

  const rawMultiValues = [
    process.env.BOT_INGEST_API_TOKENS?.trim(),
    process.env.BOT_INQUIRY_API_TOKENS?.trim(),
  ].filter((v): v is string => Boolean(v))

  for (const rawMulti of rawMultiValues) {
    if (rawMulti.startsWith('{')) {
      try {
        const parsed = JSON.parse(rawMulti) as Record<string, unknown>
        for (const [botId, spec] of Object.entries(parsed)) {
          if (typeof spec === 'string' && spec.trim()) {
            entries.push({
              botId: botId.trim() || 'bot',
              token: spec.trim(),
              allowedMarketplaces: null,
            })
          } else if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
            const record = spec as { token?: unknown; marketplaces?: unknown }
            if (typeof record.token === 'string' && record.token.trim()) {
              const marketplaces = Array.isArray(record.marketplaces)
                ? record.marketplaces
                    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
                    .map((item) => item.trim().toLowerCase())
                : null
              entries.push({
                botId: botId.trim() || 'bot',
                token: record.token.trim(),
                allowedMarketplaces: marketplaces && marketplaces.length > 0 ? marketplaces : null,
              })
            }
          }
        }
      } catch {
        // Ignore malformed JSON map; single token or empty list still handled safely.
      }
    } else {
      for (const part of rawMulti.split(',')) {
        const trimmed = part.trim()
        if (!trimmed) continue
        const colonIndex = trimmed.indexOf(':')
        if (colonIndex > 0) {
          const botId = trimmed.slice(0, colonIndex).trim()
          const token = trimmed.slice(colonIndex + 1).trim()
          if (token) {
            entries.push({ botId: botId || 'bot', token, allowedMarketplaces: null })
          }
        } else {
          entries.push({ botId: 'bot', token: trimmed, allowedMarketplaces: null })
        }
      }
    }
  }

  return entries
}

/**
 * Resolves the canonical workspace owner UUID without relying on Next.js `unstable_cache`
 * when called from external bot requests or tests.
 */
export async function resolveBotWorkspaceUserId(): Promise<string | null> {
  const configured = process.env.BOT_INGEST_WORKSPACE_USER_ID?.trim()
  if (configured && /^[0-9a-f-]{36}$/i.test(configured)) {
    return configured
  }

  const rawResult = await db.execute<{ id: string | null }>(sql`
    SELECT COALESCE(
      (SELECT ${userProfiles.id} FROM ${userProfiles}
        WHERE ${userProfiles.deactivatedAt} IS NULL AND (${userProfiles.email} ILIKE ${'admin123%'} OR ${userProfiles.displayName} ILIKE ${'admin123%'})
        ORDER BY ${userProfiles.createdAt} ASC LIMIT 1),
      (SELECT ${marketplaceConnections.userId} FROM ${marketplaceConnections} ORDER BY ${marketplaceConnections.createdAt} ASC LIMIT 1),
      (SELECT ${orders.userId} FROM ${orders} ORDER BY ${orders.createdAt} ASC LIMIT 1),
      (SELECT ${products.userId} FROM ${products} ORDER BY ${products.createdAt} ASC LIMIT 1),
      (SELECT ${userProfiles.id} FROM ${userProfiles}
        WHERE ${userProfiles.role} = 'super_admin' AND ${userProfiles.deactivatedAt} IS NULL
        ORDER BY ${userProfiles.createdAt} ASC LIMIT 1)
    ) AS id
  `)

  const rows = Array.isArray(rawResult)
    ? rawResult
    : (rawResult && typeof rawResult === 'object' && 'rows' in rawResult && Array.isArray((rawResult as { rows: unknown }).rows))
      ? (rawResult as { rows: Array<{ id: string | null }> }).rows
      : []

  return rows[0]?.id ?? null
}

export async function authenticateBotIngestRequest(
  request: Request,
  options: {
    dryRun: boolean
    entityTypes: ReadonlySet<'order' | 'claim' | 'inquiry'>
  },
): Promise<BotIngestAuthResult> {
  const providedToken = readBotTokenFromRequest(request)
  if (providedToken) {
    const configuredTokens = loadConfiguredBotTokens()
    if (configuredTokens.length === 0) {
      return {
        ok: false,
        status: 503,
        error: '봇 API 토큰(BOT_INGEST_API_TOKEN)이 서버에 설정되지 않았습니다.',
      }
    }

    const matched = configuredTokens.find((entry) => constantTimeEquals(providedToken, entry.token))
    if (!matched) {
      return {
        ok: false,
        status: 401,
        error: '유효하지 않은 봇 인증 토큰입니다.',
      }
    }

    const workspaceUserId = await resolveBotWorkspaceUserId()
    if (!workspaceUserId) {
      return {
        ok: false,
        status: 503,
        error: '워크스페이스 소유자(admin123)를 확인할 수 없습니다.',
      }
    }

    const requestedBotId = request.headers.get('x-bot-id')?.trim().slice(0, 80)
    return {
      ok: true,
      context: {
        authType: 'bot_token',
        workspaceUserId,
        botId: requestedBotId || matched.botId,
        allowedMarketplaces: matched.allowedMarketplaces,
      },
    }
  }

  const supabase = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()

  if (authError || !user) {
    return {
      ok: false,
      status: 401,
      error: '인증이 필요합니다. Authorization: Bearer <token> 또는 로그인 세션을 사용하세요.',
    }
  }

  try {
    if (options.dryRun) {
      await assertMenuAccess('/orders/import', '/orders/claims', '/cs/inquiries', '/cs')
    } else if (options.entityTypes.size === 0) {
      await assertMenuEdit('/orders/import', '/orders/claims', '/cs/inquiries', '/cs')
    } else {
      if (options.entityTypes.has('order')) {
        await assertMenuEdit('/orders/import')
      }
      if (options.entityTypes.has('claim')) {
        await assertMenuEdit('/orders/import', '/orders/claims', '/cs')
      }
      if (options.entityTypes.has('inquiry')) {
        await assertMenuEdit('/orders/import', '/cs/inquiries')
      }
    }
  } catch (error) {
    return {
      ok: false,
      status: 403,
      error: error instanceof Error ? error.message : '이 메뉴의 수정 권한이 없습니다.',
    }
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  return {
    ok: true,
    context: {
      authType: 'session',
      workspaceUserId,
      botId: null,
      allowedMarketplaces: null,
    },
  }
}

export function isMarketplaceAllowedForBot(
  allowedMarketplaces: string[] | null,
  marketplaceId: string,
): boolean {
  if (!allowedMarketplaces || allowedMarketplaces.length === 0) return true
  return allowedMarketplaces.includes(marketplaceId.trim().toLowerCase())
}

export async function authenticateBotInquiryRequest(
  request: Request,
  options: { write: boolean },
): Promise<BotIngestAuthResult> {
  const providedToken = readBotTokenFromRequest(request)
  if (providedToken) {
    return authenticateBotIngestRequest(request, {
      dryRun: !options.write,
      entityTypes: new Set(['inquiry']),
    })
  }

  const supabase = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()

  if (authError || !user) {
    return {
      ok: false,
      status: 401,
      error: '인증이 필요합니다. Authorization: Bearer <token> 또는 로그인 세션을 사용하세요.',
    }
  }

  try {
    if (options.write) {
      await assertMenuEdit('/cs/inquiries')
    } else {
      await assertMenuAccess('/cs/inquiries')
    }
  } catch (error) {
    return {
      ok: false,
      status: 403,
      error: error instanceof Error ? error.message : '이 메뉴의 권한이 없습니다.',
    }
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  return {
    ok: true,
    context: {
      authType: 'session',
      workspaceUserId,
      botId: null,
      allowedMarketplaces: null,
    },
  }
}

export type BotOrderBulkIdentityResult =
  | {
      ok: true
      authType: 'bot_token'
      workspaceUserId: string
      actorUserId: null
      botId: string
      allowedMarketplaces: string[] | null
    }
  | {
      ok: true
      authType: 'session'
      sessionUserId: string
      botId: null
      allowedMarketplaces: null
    }
  | { ok: false; status: 401 | 503; error: string }

/**
 * Verifies caller identity for `/api/orders/bulk/mark-external-shipped` before body parsing,
 * so unauthenticated requests always receive HTTP 401 JSON regardless of payload.
 * Session callers must still pass menu permission checks (`/orders`) once `dryRun` is known.
 */
export async function authenticateBotOrderBulkIdentity(
  request: Request,
): Promise<BotOrderBulkIdentityResult> {
  const providedToken = readBotTokenFromRequest(request)
  if (providedToken) {
    const configuredTokens = loadConfiguredBotTokens()
    if (configuredTokens.length === 0) {
      return {
        ok: false,
        status: 503,
        error: '봇 API 토큰(BOT_INGEST_API_TOKEN)이 서버에 설정되지 않았습니다.',
      }
    }

    const matched = configuredTokens.find((entry) => constantTimeEquals(providedToken, entry.token))
    if (!matched) {
      return {
        ok: false,
        status: 401,
        error: '유효하지 않은 봇 인증 토큰입니다.',
      }
    }

    const workspaceUserId = await resolveBotWorkspaceUserId()
    if (!workspaceUserId) {
      return {
        ok: false,
        status: 503,
        error: '워크스페이스 소유자(admin123)를 확인할 수 없습니다.',
      }
    }

    const requestedBotId = request.headers.get('x-bot-id')?.trim().slice(0, 80)
    return {
      ok: true,
      authType: 'bot_token',
      workspaceUserId,
      actorUserId: null,
      botId: requestedBotId || matched.botId,
      allowedMarketplaces: matched.allowedMarketplaces,
    }
  }

  const supabase = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()

  if (authError || !user) {
    return {
      ok: false,
      status: 401,
      error: '인증이 필요합니다. Authorization: Bearer <token>, X-Bot-Token 또는 로그인 세션을 사용하세요.',
    }
  }

  return {
    ok: true,
    authType: 'session',
    sessionUserId: user.id,
    botId: null,
    allowedMarketplaces: null,
  }
}

export async function authorizeOrdersBulkSessionUser(
  sessionUserId: string,
  options: { dryRun: boolean },
): Promise<
  | { ok: true; workspaceUserId: string; actorUserId: string }
  | { ok: false; status: 403; error: string }
> {
  try {
    if (options.dryRun) {
      await assertMenuAccess('/orders')
    } else {
      await assertMenuEdit('/orders')
    }
  } catch (error) {
    return {
      ok: false,
      status: 403,
      error: error instanceof Error ? error.message : '주문 메뉴 권한이 없습니다.',
    }
  }

  const workspaceUserId = await getWorkspaceUserId(sessionUserId)
  return {
    ok: true,
    workspaceUserId,
    actorUserId: sessionUserId,
  }
}

export async function findActiveOwnerForTestOrScriptFallback(): Promise<string | null> {
  const [owner] = await db
    .select({ id: userProfiles.id })
    .from(userProfiles)
    .where(and(eq(userProfiles.role, 'super_admin'), isNull(userProfiles.deactivatedAt)))
    .orderBy(asc(userProfiles.createdAt))
    .limit(1)
  return owner?.id ?? null
}
