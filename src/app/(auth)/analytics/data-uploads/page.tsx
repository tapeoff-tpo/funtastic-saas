import Link from 'next/link'
import { eq } from 'drizzle-orm'
import { getCurrentUser } from '@/lib/auth/current-user'
import { getWorkspaceUserId } from '@/lib/admin-accounts/queries'
import { db } from '@/lib/db'
import { marketplaceConnections, excelImportTemplates } from '@/lib/db/schema'
import { DEFAULT_ORDER_IMPORT_TEMPLATES } from '@/lib/orders/default-import-templates'
import { OutboundReflectionActions } from '../../outbound-reflection/outbound-reflection-actions'
import { ActualShippingCostUpload } from '../actual-shipping-cost-upload'
import { ChannelSalesActions } from '../rocket-outbound/channel-sales-actions'
import MarketSettingsPage from '../../settings/market-settings/page'

const tabs = [
  { id: 'sabangnet', label: '사방넷' },
  { id: 'shipping', label: '배송비' },
  { id: 'bulk', label: '대량' },
  { id: 'coupang', label: '쿠팡' },
  { id: 'fees', label: '수수료 설정' },
] as const

export default async function DataUploadsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const user = await getCurrentUser()
  if (!user) return null
  const params = await searchParams
  const tab = tabs.some((item) => item.id === params.tab) ? params.tab : 'sabangnet'
  const userId = await getWorkspaceUserId(user.id)
  const [marketplaces, customTemplates] = tab === 'sabangnet' ? await Promise.all([
    db.select({ id: marketplaceConnections.marketplaceId, label: marketplaceConnections.displayName }).from(marketplaceConnections).where(eq(marketplaceConnections.userId, userId)),
    db.select({ id: excelImportTemplates.id, label: excelImportTemplates.name }).from(excelImportTemplates).where(eq(excelImportTemplates.userId, userId)),
  ]) : [[], []]
  const templates = [...DEFAULT_ORDER_IMPORT_TEMPLATES.filter((item) => item.id === 'default:sabangnet-sales-confirmation').map((item) => ({ id: item.id, label: item.name })), ...customTemplates]

  return <div className="space-y-4"><h1 className="text-xl font-bold">자료 업로드</h1>
    <nav aria-label="자료 종류" className="flex flex-wrap gap-2 border-b">{tabs.map((item) => <Link key={item.id} href={`/analytics/data-uploads?tab=${item.id}`} aria-current={tab === item.id ? 'page' : undefined} className={`border-b-2 px-4 py-2 text-sm ${tab === item.id ? 'border-primary font-semibold' : 'border-transparent text-muted-foreground'}`}>{item.label}</Link>)}</nav>
    {tab === 'sabangnet' && <><OutboundReflectionActions marketplaces={marketplaces} templates={templates} readyRows={0} appliedRows={0} applyInventory={false} defaultInventory={false} /><Link href="/outbound-reflection" className="inline-block text-sm underline">출고반영 대기열 확인</Link></>}
    {tab === 'shipping' && <ActualShippingCostUpload />}
    {tab === 'bulk' && <ChannelSalesActions defaultChannel="bulk" fixedChannel />}
    {tab === 'coupang' && <><ChannelSalesActions defaultChannel="rocket" fixedChannel /><div className="border-t py-3 text-sm text-muted-foreground">쿠팡 물류센터 입고배송비 파일은 별도 매칭 기능을 준비 중입니다.</div></>}
    {tab === 'fees' && <MarketSettingsPage />}
  </div>
}
