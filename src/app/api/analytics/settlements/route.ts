/**
 * GET / POST / PATCH / DELETE /api/analytics/settlements
 *
 * 정산 캘린더 웹 UI 전용 API.
 * 기존 `{ type: 'confirmation' | 'rule' }` 레거시 요청과 100% 호환되면서
 * 신규 플랫폼 마스터 규칙·실정산·예상정산 CRUD 및 전월 매출보고 기반 예상정산 생성을 지원합니다.
 */

import type { NextRequest } from 'next/server'
import {
  handleSettlementCalendarDelete,
  handleSettlementCalendarGet,
  handleSettlementCalendarPatch,
  handleSettlementCalendarPost,
} from '@/lib/analytics/settlement-calendar-route-handler'

export const dynamic = 'force-dynamic'
export const revalidate = 0

export async function GET(req: NextRequest) {
  return handleSettlementCalendarGet(req, { allowBotToken: false })
}

export async function POST(req: NextRequest) {
  return handleSettlementCalendarPost(req, { allowBotToken: false, allowLegacyPayload: true })
}

export async function PATCH(req: NextRequest) {
  return handleSettlementCalendarPatch(req, { allowBotToken: false })
}

export async function DELETE(req: NextRequest) {
  return handleSettlementCalendarDelete(req, { allowBotToken: false })
}
