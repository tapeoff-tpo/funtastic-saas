import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import {
  authenticateBotOrderBulkIdentity,
  authorizeOrdersBulkSessionUser,
} from '@/lib/bot-ingest/auth'
import {
  markExternalOrdersShippedOrCancelled,
  parseMarkExternalShippedRequest,
} from '@/lib/orders/mark-external-shipped'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store, max-age=0' }

export async function POST(req: NextRequest) {
  // 1. Verify identity first so unauthenticated callers always receive HTTP 401 JSON.
  const identity = await authenticateBotOrderBulkIdentity(req)
  if (!identity.ok) {
    return NextResponse.json(
      { error: identity.error },
      { status: identity.status, headers: NO_STORE_HEADERS },
    )
  }

  // 2. Parse and validate JSON payload.
  let rawBody: unknown
  try {
    rawBody = await req.json()
  } catch {
    return NextResponse.json(
      { error: '유효하지 않은 JSON 본문입니다.' },
      { status: 400, headers: NO_STORE_HEADERS },
    )
  }

  const queryDryRun = req.nextUrl.searchParams.get('dryRun')?.trim().toLowerCase()
  const defaultDryRun = queryDryRun === 'true' || queryDryRun === '1'
  const parsed = parseMarkExternalShippedRequest(rawBody, { defaultDryRun })
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error, issues: parsed.issues },
      { status: 400, headers: NO_STORE_HEADERS },
    )
  }

  // 3. Enforce /orders menu authorization for session callers and resolve canonical workspace.
  let workspaceUserId: string
  let actorUserId: string | null
  let botId: string | null
  let allowedMarketplaces: string[] | null

  if (identity.authType === 'session') {
    const authorized = await authorizeOrdersBulkSessionUser(identity.sessionUserId, {
      dryRun: parsed.data.dryRun,
    })
    if (!authorized.ok) {
      return NextResponse.json(
        { error: authorized.error },
        { status: authorized.status, headers: NO_STORE_HEADERS },
      )
    }
    workspaceUserId = authorized.workspaceUserId
    actorUserId = authorized.actorUserId
    botId = null
    allowedMarketplaces = null
  } else {
    workspaceUserId = identity.workspaceUserId
    actorUserId = null
    botId = identity.botId
    allowedMarketplaces = identity.allowedMarketplaces
  }

  // 4. Execute zero-inventory-mutation external shipped/cancelled sync.
  try {
    const result = await markExternalOrdersShippedOrCancelled(
      workspaceUserId,
      parsed.data,
      {
        authType: identity.authType,
        actorUserId,
        botId,
        allowedMarketplaces,
      },
    )

    if (
      !result.dryRun
      && (result.summary.updated > 0
        || result.summary.updatedParents > 0
        || result.summary.shipmentsUpserted > 0)
    ) {
      revalidateTag('orders', 'max')
      revalidatePath('/orders')
      revalidatePath('/analytics')
    }

    return NextResponse.json(result, { status: 200, headers: NO_STORE_HEADERS })
  } catch (error) {
    console.error(
      '[Orders/MarkExternalShipped] Error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '외부 출고·취소 동기화 처리 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE_HEADERS },
    )
  }
}
