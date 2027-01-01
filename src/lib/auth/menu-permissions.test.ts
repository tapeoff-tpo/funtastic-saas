import { describe, expect, it } from 'vitest'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { canAccessApi, canAccessPage, canEditNewProducts, canUseMenu, MENU_PATHS, type MenuAccess } from './menu-permissions'

const restricted: MenuAccess = { superAdmin: false, allowedMenus: ['/purchasing/china-shipments'] }
describe('menu authorization policy', () => {
  it('lets product management verify and sync purchase links without granting unrelated cost editing', () => {
    const access = { superAdmin: false, allowedMenus: ['/new-products'] }
    expect(canAccessApi(access, '/api/purchasing/purchase-url-verification', 'GET')).toBe(true)
    expect(canAccessApi(access, '/api/purchasing/purchase-url-verification', 'POST')).toBe(true)
    expect(canAccessApi(access, '/api/purchasing/items', 'PATCH')).toBe(false)
    expect(canAccessApi({ superAdmin: false, allowedMenus: ['/orders'] }, '/api/purchasing/purchase-url-verification', 'POST')).toBe(false)
  })
  it('keeps client management independent while allowing quotes to read client choices', () => {
    const clients = { superAdmin: false, allowedMenus: ['/operations/clients'] }
    const quotes = { superAdmin: false, allowedMenus: ['/purchasing/quotes'] }
    expect(canAccessPage(clients, '/operations/clients')).toBe(true)
    expect(canAccessPage(clients, '/purchasing/quotes')).toBe(false)
    expect(canAccessPage(quotes, '/operations/clients')).toBe(false)
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
      expect(canAccessApi(clients, '/api/purchasing/quotes/clients', method)).toBe(true)
      expect(canAccessApi(clients, '/api/purchasing/quotes/clients/client-id', method)).toBe(true)
      expect(canAccessApi(quotes, '/api/purchasing/quotes/clients', method)).toBe(method === 'GET')
      expect(canAccessApi(quotes, '/api/purchasing/quotes/clients/client-id', method)).toBe(method === 'GET')
    }
    expect(canAccessApi(clients, '/api/purchasing/quotes', 'GET')).toBe(false)
    expect(canAccessApi(restricted, '/api/purchasing/quotes/clients', 'GET')).toBe(false)
  })
  it('allows image reads for purchasing users while reserving catalogue copying for product management', () => {
    expect(canAccessApi(restricted, '/api/purchasing/product-images')).toBe(true)
    expect(canAccessApi(restricted, '/api/purchasing/product-images/files/1')).toBe(true)
    expect(canAccessApi(restricted, '/api/new-products/catalogue-images', 'POST')).toBe(false)
    expect(canAccessApi({ superAdmin: false, allowedMenus: ['/new-products'] }, '/api/new-products/catalogue-images', 'POST')).toBe(true)
    expect(canAccessApi({ superAdmin: false, allowedMenus: ['/orders'] }, '/api/purchasing/product-images')).toBe(false)
  })
  it('allows manual CS only for an editable relevant menu', () => {
    for (const menu of ['/cs/inquiries', '/orders/claims']) {
      expect(canAccessApi({ superAdmin: false, allowedMenus: [menu] }, '/api/cs/manual', 'POST')).toBe(true)
      expect(canAccessApi({ superAdmin: false, allowedMenus: [menu], readOnlyMenus: [menu] }, '/api/cs/manual', 'POST')).toBe(false)
    }
    expect(canAccessApi({ superAdmin: false, allowedMenus: ['/orders'] }, '/api/cs/manual', 'POST')).toBe(false)
  })
  it('allows bot ingest API only for editable import/CS/claims menus', () => {
    for (const menu of ['/orders/import', '/orders/claims', '/cs/inquiries', '/cs']) {
      expect(canAccessApi({ superAdmin: false, allowedMenus: [menu] }, '/api/bot/ingest', 'POST')).toBe(true)
      expect(canAccessApi({ superAdmin: false, allowedMenus: [menu], readOnlyMenus: [menu] }, '/api/bot/ingest', 'POST')).toBe(false)
      expect(canAccessApi({ superAdmin: false, allowedMenus: [menu], readOnlyMenus: [menu] }, '/api/bot/ingest', 'GET')).toBe(true)
    }
    expect(canAccessApi({ superAdmin: false, allowedMenus: ['/purchasing/orders'] }, '/api/bot/ingest', 'POST')).toBe(false)
  })
  it('allows bot inquiries API only for the /cs/inquiries menu and enforces read-only', () => {
    const editable = { superAdmin: false, allowedMenus: ['/cs/inquiries'] }
    const readOnly = { superAdmin: false, allowedMenus: ['/cs/inquiries'], readOnlyMenus: ['/cs/inquiries'] }
    for (const path of [
      '/api/bot/inquiries',
      '/api/bot/inquiries/draft-targets',
      '/api/bot/inquiries/dispatch-queue',
      '/api/bot/inquiries/dispatch/claim',
      '/api/bot/inquiries/sample-id/draft',
      '/api/bot/inquiries/sample-id/result',
      '/api/bot/inquiries/sample-id/complete',
    ]) {
      expect(canAccessApi(editable, path, 'GET')).toBe(true)
      expect(canAccessApi(editable, path, 'POST')).toBe(true)
      expect(canAccessApi(readOnly, path, 'GET')).toBe(true)
      expect(canAccessApi(readOnly, path, 'POST')).toBe(false)
      expect(canAccessApi({ superAdmin: false, allowedMenus: ['/orders'] }, path, 'GET')).toBe(false)
    }
  })
  it('restricts inquiry and claim workflow APIs to their editable menus', () => {
    for (const [path, menu] of [['/api/cs/inquiries/id', '/cs/inquiries'], ['/api/cs/claims/id/workflow', '/orders/claims']]) {
      expect(canAccessApi({ superAdmin: false, allowedMenus: [menu] }, path, 'POST')).toBe(true)
      expect(canAccessApi({ superAdmin: false, allowedMenus: [menu] }, '/api/cs/collect', 'POST')).toBe(true)
      expect(canAccessApi({ superAdmin: false, allowedMenus: [menu], readOnlyMenus: [menu] }, path, 'POST')).toBe(false)
      expect(canAccessApi({ superAdmin: false, allowedMenus: ['/dashboard'] }, path, 'POST')).toBe(false)
    }
  })
  it('allows Naver safe import only for editable import/claims/inquiries menus', () => {
    for (const menu of ['/orders/import', '/orders/claims', '/cs/inquiries']) {
      expect(canAccessApi({ superAdmin: false, allowedMenus: [menu] }, '/api/orders/naver-safe-import', 'POST')).toBe(true)
      expect(
        canAccessApi({ superAdmin: false, allowedMenus: [menu], readOnlyMenus: [menu] }, '/api/orders/naver-safe-import', 'POST'),
      ).toBe(false)
    }
    expect(canAccessApi({ superAdmin: false, allowedMenus: ['/orders'] }, '/api/orders/naver-safe-import', 'POST')).toBe(false)
    expect(canAccessApi({ superAdmin: false, allowedMenus: ['/dashboard'] }, '/api/orders/naver-safe-import', 'POST')).toBe(false)
  })
  it('restricts /api/orders/bulk/mark-external-shipped to editable /orders menu', () => {
    const path = '/api/orders/bulk/mark-external-shipped'
    expect(canAccessApi({ superAdmin: false, allowedMenus: ['/orders'] }, path, 'POST')).toBe(true)
    expect(
      canAccessApi({ superAdmin: false, allowedMenus: ['/orders'], readOnlyMenus: ['/orders'] }, path, 'POST'),
    ).toBe(false)
    expect(canAccessApi({ superAdmin: false, allowedMenus: ['/orders/collect'] }, path, 'POST')).toBe(false)
    expect(canAccessApi({ superAdmin: false, allowedMenus: ['/orders/import'] }, path, 'POST')).toBe(false)
    expect(canAccessApi({ superAdmin: false, allowedMenus: ['/purchasing/orders'] }, path, 'POST')).toBe(false)
    expect(canAccessApi({ superAdmin: true, allowedMenus: [] }, path, 'POST')).toBe(true)
  })
  it('preserves existing admin business access and reserves account administration for super admins', () => {
    expect(MENU_PATHS.every((path) => canAccessPage({ superAdmin: false, allowedMenus: null }, path))).toBe(true)
    expect(canAccessPage({ superAdmin: false, allowedMenus: null }, '/admin/accounts')).toBe(false)
    expect(canAccessPage({ superAdmin: true, allowedMenus: [] }, '/admin/accounts')).toBe(true)
  })
  it('allows chosen menus and their details, not neighboring menus or APIs', () => {
    expect(canAccessPage(restricted, '/purchasing/china-shipments?shipmentId=1')).toBe(true)
    expect(canAccessApi(restricted, '/api/purchasing/china-shipments/1/import-documents', 'POST')).toBe(true)
    expect(canAccessApi(restricted, '/api/purchasing/items/export')).toBe(false)
    expect(canAccessPage(restricted, '/purchasing/saas-china-inventory')).toBe(false)
    expect(canAccessPage(restricted, '/dashboard')).toBe(false)
  })
  it('does not let parent menus grant separately listed children', () => {
    const access = { superAdmin: false, allowedMenus: ['/products', '/analytics', '/inventory'] }
    expect(canAccessPage(access, '/products/new')).toBe(true)
    expect(canAccessPage(access, '/products/mapping-codes')).toBe(false)
    expect(canAccessApi(access, '/api/products/mapping-codes/unmapped')).toBe(false)
    expect(canAccessPage(access, '/analytics/price-table')).toBe(false)
    expect(canAccessApi(access, '/api/inventory/adjustments/confirm', 'POST')).toBe(false)
  })
  it('rejects encoded sibling routes, traversal, prefix lookalikes and unknown future routes', () => {
    expect(canAccessPage(restricted, '/purchasing/china-shipments-old')).toBe(false)
    expect(canAccessPage(restricted, '/purchasing/china-shipments/../payment-flow')).toBe(false)
    expect(canAccessPage(restricted, '/purchasing/china-shipments%2f..%2fpayment-flow')).toBe(false)
    expect(canAccessPage(restricted, '//example.com/purchasing/china-shipments')).toBe(false)
    expect(canAccessApi(restricted, '/api/new-feature')).toBe(false)
  })
  it('keeps own account and the denial screen reachable with no business permissions', () => {
    const access = { superAdmin: false, allowedMenus: [] }
    expect(canAccessPage(access, '/settings/account')).toBe(true)
    expect(canAccessPage(access, '/access-denied')).toBe(true)
    expect(MENU_PATHS.some((path) => canUseMenu(access, path))).toBe(false)
  })
  it('shares only APIs that have legitimate consumers and keeps read-only lookups distinct', () => {
    const mapping = { superAdmin: false, allowedMenus: ['/products/mapping'] }
    expect(canAccessApi(mapping, '/api/products/mapping-codes/1', 'PATCH')).toBe(true)
    expect(canAccessApi(mapping, '/api/orders/lookup')).toBe(true)
    expect(canAccessApi(mapping, '/api/orders/1', 'DELETE')).toBe(false)
    const orders = { superAdmin: false, allowedMenus: ['/orders'] }
    expect(canAccessApi(orders, '/api/products/search', 'GET')).toBe(true)
    expect(canAccessApi(orders, '/api/products/search', 'POST')).toBe(false)
  })
  it('covers every current API family for an explicitly selected full menu list', () => {
    const root = join(process.cwd(), 'src/app/api')
    const uncovered: string[] = []
    function walk(folder: string, segments: string[]) {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        if (entry.isDirectory()) walk(join(folder, entry.name), [...segments, entry.name.startsWith('[') ? 'sample-id' : entry.name])
        else if (entry.name === 'route.ts') {
          const path = `/api/${segments.join('/')}`
          // Auth endpoints are excluded by the proxy matcher.
          if (path === '/api/health' || path.startsWith('/api/debug/') || path.startsWith('/api/auth/')) continue
          if (!canAccessApi({ superAdmin: false, allowedMenus: [...MENU_PATHS] }, path)) uncovered.push(path)
        }
      }
    }
    walk(root, [])
    expect(uncovered).toEqual([])
  })
  it('keeps shared order tools and deposit entry usable without granting their management screens', () => {
    const orders = { superAdmin: false, allowedMenus: ['/orders'] }
    expect(canAccessApi(orders, '/api/shipping/templates')).toBe(true)
    expect(canAccessPage(orders, '/shipping/templates')).toBe(false)
    expect(canAccessApi(orders, '/api/orders/collect/status')).toBe(true)
    expect(canAccessApi(orders, '/api/orders/collect', 'POST')).toBe(false)
    expect(canAccessApi(orders, '/api/products/mapping-codes', 'POST')).toBe(true)
    expect(canAccessApi(orders, '/api/products/mapping-codes/1', 'DELETE')).toBe(false)
    const collect = { superAdmin: false, allowedMenus: ['/orders/collect'] }
    expect(canAccessApi(collect, '/api/orders/manual-mapping/unmapped', 'GET')).toBe(true)
    expect(canAccessApi(collect, '/api/orders/manual-mapping/check', 'POST')).toBe(true)
    expect(canAccessApi(collect, '/api/orders/manual-mapping', 'POST')).toBe(true)
    expect(canAccessApi(collect, '/api/orders/manual-mapping/rematch', 'POST')).toBe(true)
    expect(canAccessApi(collect, '/api/orders/manual-mapping/set-split/preview', 'POST')).toBe(true)
    expect(canAccessApi(collect, '/api/orders/manual-mapping/set-split', 'POST')).toBe(true)
    expect(canAccessApi(collect, '/api/orders/manual-mapping/set-hold', 'POST')).toBe(true)
    expect(canAccessApi(collect, '/api/products/search', 'GET')).toBe(true)
    expect(canAccessApi({ ...collect, readOnlyMenus: ['/orders/collect'] }, '/api/orders/manual-mapping/unmapped', 'GET')).toBe(true)
    expect(canAccessApi({ ...collect, readOnlyMenus: ['/orders/collect'] }, '/api/orders/manual-mapping', 'POST')).toBe(false)
    expect(canAccessApi({ ...collect, readOnlyMenus: ['/orders/collect'] }, '/api/orders/manual-mapping/rematch', 'POST')).toBe(false)
    expect(canAccessApi({ ...collect, readOnlyMenus: ['/orders/collect'] }, '/api/orders/manual-mapping/set-split', 'POST')).toBe(false)
    expect(canAccessApi({ ...collect, readOnlyMenus: ['/orders/collect'] }, '/api/orders/manual-mapping/set-hold', 'POST')).toBe(false)
    expect(canAccessApi(restricted, '/api/orders/manual-mapping', 'POST')).toBe(false)
    expect(canAccessApi(restricted, '/api/orders/manual-mapping/set-split', 'POST')).toBe(false)
    const finance = { superAdmin: false, allowedMenus: ['/purchasing/payment-flow'] }
    expect(canAccessApi(finance, '/api/purchasing/purchase-requests/1/bulk-payment-deposit', 'PATCH')).toBe(true)
    expect(canAccessApi(finance, '/api/purchasing/purchase-requests/bulk-delete', 'POST')).toBe(false)
  })
  it('requires the purchasing operations or overdue menu for inspection, not review alone', () => {
    const api = '/api/purchasing/purchase-requests/1/inspection'
    expect(canAccessApi({ superAdmin: false, allowedMenus: ['/purchasing/purchases'] }, api, 'POST')).toBe(false)
    expect(canAccessApi({ superAdmin: false, allowedMenus: ['/purchasing/orders'] }, api, 'POST')).toBe(true)
    for (const suffix of ['/issues', '/correction', '/issues/issue/attachments/photo']) {
      expect(canAccessApi({ superAdmin: false, allowedMenus: ['/purchasing/purchases'] }, api + suffix, 'POST')).toBe(false)
      expect(canAccessApi({ superAdmin: false, allowedMenus: ['/purchasing/orders'] }, api + suffix, 'POST')).toBe(true)
    }
  })
  it('lets invoice users prepare and export documents without granting shipment editing', () => {
    const access = { superAdmin: false, allowedMenus: ['/purchasing/import-documents'] }
    expect(canAccessPage(access, '/purchasing/import-documents')).toBe(true)
    expect(canAccessPage(access, '/purchasing/china-shipments')).toBe(false)
    expect(canAccessApi(access, '/api/purchasing/china-shipments/1/import-documents', 'GET')).toBe(true)
    expect(canAccessApi(access, '/api/purchasing/china-shipments/1/import-documents', 'POST')).toBe(true)
    expect(canAccessApi(access, '/api/purchasing/china-shipments/1/workbook', 'POST')).toBe(false)
    expect(canAccessApi(access, '/api/purchasing/china-shipments/1/import-documents/other', 'POST')).toBe(false)
  })
})

