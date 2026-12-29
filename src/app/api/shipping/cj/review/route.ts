import { NextResponse } from 'next/server'
import { createClient } from '@/lib/auth/server'
import { assertMenuAccess } from '@/lib/auth/menu-access'

/** Fail closed until the read-only order snapshot pipeline is available. */
export async function POST() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    await assertMenuAccess('/orders')
  } catch {
    return NextResponse.json({ error: '이 메뉴에 접근할 권한이 없습니다.' }, { status: 403 })
  }
  return NextResponse.json({ error: '검토용 CJ 생성은 아직 사용할 수 없습니다. 매핑·세트의 안전한 스냅샷과 사은품·품절리스트 연계 확인이 필요합니다.' }, { status: 409 })
}
