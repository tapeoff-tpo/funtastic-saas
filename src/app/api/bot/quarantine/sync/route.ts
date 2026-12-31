/**
 * GET / POST /api/bot/quarantine/sync
 *
 * 기구·용기 검역, 해외제조업소(2년), 수입식품 정밀/무작위(+5년) 인증, SKU 매핑, 입고금지,
 * 유니패스 식물·KC·전파 요건승인 이력 조회 및 비파괴 멱등 업서트 API.
 *
 * 인증:
 * - 봇 토큰: `Authorization: Bearer $BOT_INGEST_API_TOKEN` 또는 `X-Bot-Token: <token>`
 * - 관리자 세션: 로그인 세션 (`/purchasing/quarantine` 또는 `/purchasing/import-documents` 권한)
 * - 미인증 요청은 항상 HTTP 401 JSON 반환 (307 로그인 리다이렉트 없음).
 */

import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { authenticateBotOrderBulkIdentity } from '@/lib/bot-ingest/auth'
import { assertMenuAccess, assertMenuEdit } from '@/lib/auth/menu-access'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import {
  getQuarantineOverview,
  parseQuarantineSyncPayload,
  syncQuarantineMasterData,
  type QuarantineSectionName,
} from '@/lib/purchasing/quarantine'
import { isAttentionRequiredClearanceStatus } from '@/lib/purchasing/quarantine-types'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const NO_STORE = { 'Cache-Control': 'no-store, max-age=0' }
const QUARANTINE_MENUS = ['/purchasing/quarantine', '/purchasing/import-documents'] as const

const VALID_SECTIONS = new Set<QuarantineSectionName>([
  'summary',
  'all',
  'manufacturers',
  'certifications',
  'skuMappings',
  'prohibitedItems',
  'nonMfdsUnipassCerts',
])

