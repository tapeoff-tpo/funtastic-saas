import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { Sparkles } from 'lucide-react'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canEditNewProducts } from '@/lib/auth/menu-permissions'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getLatestCnyKrwReferenceRate } from '@/lib/new-products/cny-cost'
import { getNewProductPageSetup } from '@/lib/new-products/workflow'
import { NewProductBoard } from './new-product-board'
import { CatalogueImageSyncButton } from './catalogue-image-sync-button'
import { WorksQualityImportButton } from './works-quality-import-button'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: '상품관리',
}

export default async function NewProductsPage({ searchParams }: { searchParams: Promise<{ item?: string }> }) {
  const { item } = await searchParams
  const user = await getCurrentUser()
  if (!user) redirect('/login')

  const canEdit = canEditNewProducts(await getUserMenuAccess(user.id, user))
  const workspaceUserId = await getWorkspaceUserId(user.id)
  const [setup, exchangeRate] = await Promise.all([
    getNewProductPageSetup({ userId: workspaceUserId, actorUserId: user.id }),
    getLatestCnyKrwReferenceRate(),
  ])

  return (
    <div className="space-y-4">
      <header>
        <h1 className="flex items-center gap-2 text-2xl font-semibold">
          <Sparkles className="h-6 w-6 text-violet-600" />
          상품관리
        </h1>
      </header>
      {canEdit ? <div className="flex flex-wrap items-start gap-2"><CatalogueImageSyncButton />{setup.viewer.isMain && <WorksQualityImportButton />}</div> : <p className="text-sm text-muted-foreground">읽기 전용</p>}
      <NewProductBoard
        initialItemId={item && /^[0-9a-f-]{36}$/i.test(item) ? item : undefined}
        initialStages={setup.stages}
        initialLayout={setup.editorLayout}
        canManageSettings={canEdit && setup.viewer.isMain}
        canEdit={canEdit}
        exchangeRate={exchangeRate}
      />
    </div>
  )
}
