import { NextResponse } from 'next/server'

/** Emergency registration pause: existing claims remain visible and unchanged. */
export async function POST() {
  return NextResponse.json({ error: '수기 등록이 일시 중지되었습니다.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
}
