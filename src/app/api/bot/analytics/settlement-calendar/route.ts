/**
 * GET / POST / PATCH / DELETE /api/bot/analytics/settlement-calendar
 *
 * 정산 캘린더 플랫폼 마스터 규칙(23+) 및 월별 실정산·예상정산 입금 스케줄
 * 조회 · `externalKey` 멱등 업서트 · 부분 수정 · 삭제 · 전월 매출보고 기반 예상정산 생성 봇/관리자 API.
 * - 인증: `Authorization: Bearer $BOT_INGEST_API_TOKEN`, `X-Bot-Token`, 또는 관리자 세션 쿠키
 * - 미인증 요청은 항상 HTTP 401 JSON 반환 (`src/proxy.ts` 307 리다이렉트 예외).
 * - `dryRun: true` 지원.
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
  return handleSettlementCalendarGet(req, { allowBotToken: true })
}

export async function POST(req: NextRequest) {
  return handleSettlementCalendarPost(req, { allowBotToken: true })
}

export async function PATCH(req: NextRequest) {
  return handleSettlementCalendarPatch(req, { allowBotToken: true })
}

export async function DELETE(req: NextRequest) {
  return handleSettlementCalendarDelete(req, { allowBotToken: true })
}
