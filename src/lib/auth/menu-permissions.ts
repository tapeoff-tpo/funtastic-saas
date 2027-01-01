import { PRODUCT_OPERATIONS_PATH, PRODUCT_OPERATIONS_TABS } from '@/lib/operations/product-operations'

/** Shared menu catalogue. Parent access never grants a separately listed child. */
export const MENU_PERMISSION_GROUPS = [
  { title: '기본', items: [['/dashboard', '대시보드']] },
  { title: '주문·CS·출고', items: [
    ['/orders', '전체 주문'], ['/orders/collect', '주문 수집'], ['/orders/import', '주문 가져오기'],
    ['/orders/claims', '클레임 관리'], ['/cs', '상품검수/CS'], ['/cs/inquiries', '문의'],
    ['/shipping', '출고 작업'], ['/shipping/held', '미발송 관리'], ['/shipping/scan', '바코드 스캔/출고'],
    ['/shipping/office-recall', '회수송장 스캔·폐기'],
    ['/shipping/invoice', '송장 업로드 현황'], ['/shipping/combined', '합포장 관리'],
    ['/shipping/split', '분할배송'], ['/shipping/templates', '택배 양식 관리'], ['/shipping/print', '배송 라벨 인쇄'],
  ] },
  { title: '상품·품목', items: [
    ['/new-products', '상품관리'], ['/operations/sourcing', '소싱'], ['/costs', '품목·원가'],
    ['/products', '상품 관리(마켓)'], ['/products/mapping', '매핑관리'], ['/products/mapping-codes', '매핑코드 마스터'],
    ['/products/categories', '카테고리'], ['/products/marketplace-categories', '카테고리 매핑'],
  ] },
  { title: '발주·입고', items: [
    ['/purchasing/purchases', '발주검토'], ['/purchasing/orders', '발주'], ['/purchasing/payment-flow', '발주금액'],
    ['/purchasing/raw-data', '발주 로우데이터'], ['/purchasing/overdue', '구매/입고지연'],
  ] },
  { title: '중국재고·출고', items: [
    ['/purchasing/china-inventory', '중국재고'], ['/purchasing/saas-china-inventory', '중국재고(SaaS)'],
    ['/purchasing/china-shipments', '중국출고'],
    ['/purchasing/import-documents', '무역서류'],
    ['/purchasing/quarantine', '검역·인증 관리'],
    ['/purchasing/shipment-costs', '원가계산'],
    ['/purchasing/shipment-cost-analysis', '원가분석'],
  ] },
  { title: '재고관리', items: [
    ['/inventory', '재고관리'], ['/inventory/adjustments', '입출고관리'], ['/inventory/dead-stock', '악성재고'],
  ] },
  { title: '상품등록·광고', items: [
    ['/operations/coupang-registration', '쿠팡상품등록'],
    ['/analytics/price-table', '판매가 테이블'], ['/operations/marketplace-registration', '상품 등록 관리'],
    ['/operations/detail-pages', '상세페이지 제작'], ['/operations/deal-calendar', '딜 캘린더'],
  ] },
  { title: '매출분석', items: [
    ['/analytics/sales-report', '매출 · 손익 보고'],
    ['/marketing/calendar', '마케팅 캘린더'],
    ['/analytics', '상품 · 재고 판매분석'], ['/analytics/data-uploads', '자료 업로드'], ['/analytics/clearance', '재고정리 운영'], ['/analytics/settlements', '정산 캘린더'],
    ['/analytics/rocket-outbound', '로켓배송/대량 매출'], ['/analytics/short-meeting', '숏미팅'],
    ['/analytics/sabangnet-review', '사방넷 검수'],
  ] },
  { title: '운영', items: [
    ['/purchasing/inbound-board', '게시판'], ['/outbound-reflection', '출고반영'], ['/purchasing/deposits', '입금·세금계산서'],
    ['/operations/ai-accounts', 'AI 계정공유'], ['/purchasing/quotes', '견적서'], ['/operations/clients', '거래처 정보'], ['/operations/flow', '운영 흐름'], ['/admin/dev-log', '개발 작업 일지'],
  ] },
  { title: '설정', items: [
    ['/settings/company', '회사 설정'], ['/settings/marketplaces', '마켓연동'], ['/settings/market-settings', '마켓설정'],
  ] },
] as const