it('allows the inbound board only through the trade documents menu', () => {
  const trade = { superAdmin: false, allowedMenus: ['/purchasing/import-documents'] }
  const outbound = { superAdmin: false, allowedMenus: ['/purchasing/china-shipments'] }
  for (const method of ['GET', 'POST', 'PATCH']) {
    expect(canAccessApi(trade, '/api/purchasing/inbound-board', method)).toBe(true)
    expect(canAccessApi(outbound, '/api/purchasing/inbound-board', method)).toBe(false)
  }
})

it('allows product reads while blocking direct writes for read-only accounts', () => {
  const access = { superAdmin: false, allowedMenus: ['/new-products', '/costs'], newProductsReadOnly: true }
  expect(canEditNewProducts(access)).toBe(false)
  expect(canAccessPage(access, '/new-products?item=123')).toBe(true)
  expect(canAccessApi(access, '/api/new-products/items/123')).toBe(true)
  expect(canAccessApi(access, '/api/new-products/attachments/123')).toBe(true)
  expect(canAccessApi(access, '/api/new-products/attachments', 'POST')).toBe(false)
  expect(canAccessApi(access, '/api/new-products/attachments/123', 'DELETE')).toBe(false)
  expect(canAccessApi(access, '/api/purchasing/purchase-url-verification', 'POST')).toBe(false)
  expect(canAccessApi({ ...access, allowedMenus: null }, '/api/new-products/works-sync', 'POST')).toBe(false)
  expect(canAccessApi({ ...access, newProductsReadOnly: false }, '/api/new-products/works-sync', 'POST')).toBe(true)
  expect(canAccessApi({ ...access, superAdmin: true }, '/api/new-products/works-sync', 'POST')).toBe(true)
})

