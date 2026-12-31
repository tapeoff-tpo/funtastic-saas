/**
 * GET / POST / PATCH /api/bot/shipping/office-recalls
 *
 * 사무실 회수송장 스캔·폐기 및 물류 교환·반품 검수 결과의 봇 연동 조회/부분갱신 API.
 * - 인증: Authorization: Bearer $BOT_INGEST_API_TOKEN | X-Bot-Token | 관리자 세션 쿠키
 * - 무인증 시 307 리다이렉트 없이 항상 401 JSON 반환 (`src/proxy.ts` 예외 등록)
 * - dryRun=true 지원, PII 0건 반환
 */

import { NextRequest } from 'next/server'
import {
  handleBotOfficeRecallsGet,
  handleBotOfficeRecallsMutate,
} from '@/lib/shipping/office-recall-bot-handler'

export const dynamic = 'force-dynamic'
export const revalidate = 0

export async function GET(req: NextRequest) {
  return handleBotOfficeRecallsGet(req)
}

export async function POST(req: NextRequest) {
  return handleBotOfficeRecallsMutate(req)
}

export async function PATCH(req: NextRequest) {
  return handleBotOfficeRecallsMutate(req)
}