export async function GET(req: NextRequest) {
  const identity = await authenticateBotOrderBulkIdentity(req)
  if (!identity.ok) {
    return NextResponse.json({ error: identity.error }, { status: identity.status, headers: NO_STORE })
  }

  let workspaceUserId: string
  if (identity.authType === 'session') {
    try {
      await assertMenuAccess(...QUARANTINE_MENUS)
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '검역·인증 관리 조회 권한이 없습니다.' },
        { status: 403, headers: NO_STORE },
      )
    }
    workspaceUserId = await getWorkspaceUserId(identity.sessionUserId)
  } else {
    workspaceUserId = identity.workspaceUserId
  }

  const sp = req.nextUrl.searchParams
  const rawSection = (sp.get('section')?.trim() || 'all') as QuarantineSectionName
  const section: QuarantineSectionName = VALID_SECTIONS.has(rawSection) ? rawSection : 'all'
  const skuFilter = sp.get('sku')?.trim().toLowerCase() || ''
  const alertOnlyRaw = sp.get('alertOnly')?.trim().toLowerCase()
  const alertOnly = alertOnlyRaw === 'true' || alertOnlyRaw === '1'
  const todayOverride = sp.get('asOf')?.trim() || undefined

  try {
    const overview = await getQuarantineOverview(workspaceUserId, { todayYmd: todayOverride })

    let manufacturers = overview.manufacturers
    let certifications = overview.certifications
    let skuMappings = overview.skuMappings
    let prohibitedItems = overview.prohibitedItems
    const nonMfdsUnipassCerts = overview.nonMfdsUnipassCerts

    if (skuFilter) {
      skuMappings = skuMappings.filter((item) => item.sku.toLowerCase().includes(skuFilter))
      prohibitedItems = prohibitedItems.filter((item) => item.sku.toLowerCase().includes(skuFilter))
      certifications = certifications.filter(
        (c) =>
          c.linkedSkus.some((s) => s.toLowerCase().includes(skuFilter))
          || skuMappings.some((m) => m.certReceiptNos.includes(c.receiptNo)),
      )
      const matchedMfrCodes = new Set(
        skuMappings.map((m) => m.manufacturerCode).filter((c): c is string => Boolean(c)),
      )
      manufacturers = manufacturers.filter((m) => matchedMfrCodes.has(m.manufacturerCode))
    }

    if (alertOnly) {
      manufacturers = manufacturers.filter(
        (m) => m.status === '만료' || m.status === '만료임박(90일내)' || m.status === '갱신예정(180일내)',
      )
      certifications = certifications.filter(
        (c) => c.status === '만료' || c.status === '만료임박(90일내)' || c.status === '갱신예정(180일내)',
      )
      skuMappings = skuMappings.filter(
        (s) => isAttentionRequiredClearanceStatus(s.overallClearanceStatus) || (s.hasSpecialPhotoNote && !s.isDiscontinued),
      )
    }

    if (section === 'summary') {
      return NextResponse.json({ ok: true, summary: overview.summary }, { status: 200, headers: NO_STORE })
    }
    if (section === 'manufacturers') {
      return NextResponse.json(
        { ok: true, summary: overview.summary, count: manufacturers.length, manufacturers },
        { status: 200, headers: NO_STORE },
      )
    }
    if (section === 'certifications') {
      return NextResponse.json(
        { ok: true, summary: overview.summary, count: certifications.length, certifications },
        { status: 200, headers: NO_STORE },
      )
    }
    if (section === 'skuMappings') {
      return NextResponse.json(
        { ok: true, summary: overview.summary, count: skuMappings.length, skuMappings },
        { status: 200, headers: NO_STORE },
      )
    }
    if (section === 'prohibitedItems') {
      return NextResponse.json(
        { ok: true, summary: overview.summary, count: prohibitedItems.length, prohibitedItems },
        { status: 200, headers: NO_STORE },
      )
    }
    if (section === 'nonMfdsUnipassCerts') {
      return NextResponse.json(
        { ok: true, summary: overview.summary, count: nonMfdsUnipassCerts.length, nonMfdsUnipassCerts },
        { status: 200, headers: NO_STORE },
      )
    }

    return NextResponse.json(
      {
        ok: true,
        summary: overview.summary,
        manufacturers,
        certifications,
        skuMappings,
        prohibitedItems,
        nonMfdsUnipassCerts,
      },
      { status: 200, headers: NO_STORE },
    )
  } catch (error) {
    console.error(
      '[Bot/QuarantineSync] GET error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '검역·인증 마스터 조회 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}

export async function POST(req: NextRequest) {
  const identity = await authenticateBotOrderBulkIdentity(req)
  if (!identity.ok) {
    return NextResponse.json({ error: identity.error }, { status: identity.status, headers: NO_STORE })
  }

  let rawBody: unknown
  try {
    rawBody = await req.json()
  } catch {
    return NextResponse.json(
      { error: '유효하지 않은 JSON 본문입니다.' },
      { status: 400, headers: NO_STORE },
    )
  }

  const queryDryRun = req.nextUrl.searchParams.get('dryRun')?.trim().toLowerCase()
  const defaultDryRun = queryDryRun === 'true' || queryDryRun === '1'
  const todayOverride = req.nextUrl.searchParams.get('asOf')?.trim() || undefined

  const parsed = parseQuarantineSyncPayload(rawBody, defaultDryRun, todayOverride)
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400, headers: NO_STORE })
  }

  let workspaceUserId: string
  if (identity.authType === 'session') {
    try {
      if (parsed.dryRun) {
        await assertMenuAccess(...QUARANTINE_MENUS)
      } else {
        await assertMenuEdit('/purchasing/quarantine')
      }
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : '검역·인증 관리 수정 권한이 없습니다.' },
        { status: 403, headers: NO_STORE },
      )
    }
    workspaceUserId = await getWorkspaceUserId(identity.sessionUserId)
  } else {
    workspaceUserId = identity.workspaceUserId
  }

  try {
    const result = await syncQuarantineMasterData({
      workspaceUserId,
      parsed,
      todayYmd: todayOverride,
    })

    if (!result.dryRun) {
      revalidatePath('/purchasing/quarantine')
      revalidatePath('/purchasing/import-documents')
    }

    return NextResponse.json(result, { status: 200, headers: NO_STORE })
  } catch (error) {
    console.error(
      '[Bot/QuarantineSync] POST error:',
      error instanceof Error ? error.message : 'Unknown error',
    )
    return NextResponse.json(
      { error: '검역·인증 마스터 동기화 중 오류가 발생했습니다.' },
      { status: 500, headers: NO_STORE },
    )
  }
}