it('enforces menu read-only independently across sections', () => {
  const access = {
    superAdmin: false,
    allowedMenus: ['/inventory', '/purchasing/china-shipments', '/purchasing/orders', '/purchasing/inbound-board'],
    readOnlyMenus: ['/inventory', '/purchasing/orders', '/purchasing/inbound-board'],
    canDeletePurchases: true,
  }
  expect(canAccessPage(access, '/inventory')).toBe(true)
  expect(canAccessApi(access, '/api/inventory/export')).toBe(true)
  expect(canAccessApi(access, '/api/inventory/bulk-upload', 'POST')).toBe(false)
  expect(canAccessApi(access, '/api/purchasing/china-shipments/123/workbook', 'POST')).toBe(true)
  expect(canAccessApi(access, '/api/purchasing/purchase-requests/123/inspection', 'POST')).toBe(false)
  expect(canAccessApi(access, '/api/purchasing/inbound-board')).toBe(true)
  expect(canAccessApi(access, '/api/purchasing/inbound-board', 'PATCH')).toBe(false)
  expect(canAccessApi({ ...access, allowedMenus: null }, '/api/inventory/bulk-upload', 'POST')).toBe(false)
})

it('maps /purchasing/quarantine page and quarantine APIs cleanly', () => {
  const quarantineAccess = { superAdmin: false, allowedMenus: ['/purchasing/quarantine'] }
  const tradeAccess = { superAdmin: false, allowedMenus: ['/purchasing/import-documents'] }
  const ordersOnly = { superAdmin: false, allowedMenus: ['/orders'] }

  expect(canAccessPage(quarantineAccess, '/purchasing/quarantine')).toBe(true)
  expect(canAccessPage(ordersOnly, '/purchasing/quarantine')).toBe(false)

  expect(canAccessApi(quarantineAccess, '/api/bot/quarantine/sync', 'GET')).toBe(true)
  expect(canAccessApi(quarantineAccess, '/api/purchasing/quarantine/certifications', 'POST')).toBe(true)
  expect(canAccessApi(tradeAccess, '/api/bot/quarantine/sync', 'GET')).toBe(true)
  expect(canAccessApi(ordersOnly, '/api/bot/quarantine/sync', 'GET')).toBe(false)
  expect(canAccessApi(ordersOnly, '/api/purchasing/quarantine/certifications', 'POST')).toBe(false)
})

