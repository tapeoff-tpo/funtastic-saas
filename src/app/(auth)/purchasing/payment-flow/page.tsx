import { Suspense } from 'react'
import Link from 'next/link'
import type { Metadata } from 'next'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { getSsjFundData } from '@/lib/purchasing/ssj-fund'
import { SsjFundPanel } from './ssj-fund-panel'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getLatestCnyKrwReferenceRate } from '@/lib/new-products/cny-cost'
import {
  ensurePurchaseFundDebitBackfill,
  getPurchaseFundLedgerData,
} from '@/lib/purchasing/purchase-fund-ledger'
import { PurchaseFundLedgerPanel } from './purchase-fund-ledger-panel'
import { PurchaseOrderRetentionCleanup } from '../purchase-order-retention-cleanup'

export const metadata: Metadata = {
  title: '발주금액',
}

export default async function PurchasePaymentFlowPage({ searchParams }: {
  searchParams: Promise<{ view?: string | string[] }>
}) {
  const user = await getCurrentUser()
  if (!user) return null

  const { view } = await searchParams
  const legacy = view === 'legacy'

  return (
    <div className="space-y-5">
      <PurchaseOrderRetentionCleanup />
      <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">발주금액</h1>
        </div>
        <Link
          href="/purchasing/orders"
          className="inline-flex h-8 items-center justify-center rounded-md border border-border bg-background px-3 text-sm font-medium hover:bg-muted"
        >
          발주 목록 보기
        </Link>
      </header>

      <Suspense fallback={<p role="status" className="rounded-lg border p-4 text-sm text-muted-foreground">발주금액을 불러오는 중…</p>}>
        <PaymentFlowData user={user} legacy={legacy} />
      </Suspense>
      <Link href={legacy ? '/purchasing/payment-flow' : '/purchasing/payment-flow?view=legacy'} prefetch={false}
        className="inline-flex rounded-lg border px-4 py-3 text-sm font-medium hover:bg-muted">
        {legacy ? 'SSJ 선충전 장부로 돌아가기' : '기존 발주 차감·입금 장부'}
      </Link>
    </div>
  )
}

async function PaymentFlowData({ user, legacy }: {
  user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>
  legacy: boolean
}) {
  const workspace = getWorkspaceUserId(user.id)
  const [workspaceUserId, rate, access, ssjFund] = await Promise.all([
    workspace,
    getLatestCnyKrwReferenceRate(),
    getUserMenuAccess(user.id, user),
    legacy ? null : workspace.then((id) => getSsjFundData(id, { useEcount: true })),
  ])
  const canManage = Boolean(access?.superAdmin)
  if (ssjFund) return <SsjFundPanel data={ssjFund} rate={rate} canManage={canManage} />

  await ensurePurchaseFundDebitBackfill({ userId: workspaceUserId, fallbackExchangeRateKrw: rate.rate })
  const fundLedger = await getPurchaseFundLedgerData(workspaceUserId, 100, rate.rate)
  return <PurchaseFundLedgerPanel data={fundLedger} canCancelUnpurchased={canManage} />
}
