import { createHash, timingSafeEqual } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { loadConfiguredBotTokens, readBotTokenFromRequest } from '@/lib/bot-ingest/auth'
import { fetchDatabaseStorageHealth, fetchTopDatabaseTables } from '@/lib/db/storage-health'

const NO_STORE = { 'Cache-Control': 'no-store' }

function constantTimeEquals(a: string, b: string): boolean {
  const hashA = createHash('sha256').update(a, 'utf8').digest()
  const hashB = createHash('sha256').update(b, 'utf8').digest()
  return timingSafeEqual(hashA, hashB)
}

async function authenticateHealthRequest(
  request: NextRequest,
): Promise<{ ok: true } | { ok: false; status: 401 | 403 | 503; error: string }> {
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
    const matched = configuredTokens.some((entry) => constantTimeEquals(providedToken, entry.token))
    if (!matched) {
      return {
        ok: false,
        status: 401,
        error: '유효하지 않은 봇 인증 토큰입니다.',
      }
    }
    return { ok: true }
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
      error: '인증이 필요합니다. Authorization: Bearer <token>, X-Bot-Token 또는 관리자 세션을 사용하세요.',
    }
  }

  const access = await getUserMenuAccess(user.id)
  if (!access) {
    return {
      ok: false,
      status: 403,
      error: '관리자 권한을 확인할 수 없습니다.',
    }
  }

  return { ok: true }
}

export async function GET(request: NextRequest) {
  const auth = await authenticateHealthRequest(request)
  if (!auth.ok) {
    return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status, headers: NO_STORE })
  }

  const includeTopTablesParam = request.nextUrl.searchParams.get('includeTopTables')?.trim().toLowerCase()
  const includeTopTables = includeTopTablesParam === 'true' || includeTopTablesParam === '1'

  try {
    const database = await fetchDatabaseStorageHealth()
    const topTables = includeTopTables ? await fetchTopDatabaseTables(10) : undefined

    return NextResponse.json(
      {
        ok: true,
        timestamp: new Date().toISOString(),
        commitSha: process.env.VERCEL_GIT_COMMIT_SHA ?? null,
        database,
        ...(topTables ? { topTables } : {}),
      },
      { status: 200, headers: NO_STORE },
    )
  } catch (error) {
    console.error('[api/bot/health] database health check failed:', error)
    return NextResponse.json(
      { ok: false, error: 'DB 용량 상태 조회에 실패했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
