/**
 * GET / POST / PATCH / DELETE /api/bot/marketing/calendar
 *
 * 전 채널 마케팅·기획전·프로모션 캘린더 일정 조회·멱등 업서트·부분수정·삭제 봇/관리자 API.
 * - 인증: `Authorization: Bearer $BOT_INGEST_API_TOKEN`, `X-Bot-Token`, 또는 로그인 세션 (`/marketing/calendar` 권한)
 * - 미인증 요청은 항상 HTTP 401 JSON 반환 (307 로그인 리다이렉트 없음).
 * - `dryRun: true` 지원.
 */

import type { NextRequest } from 'next/server'
import {
  handleMarketingCalendarDelete,
  handleMarketingCalendarGet,
  handleMarketingCalendarPatch,
  handleMarketingCalendarPost,
} from '@/lib/marketing/calendar-route-handler'

export const dynamic = 'force-dynamic'
export const revalidate = 0

export async function GET(req: NextRequest) {
  return handleMarketingCalendarGet(req, { allowBotToken: true })
}

export async function POST(req: NextRequest) {
  return handleMarketingCalendarPost(req, { allowBotToken: true })
}

export async function PATCH(req: NextRequest) {
  return handleMarketingCalendarPatch(req, { allowBotToken: true })
}

export async function DELETE(req: NextRequest) {
  return handleMarketingCalendarDelete(req, { allowBotToken: true })
}
