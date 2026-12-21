'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getCurrentUser } from '@/lib/auth/current-user'
import { assertMenuEdit, getUserMenuAccess } from '@/lib/auth/menu-access'
import { addSsjFundEvent, voidSsjFundEvent } from '@/lib/purchasing/ssj-fund'
import { getLatestCnyKrwReferenceRate } from '@/lib/new-products/cny-cost'
import { calculateSsjEventConversion } from '@/lib/purchasing/ssj-remittance'
import { ensurePurchaseFundDebitBackfill, voidUnpurchasedFundDebit } from '@/lib/purchasing/purchase-fund-ledger'

const path = '/purchasing/payment-flow'
const amount = z.coerce.number().finite().min(0).max(1_000_000_000)
const schema = z.object({
  kind: z.enum(['opening', 'advance', 'remittance', 'direct_deposit', 'other']),
  amount,
  direction: z.enum(['credit', 'debit']).optional(),
  openingDebt: amount.optional(),
  openingAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).optional(),
  eventId: z.string().uuid(),
  memo: z.string().trim().max(500),
})

type ActionState = { error?: string; saved?: string }

export async function cancelUnpurchasedDebit(entryId: string): Promise<ActionState> {
  const user = await getCurrentUser()
  if (!user || user.mustChangePassword || !(await getUserMenuAccess(user.id, user))?.superAdmin) {
    return { error: '차감 기록을 취소하려면 최고관리자 권한이 필요해요.' }
  }
  if (!z.string().uuid().safeParse(entryId).success) return { error: '차감 기록을 확인해 주세요.' }
  try {
    const row = await voidUnpurchasedFundDebit({
      userId: await getWorkspaceUserId(user.id), actorId: user.id, entryId,
    })
    if (!row) return { error: '이미 취소됐거나 원본 발주 또는 금액이 연결된 기록이에요.' }
  } catch (error) {
    console.error('Unpurchased debit cancellation failed', error instanceof Error ? error.name : 'unknown')
    return { error: '차감 기록을 취소하지 못했어요.' }
  }
  revalidatePath(path)
  return { saved: entryId }
}

export async function recheckSsjFundDebits(): Promise<{ error?: string; checked?: boolean }> {
  await assertMenuEdit(path)
  const user = await getCurrentUser()
  if (!user) return { error: '로그인이 필요해요.' }

  try {
    const [userId, reference] = await Promise.all([
      getWorkspaceUserId(user.id),
      getLatestCnyKrwReferenceRate(),
    ])
    await ensurePurchaseFundDebitBackfill({ userId, fallbackExchangeRateKrw: reference.rate })
  } catch (error) {
    console.error('SSJ fund debit recheck failed', error instanceof Error ? error.name : 'unknown')
    return { error: '구매 차감액을 확인하지 못했어요. 잠시 후 다시 시도해 주세요.' }
  }
  revalidatePath(path)
  return { checked: true }
}

export async function saveSsjFundEvent(_state: ActionState, form: FormData): Promise<ActionState> {
  await assertMenuEdit(path)
  const user = await getCurrentUser()
  if (!user) return { error: '로그인이 필요해요.' }
  const parsed = schema.safeParse({
    kind: form.get('kind'), amount: form.get('amount'), openingDebt: form.get('openingDebt') ?? undefined,
    direction: form.get('direction') ?? undefined,
    openingAt: form.get('openingAt') ?? undefined, eventId: form.get('eventId'), memo: form.get('memo') ?? '',
  })
  if (!parsed.success || !String(form.get('amount') ?? '').trim()) return { error: '금액과 기준 시각을 확인해 주세요.' }
  const value = parsed.data
  if (value.kind === 'opening') {
    const access = await getUserMenuAccess(user.id, user)
    if (!access?.superAdmin) return { error: '기초 정산값은 최고관리자가 등록할 수 있어요.' }
    if (!value.openingAt || !String(form.get('openingDebt') ?? '').trim()
      || !Number.isFinite(Date.parse(value.openingAt + '+09:00'))
      || Date.parse(value.openingAt + '+09:00') > Date.now()) return { error: '마감 시각과 미상환 선충전금을 확인해 주세요.' }
  } else if (value.kind === 'other') {
    if (!value.direction || value.amount < 0.01) return { error: '입금·차감 구분과 금액을 확인해 주세요.' }
    if (!value.memo) return { error: '기타 거래 내용을 메모에 입력해 주세요.' }
  } else if (value.amount < 0.01) return { error: '금액을 확인해 주세요.' }

  try {
    let remittance: Parameters<typeof addSsjFundEvent>[0]['remittance']
    if (value.kind === 'remittance' || value.kind === 'direct_deposit') {
      const feeInput = String(form.get('feePercent') ?? '').trim()
      const feePercent = Number(feeInput)
      const rateInputs = ['krwPerUsd', 'cnyPerUsd', 'chinaFeeCny'].map((key) => String(form.get(key) ?? '').trim())
      if (value.kind === 'remittance' && rateInputs.some((input) => !input)) {
        return { error: '송금 환율, 중국 적용 환율과 중국 측 수수료를 확인해 주세요.' }
      }
      const [krwPerUsd, cnyPerUsd, chinaFeeCny] = rateInputs.map(Number)
      remittance = value.kind === 'direct_deposit' ? { currency: 'CNY', feePercent }
        : { usdRates: { krwPerUsd, cnyPerUsd, chinaFeeCny }, feePercent }
      const conversion = feeInput ? calculateSsjEventConversion(value.amount, remittance) : null
      if (!conversion || conversion.netCents <= 0) return { error: '입금액과 수수료율을 확인해 주세요.' }
    }
    await addSsjFundEvent({
      userId: await getWorkspaceUserId(user.id), actorId: user.id, eventId: value.eventId,
      amount: value.kind === 'other' && value.direction === 'debit' ? -value.amount : value.amount,
      kind: value.kind === 'direct_deposit' ? 'remittance' : value.kind, memo: value.memo || null,
      openingAt: value.kind === 'opening' ? value.openingAt + '+09:00' : undefined,
      openingDebt: value.openingDebt,
      remittance,
    })
  } catch (error) {
    console.error('SSJ fund event registration failed', error instanceof Error ? error.name : 'unknown')
    return { error: '거래를 저장하지 못했어요. 기초 정산 등록 상태를 확인해 주세요.' }
  }
  revalidatePath(path)
  return { saved: value.eventId }
}

export async function deleteSsjFundEvent(_state: ActionState, form: FormData): Promise<ActionState> {
  const user = await getCurrentUser()
  if (!user || user.mustChangePassword || !(await getUserMenuAccess(user.id, user))?.superAdmin) {
    return { error: '거래를 삭제하려면 최고관리자 권한이 필요해요.' }
  }
  const eventId = z.string().uuid().safeParse(form.get('eventId'))
  if (!eventId.success) return { error: '삭제할 거래를 확인해 주세요.' }
  try {
    const error = await voidSsjFundEvent({
      userId: await getWorkspaceUserId(user.id), actorId: user.id, eventId: eventId.data,
    })
    if (error) return { error }
  } catch (error) {
    console.error('SSJ fund event deletion failed', error instanceof Error ? error.name : 'unknown')
    return { error: '거래를 삭제하지 못했어요. 잠시 후 다시 시도해 주세요.' }
  }
  revalidatePath(path)
  return { saved: eventId.data }
}
