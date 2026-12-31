import Link from 'next/link'
import type { Metadata } from 'next'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getUserMenuAccess } from '@/lib/auth/menu-access'
import { canAccessPage, canEditMenu } from '@/lib/auth/menu-permissions'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { getQuarantineOverview } from '@/lib/purchasing/quarantine'
import { getKstTodayYmd, type QuarantineOverviewData } from '@/lib/purchasing/quarantine-types'
import { QuarantineDashboard } from './quarantine-dashboard'

export const metadata: Metadata = {
  title: '검역·인증 관리 · 해외제조업소·무작위+5년',
}

function createEmptyOverview(): QuarantineOverviewData {
  return {
    summary: {
      asOfDateKst: getKstTodayYmd(),
      manufacturersTotal: 0,
      manufacturersExpiredCount: 0,
      manufacturersExpiringSoonCount: 0,
      manufacturersRenewalWindowCount: 0,
      manufacturersAlertCount: 0,
      urgentManufacturers: [],
      certificationsTotal: 0,
      certificationsExpiredCount: 0,
      certificationsExpiringSoonCount: 0,
      certificationsRenewalWindowCount: 0,
      certificationsAlertCount: 0,
      randomExtendedCertCount: 0,
      skuMappingsTotal: 0,
      uniqueSkuCount: 0,
      multiPartSkuCount: 0,
      skuValidCount: 0,
      skuExpiringSoonCount: 0,
      skuCertExpiredCount: 0,
      skuMissingCertCount: 0,
      skuManufacturerExpiredCount: 0,
      skuAttentionRequiredCount: 0,
      skuPlantCount: 0,
      skuKcCount: 0,
      skuDiscontinuedCount: 0,
      skuRandomExtendedCount: 0,
      skuSpecialPhotoNoteCount: 0,
      prohibitedItemsTotal: 0,
      nonMfdsUnipassTotal: 0,
    },
    manufacturers: [],
    certifications: [],
    skuMappings: [],
    prohibitedItems: [],
    nonMfdsUnipassCerts: [],
  }
}

export default async function PurchasingQuarantinePage() {
  const user = await getCurrentUser()
  if (!user) return null

  const [access, workspaceUserId] = await Promise.all([
    getUserMenuAccess(user.id, user),
    getWorkspaceUserId(user.id),
  ])
  if (!access || !canAccessPage(access, '/purchasing/quarantine')) return null

  const canEdit = canEditMenu(access, '/purchasing/quarantine')
  const initialData = await getQuarantineOverview(workspaceUserId).catch((error) => {
    console.error(
      '[PurchasingQuarantinePage] getQuarantineOverview error:',
      error instanceof Error ? error.message : 'unknown',
    )
    return createEmptyOverview()
  })

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">검역·인증 관리</h1>
          <p className="text-xs text-muted-foreground">
            기구·용기 식품검역 · 해외제조업소(2년 주기) · 정밀/무작위 표본검사(+5년 자동 연장) · 촬영 특이사항 통합 관제
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/purchasing/import-documents"
            className="inline-flex items-center gap-1.5 rounded-md border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-900 transition-colors hover:bg-sky-100"
          >
            🚢 통관·배차·무역서류
          </Link>
        </div>
      </div>

      <QuarantineDashboard initialData={initialData} canEdit={canEdit} />
    </div>
  )
}
