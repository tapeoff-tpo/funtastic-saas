import type { Metadata } from 'next'
import { createClient } from '@/lib/auth/server'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { db } from '@/lib/db'
import { inventory } from '@/lib/db/schema'
import { eq, max } from 'drizzle-orm'
import { getStoredEcountRawFileState } from '@/lib/purchasing/ecount-raw-files'
import { getPurchasingDataFreshness } from '@/lib/purchasing/data-freshness'
import { getStoredDiscontinuedProductRawFile } from '@/lib/purchasing/discontinued-products'
import { PurchasingRawDataUpload } from './raw-data-upload'
import { Purchase1688ArchiveUpload } from './purchase-1688-archive-upload'

export const metadata: Metadata = { title: '발주 로우데이터' }

export default async function PurchasingRawDataPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null
  const workspaceUserId = await getWorkspaceUserId(user.id)
  const [[inventoryState], storedEcountFiles, storedDiscontinuedFile, dataFreshness] = await Promise.all([
    db.select({ lastUpdatedAt: max(inventory.updatedAt) }).from(inventory).where(eq(inventory.userId, workspaceUserId)),
    getStoredEcountRawFileState(workspaceUserId),
    getStoredDiscontinuedProductRawFile(workspaceUserId),
    getPurchasingDataFreshness(workspaceUserId),
  ])
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const inventoryUpdatedDate = inventoryState?.lastUpdatedAt
    ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(inventoryState.lastUpdatedAt)
    : today

  return (
    <div className="space-y-4">
      <header>
        <h1 className="text-2xl font-semibold">발주 로우데이터</h1>
      </header>
      <PurchasingRawDataUpload
        today={today}
        inventoryUpdatedDate={inventoryUpdatedDate}
        initialStoredFiles={{
          ...storedEcountFiles,
          ...(storedDiscontinuedFile ? { discontinuedProducts: storedDiscontinuedFile } : {}),
        }}
        dataFreshness={dataFreshness}
      />
      <Purchase1688ArchiveUpload />
    </div>
  )
}
