import { NextRequest, NextResponse } from 'next/server'
import { and, eq, inArray, type SQL } from 'drizzle-orm'
import { createClient } from '@/lib/auth/server'
import { assertMenuEdit } from '@/lib/auth/menu-access'
import { db } from '@/lib/db'
import { marketplaceConnections } from '@/lib/db/schema'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getIntegrationMethod } from '@/lib/marketplace/integration-methods'
import { isEligibleForAutoSchedule } from '@/lib/marketplace/connection-state'
import { resolveCsCollectionMethod } from '@/lib/marketplace/cs-capabilities'
import { createCollectionJobLogsWithLock } from '@/lib/jobs/collection-lock'
import { collectCsForConnection } from '@/lib/jobs/workers/cs-collector'
import { getMarketplaceScrapeQueue } from '@/lib/jobs/queues'

export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser()

  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const workspaceUserId = await getWorkspaceUserId(user.id)
  const body = await request.json().catch(() => ({})) as {
    connectionIds?: string[]
    lookbackDays?: number
    scope?: 'all' | 'claims' | 'inquiries'
    method?: 'all' | 'api' | 'rpa'
  }

  const requestedIds = Array.isArray(body.connectionIds)
    ? body.connectionIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : []
  const lookbackDays = Number.isFinite(Number(body.lookbackDays))
    ? Math.min(Math.max(Math.floor(Number(body.lookbackDays)), 1), 14)
    : 7
  const scope = body.scope === 'claims' || body.scope === 'inquiries' ? body.scope : 'all'
  const method = body.method === 'api' || body.method === 'rpa' ? body.method : 'all'
  try {
    if (scope === 'claims' || scope === 'all') await assertMenuEdit('/orders/claims')
    if (scope === 'inquiries' || scope === 'all') await assertMenuEdit('/cs/inquiries')
  } catch (err) {
    const message = err instanceof Error ? err.message : '이 메뉴의 수정 권한이 없습니다.'
    return NextResponse.json({ error: message }, { status: 403 })
  }

  const conditions: SQL[] = [
    eq(marketplaceConnections.userId, workspaceUserId),
    eq(marketplaceConnections.status, 'connected'),
    eq(marketplaceConnections.isManual, false),
  ]
  if (requestedIds.length > 0) {
    conditions.push(inArray(marketplaceConnections.id, requestedIds))
  }

  const connections = await db
    .select()
    .from(marketplaceConnections)
    .where(and(...conditions))

  const targets = connections
    .filter((conn) => isEligibleForAutoSchedule(conn))
    .map((conn) => {
      const orderIntegrationMethod = getIntegrationMethod(conn.marketplaceId, {
        isManual: conn.isManual,
        authType: conn.authType,
      })
      const csMethod = resolveCsCollectionMethod({
        marketplaceId: conn.marketplaceId,
        orderIntegrationMethod,
        requestedMethod: method,
      })
      return { conn, orderIntegrationMethod, csMethod }
    })
    .filter((target): target is typeof target & { csMethod: 'api' | 'rpa' } => target.csMethod !== null)

  if (targets.length === 0) {
    return NextResponse.json({ error: 'CS 수집 가능한 마켓 연동이 없습니다.' }, { status: 404 })
  }

  const lockResult = await createCollectionJobLogsWithLock(targets.map(({ conn, csMethod }) => ({
    jobType: csMethod === 'rpa'
      ? (scope === 'inquiries' ? 'scrape-inquiries' : 'scrape-claims')
      : 'cs-collection',
    marketplaceId: conn.marketplaceId,
    connectionId: conn.id,
  })))

  if (!lockResult.ok) {
    return NextResponse.json(
      {
        error: '다른 수집 작업이 진행 중입니다. 현재 작업이 끝난 뒤 다시 실행해주세요.',
        activeJob: lockResult.activeJob,
      },
      { status: 409 },
    )
  }

  for (const [index, target] of targets.entries()) {
    const jobLogId = lockResult.jobLogIds[index]
    if (!jobLogId) continue
    if (target.csMethod === 'rpa') {
      const rpaJobType = scope === 'inquiries' ? 'scrape-inquiries' : 'scrape-claims'
      await getMarketplaceScrapeQueue().add(
        `manual-cs-${target.conn.marketplaceId}-${Date.now()}`,
        {
          marketplaceId: target.conn.marketplaceId,
          connectionId: target.conn.id,
          userId: workspaceUserId,
          jobType: rpaJobType,
          jobLogId,
          since: new Date(Date.now() - lookbackDays * 24 * 60 * 60 * 1000).toISOString(),
        },
        {
          removeOnComplete: { count: 100 },
          removeOnFail: { count: 50 },
        },
      )
      continue
    }

    collectCsForConnection({
      marketplaceId: target.conn.marketplaceId,
      connectionId: target.conn.id,
      userId: workspaceUserId,
      jobLogId,
      lookbackDays,
      scope,
    }).catch((error) => {
      console.error('[cs-collect] Background CS collection failed:', error)
    })
  }

  return NextResponse.json({ jobLogIds: lockResult.jobLogIds })
}
