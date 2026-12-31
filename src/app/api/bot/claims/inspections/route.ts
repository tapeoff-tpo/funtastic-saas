/**
 * GET / POST / PATCH /api/bot/claims/inspections
 *
 * 교환·반품 물류 검수 및 사이트/사방넷 자동처리 콜백 전용 별칭 API.
 * 내부적으로 `/api/bot/shipping/office-recalls`와 100% 동일한 원장을 사용하며
 * GET 기본 필터를 `category=exchange_return`으로 제공합니다.
 */

import { NextRequest } from 'next/server'
import {
  handleBotOfficeRecallsGet,
  handleBotOfficeRecallsMutate,
} from '@/lib/shipping/office-recall-bot-handler'

export const dynamic = 'force-dynamic'
export const revalidate = 0

export async function GET(req: NextRequest) {
  return handleBotOfficeRecallsGet(req, { defaultCategory: 'exchange_return' })
}

export async function POST(req: NextRequest) {
  return handleBotOfficeRecallsMutate(req)
}

export async function PATCH(req: NextRequest) {
  return handleBotOfficeRecallsMutate(req)
}