export const MENU_PATHS: readonly string[] = MENU_PERMISSION_GROUPS.flatMap((group) => group.items.map(([path]) => path))
export type MenuAccess = { superAdmin: boolean; allowedMenus: string[] | null; canDeletePurchases?: boolean; newProductsReadOnly?: boolean; readOnlyMenus?: string[] }
export const UNRESTRICTED_MENU_ACCESS: MenuAccess = { superAdmin: true, allowedMenus: null }

const matches = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`)
const menuPathsByLength = [...MENU_PATHS].sort((a, b) => b.length - a.length)

export function normalizeMenuPath(href: string): string {
  // Treat encoded slashes and dot segments like the URL router, never as a way
  // to fall through to an unrestricted parent menu.
  try {
    const decoded = decodeURIComponent(href.split(/[?#]/)[0]).replaceAll('\\', '/')
    if (!decoded.startsWith('/') || decoded.startsWith('//')) return '/__invalid__'
    return new URL(decoded, 'https://menu.local').pathname.replace(/\/+$/, '') || '/'
  } catch { return '/__invalid__' }
}

export function menuForPage(href: string): string | null {
  const path = normalizeMenuPath(href)
  if (path === '/purchasing') return '/purchasing/orders'
  if (matches(path, '/mobile/inspection')) return '/cs'
  if (matches(path, '/analytics/dead-stock')) return '/inventory/dead-stock'
  return menuPathsByLength.find((menu) => matches(path, menu)) ?? null
}

export function canUseMenu(access: MenuAccess, menu: string): boolean {
  if (matches(menu, '/admin/accounts')) return access.superAdmin
  return access.superAdmin || access.allowedMenus === null || access.allowedMenus.includes(menu)
}

export const NEW_PRODUCTS_MENU = '/new-products'

export function isMenuReadOnly(access: MenuAccess, menu: string): boolean {
  return !access.superAdmin && Boolean(
    access.readOnlyMenus?.includes(menu) || (menu === NEW_PRODUCTS_MENU && access.newProductsReadOnly),
  )
}

export function canEditMenu(access: MenuAccess | null, menu: string): boolean {
  return Boolean(access && canUseMenu(access, menu) && !isMenuReadOnly(access, menu))
}

export function canEditNewProducts(access: MenuAccess | null): boolean {
  return canEditMenu(access, NEW_PRODUCTS_MENU)
}

export function canDeletePurchaseRequests(access: MenuAccess | null): boolean {
  return Boolean(access && (access.superAdmin || (
    access.canDeletePurchases && ['/purchasing/orders', '/purchasing/purchases', '/purchasing/overdue'].some((menu) => canEditMenu(access, menu))
  )))
}

export function canAccessInboundBoard(access: MenuAccess): boolean {
  return canUseMenu(access, '/purchasing/inbound-board')
    || (access.readOnlyMenus === undefined && canUseMenu(access, '/purchasing/import-documents'))
}

export function canEditInboundBoard(access: MenuAccess): boolean {
  return canEditMenu(access, '/purchasing/inbound-board')
    || (access.readOnlyMenus === undefined && canEditMenu(access, '/purchasing/import-documents'))
}

export function canAccessPage(access: MenuAccess, href: string): boolean {
  const path = normalizeMenuPath(href)
  if (matches(path, '/admin/accounts')) return access.superAdmin
  if (path === '/purchasing/inbound-board') return canAccessInboundBoard(access)
  if (matches(path, '/purchasing/shipment-cost-analysis')) {
    return canUseMenu(access, '/purchasing/shipment-cost-analysis') || canUseMenu(access, '/purchasing/shipment-costs')
  }
  if (matches(path, '/analytics/sales-report')) {
    return canUseMenu(access, '/analytics/sales-report') || canUseMenu(access, '/analytics')
  }
  if (matches(path, '/inventory/dead-stock') || matches(path, '/analytics/dead-stock')) {
    return canUseMenu(access, '/inventory/dead-stock') || canUseMenu(access, '/analytics')
  }
  if (matches(path, '/shipping/office-recall') || matches(path, '/cs/office-recall')) {
    return canUseMenu(access, '/shipping/office-recall') || canUseMenu(access, '/shipping/scan')
  }
  if (path === PRODUCT_OPERATIONS_PATH) return PRODUCT_OPERATIONS_TABS.some((tab) => tab.menus.some((menu) => canUseMenu(access, menu)))
  if (['/', '/access-denied', '/settings', '/settings/account', '/settings/menu', '/change-password', '/manifest.webmanifest', '/favicon.ico', '/window.svg', '/vercel.svg', '/next.svg', '/globe.svg', '/file.svg'].includes(path)) return true
  if (matches(path, '/downloads')) {
    const menu = path.includes('1688') ? '/costs' : path.includes('sms-bridge') ? '/operations/ai-accounts' : '/operations/marketplace-registration'
    return canUseMenu(access, menu)
  }
  const menu = menuForPage(path)
  return menu ? canUseMenu(access, menu) : access.superAdmin || access.allowedMenus === null
}

/** Shared APIs list all legitimate consuming menus, never trust Referer. */
const API_MENU_RULES: Array<[string, string[]]> = [
  ['/api/purchasing/product-images', ['/purchasing/orders', '/purchasing/overdue', '/purchasing/china-shipments']],
  ['/api/purchasing/purchase-requests/recommendations', ['/purchasing/purchases']],
  ['/api/purchasing/purchase-requests/budget-comparison', ['/purchasing/purchases']],
  ['/api/purchasing/purchase-requests/manual-candidates', ['/purchasing/purchases']],
  ['/api/purchasing/purchase-requests', ['/purchasing/purchases', '/purchasing/orders', '/purchasing/overdue']],
  ['/api/purchasing/purchase-orders', ['/purchasing/purchases', '/purchasing/orders', '/purchasing/overdue']],
  ['/api/purchasing/items', ['/costs']], ['/api/purchasing/purchase-urls', ['/costs']],
    ['/api/purchasing/purchase-url-verification', ['/costs', '/new-products']], ['/api/purchasing/discontinued-products', ['/costs']],
  ['/api/products/mapping-codes', ['/products/mapping-codes', '/products/mapping']],
  ['/api/orders/manual-mapping', ['/orders/collect', '/orders', '/products/mapping', '/products/mapping-codes']],
  ['/api/orders/apply-mappings', ['/orders', '/orders/collect', '/products/mapping']],
  ['/api/orders/unapply-mappings', ['/orders', '/products/mapping']],
  ['/api/orders/lookup', ['/orders', '/products/mapping']],
  ['/api/orders/bulk/mark-external-shipped', ['/orders']],
  ['/api/orders/naver-safe-import', ['/orders/import', '/orders/claims', '/cs/inquiries']],
  ['/api/analytics/channel-sales', ['/analytics/rocket-outbound', '/analytics/data-uploads', '/analytics/sales-report', '/analytics']],
  ['/api/analytics/shipping-costs', ['/analytics', '/analytics/data-uploads']], ['/api/analytics/product-costs', ['/analytics']],
  ['/api/outbound-reflection/import', ['/outbound-reflection', '/analytics/data-uploads']],
  ['/api/analytics/opportunities', ['/analytics/short-meeting']], ['/api/analytics/box-costs', ['/analytics']],
  ['/api/marketplace/credentials', ['/settings/marketplaces']], ['/api/cafe24/callback', ['/settings/marketplaces']],
  ['/api/cs/manual', ['/cs/inquiries', '/orders/claims']],
  ['/api/bot/health', ['/dashboard']],
  ['/api/bot/ingest', ['/orders/import', '/orders/claims', '/cs/inquiries', '/cs']],
  ['/api/bot/inquiries', ['/cs/inquiries']],
  ['/api/bot/shipping/office-recalls', ['/shipping/office-recall', '/shipping/scan', '/orders', '/shipping/held', '/cs', '/orders/claims']],
  ['/api/bot/claims/inspections', ['/cs', '/orders/claims', '/shipping/office-recall', '/shipping/scan']],
  ['/api/shipping/office-recalls', ['/shipping/office-recall', '/shipping/scan', '/orders', '/shipping/held', '/cs', '/orders/claims']],
  ['/api/bot/shipping/blocked-waybills', ['/shipping/office-recall', '/shipping/scan', '/orders', '/shipping/held']],
  ['/api/bot/shipping/unshipped-waybills', ['/shipping/office-recall', '/shipping/scan', '/orders', '/shipping/held']],
  ['/api/bot/shipping/inbound-schedules', ['/shipping/office-recall', '/shipping/scan', '/orders', '/purchasing/inbound-board']],
  ['/api/bot/shipping/reprint-queue', ['/shipping/office-recall', '/shipping/scan', '/orders', '/shipping/held']],
  ['/api/bot/trade', ['/purchasing/import-documents', '/purchasing/china-shipments', '/purchasing/inbound-board']],
  ['/api/bot/quarantine', ['/purchasing/quarantine', '/purchasing/import-documents']],
  ['/api/purchasing/quarantine', ['/purchasing/quarantine', '/purchasing/import-documents']],
  ['/api/bot/costs', ['/costs']],
  ['/api/bot/analytics/settlement-calendar', ['/analytics/settlements', '/analytics', '/analytics/sales-report']],
  ['/api/bot/analytics', ['/analytics', '/analytics/sales-report', '/inventory/dead-stock']],
  ['/api/bot/marketing', ['/marketing/calendar']],
  ['/api/marketing/calendar', ['/marketing/calendar']],
  ['/api/analytics/sales-report', ['/analytics', '/analytics/sales-report']],
  ['/api/analytics/product-intelligence', ['/analytics', '/analytics/sales-report', '/inventory/dead-stock']],
  ['/api/analytics/dead-stock', ['/inventory/dead-stock', '/analytics', '/analytics/sales-report']],
  ['/api/costs/batches', ['/costs']],
  ['/api/shipping/reprint-queue', ['/shipping/scan', '/orders', '/shipping/held', '/purchasing/import-documents']],
  ['/api/cs/inquiries', ['/cs/inquiries']], ['/api/cs/claims', ['/orders/claims']],
  ['/api/cs/orders', ['/cs', '/cs/inquiries', '/orders/claims', '/orders']],
  ['/api/cs/collect', ['/cs/inquiries', '/orders/claims', '/cs']], ['/api/cs/barcode', ['/cs']],
  ['/api/mobile/inspection', ['/cs']], ['/api/claims', ['/orders', '/orders/claims', '/cs']],
  ['/api/orders/claims', ['/orders', '/orders/claims', '/cs']],
  ['/api/sms-bridge', ['/operations/ai-accounts']],
  ['/api/shipping/upload', ['/shipping/invoice', '/orders', '/shipping/scan']],
  ['/api/shipping/export', ['/shipping', '/orders']], ['/api/shipping/import', ['/shipping', '/orders']],
  ['/api/shipping/daesin', ['/shipping', '/orders']], ['/api/shipping/kyungdong', ['/shipping', '/orders']],
  ['/api/shipping/cj', ['/shipping', '/orders']], ['/api/shipping/classify', ['/shipping', '/orders']],
  ['/api/inventory/incoming', ['/inventory']], ['/api/inventory/bulk-upload', ['/inventory']],
  ['/api/inventory/export', ['/inventory']],
]

export function canAccessApi(access: MenuAccess, href: string, method = 'GET'): boolean {
  const path = normalizeMenuPath(href)
  const writes = !['GET', 'HEAD', 'OPTIONS'].includes(method) || path === '/api/cafe24/callback'
  if (matches(path, '/api/purchasing/inbound-board')) {
    return writes
      ? canEditInboundBoard(access) || (method === 'POST' && canEditMenu(access, '/purchasing/import-documents'))
      : canAccessInboundBoard(access)
  }
  if (/^\/api\/purchasing\/china-shipments\/[^/]+\/import-documents$/.test(path)) {
    return ['/purchasing/china-shipments', '/purchasing/import-documents', '/purchasing/shipment-costs'].some((menu) => canUseMenu(access, menu))
  }
  const apiMenu = menuForPage(path.slice(4))
  if (writes && apiMenu && isMenuReadOnly(access, apiMenu)) return false
  if (writes && !access.superAdmin && (access.readOnlyMenus?.length || access.newProductsReadOnly)) {
    access = { ...access, allowedMenus: (access.allowedMenus ?? [...MENU_PATHS]).filter((menu) => !isMenuReadOnly(access, menu)) }
  }
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    if (matches(path, '/api/new-products')) return canEditNewProducts(access)
    if (matches(path, '/api/purchasing/purchase-url-verification') && isMenuReadOnly(access, NEW_PRODUCTS_MENU)) return false
  }
  if (path === '/api/menu-access' || path === '/api/settings/menu-order' || path === '/api/check-ip') return true
  if (matches(path, '/api/purchasing/quotes/clients')) {
    return (method === 'GET' ? ['/operations/clients', '/purchasing/quotes'] : ['/operations/clients'])
      .some((menu) => canUseMenu(access, menu))
  }
  if (/^\/api\/purchasing\/purchase-requests\/[^/]+\/inspection(?:\/(?:labels|correction|issues(?:\/[^/]+\/attachments\/[^/]+)?))?$/.test(path)) {
    return ['/purchasing/orders', '/purchasing/overdue'].some((menu) => canUseMenu(access, menu))
  }
  if (/^\/api\/purchasing\/purchase-requests\/[^/]+\/bulk-payment-deposit$/.test(path)) {
    return ['/purchasing/orders', '/purchasing/payment-flow'].some((menu) => canUseMenu(access, menu))
  }
  if (path === '/api/shipping/templates' && method === 'GET') {
    return ['/shipping/templates', '/orders', '/shipping', '/shipping/print'].some((menu) => canUseMenu(access, menu))
  }
  if (path === '/api/orders/collect/status' && method === 'GET') {
    return ['/orders', '/orders/collect'].some((menu) => canUseMenu(access, menu))
  }
  if (path === '/api/products/mapping-codes' && method === 'POST' && canUseMenu(access, '/orders')) return true
  if (path === '/api/products/search' && method === 'GET') {
    return canUseMenu(access, '/products') || ['/orders', '/orders/collect', '/products/mapping', '/products/mapping-codes', '/inventory', '/inventory/adjustments', '/cs', '/shipping', '/shipping/scan']
      .some((menu) => canUseMenu(access, menu))
  }
  if (matches(path, '/api/products/marketplace-categories')) {
    return ['/products/marketplace-categories', '/products/categories', ...(method === 'GET' ? ['/products'] : [])]
      .some((menu) => canUseMenu(access, menu))
  }
  const rule = API_MENU_RULES.find(([prefix]) => matches(path, prefix))
  if (rule) return rule[1].some((menu) => canUseMenu(access, menu))
  if (!path.startsWith('/api/')) return false
  return canAccessPage(access, path.slice(4))
}