it('maps /marketing/calendar page and bot/web marketing calendar APIs cleanly', () => {
  const editable = { superAdmin: false, allowedMenus: ['/marketing/calendar'] }
  const readOnly = {
    superAdmin: false,
    allowedMenus: ['/marketing/calendar'],
    readOnlyMenus: ['/marketing/calendar'],
  }
  const ordersOnly = { superAdmin: false, allowedMenus: ['/orders'] }

  expect(canAccessPage(editable, '/marketing/calendar')).toBe(true)
  expect(canAccessPage(ordersOnly, '/marketing/calendar')).toBe(false)

  for (const apiPath of ['/api/marketing/calendar', '/api/bot/marketing/calendar']) {
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
      expect(canAccessApi(editable, apiPath, method)).toBe(true)
      expect(canAccessApi(ordersOnly, apiPath, method)).toBe(false)
    }
    expect(canAccessApi(readOnly, apiPath, 'GET')).toBe(true)
    expect(canAccessApi(readOnly, apiPath, 'POST')).toBe(false)
    expect(canAccessApi(readOnly, apiPath, 'PATCH')).toBe(false)
    expect(canAccessApi(readOnly, apiPath, 'DELETE')).toBe(false)
  }
})

it('maps /analytics product-intelligence web, export, and bot APIs cleanly', () => {
  const analyticsAccess = { superAdmin: false, allowedMenus: ['/analytics'] }
  const reportAccess = { superAdmin: false, allowedMenus: ['/analytics/sales-report'] }
  const deadStockAccess = { superAdmin: false, allowedMenus: ['/inventory/dead-stock'] }
  const inventoryOnly = { superAdmin: false, allowedMenus: ['/inventory'] }
  const ordersOnly = { superAdmin: false, allowedMenus: ['/orders'] }

  expect(canAccessPage(deadStockAccess, '/inventory/dead-stock')).toBe(true)
  expect(canAccessPage(deadStockAccess, '/analytics/dead-stock')).toBe(true)
  expect(canAccessPage(analyticsAccess, '/inventory/dead-stock')).toBe(true)
  expect(canAccessPage(analyticsAccess, '/analytics/dead-stock')).toBe(true)
  expect(canAccessPage(inventoryOnly, '/inventory/dead-stock')).toBe(false)
  expect(canAccessPage(ordersOnly, '/inventory/dead-stock')).toBe(false)
  expect(canAccessPage(ordersOnly, '/analytics/dead-stock')).toBe(false)

  for (const apiPath of [
    '/api/analytics/product-intelligence',
    '/api/analytics/product-intelligence/export',
    '/api/analytics/dead-stock/reserve-exclusions',
    '/api/bot/analytics/product-intelligence',
  ]) {
    expect(canAccessApi(analyticsAccess, apiPath, 'GET')).toBe(true)
    expect(canAccessApi(reportAccess, apiPath, 'GET')).toBe(true)
    expect(canAccessApi(deadStockAccess, apiPath, 'GET')).toBe(true)
    expect(canAccessApi(ordersOnly, apiPath, 'GET')).toBe(false)
  }

  expect(canAccessApi(deadStockAccess, '/api/analytics/dead-stock/reserve-exclusions', 'POST')).toBe(true)
  expect(
    canAccessApi(
      { ...deadStockAccess, readOnlyMenus: ['/inventory/dead-stock'] },
      '/api/analytics/dead-stock/reserve-exclusions',
      'POST',
    ),
  ).toBe(false)
})

it('maps /analytics/settlements page and bot/web settlement calendar APIs cleanly', () => {
  const editable = { superAdmin: false, allowedMenus: ['/analytics/settlements'] }
  const readOnly = {
    superAdmin: false,
    allowedMenus: ['/analytics/settlements'],
    readOnlyMenus: ['/analytics/settlements'],
  }
  const ordersOnly = { superAdmin: false, allowedMenus: ['/orders'] }

  expect(canAccessPage(editable, '/analytics/settlements')).toBe(true)
  expect(canAccessPage(ordersOnly, '/analytics/settlements')).toBe(false)

  for (const apiPath of ['/api/analytics/settlements', '/api/bot/analytics/settlement-calendar']) {
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
      expect(canAccessApi(editable, apiPath, method)).toBe(true)
      expect(canAccessApi(ordersOnly, apiPath, method)).toBe(false)
    }
    expect(canAccessApi(readOnly, apiPath, 'GET')).toBe(true)
    expect(canAccessApi(readOnly, apiPath, 'POST')).toBe(false)
    expect(canAccessApi(readOnly, apiPath, 'PATCH')).toBe(false)
    expect(canAccessApi(readOnly, apiPath, 'DELETE')).toBe(false)
  }
})
