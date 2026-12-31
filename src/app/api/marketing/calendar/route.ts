/**
 * GET / POST / PATCH / DELETE /api/marketing/calendar
 *
 * SaaS 웹 화면(`/marketing/calendar`)용 관리자 세션 인증 마케팅 캘린더 CRUD API.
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
  return handleMarketingCalendarGet(req, { allowBotToken: false })
}

export async function POST(req: NextRequest) {
  return handleMarketingCalendarPost(req, { allowBotToken: false })
}

export async function PATCH(req: NextRequest) {
  return handleMarketingCalendarPatch(req, { allowBotToken: false })
}

export async function DELETE(req: NextRequest) {
  return handleMarketingCalendarDelete(req, { allowBotToken: false })
}
