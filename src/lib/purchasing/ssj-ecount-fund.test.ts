import { expect, it, vi } from 'vitest'
import { getSsjEcountPurchasing } from './ssj-ecount-fund'

const { parseSnapshot } = vi.hoisted(() => ({ parseSnapshot: vi.fn() }))

vi.mock('@/lib/db', () => ({
  db: { execute: vi.fn().mockResolvedValue([{ sku: '111297-0001', normal: '4.24', special: null }]) },
}))
vi.mock('./ecount-raw-files', () => ({
  getStoredEcountRawFiles: vi.fn().mockResolvedValue([{ kind: 'purchaseRequest' }]),
}))
vi.mock('./ecount-purchasing-sync', () => ({
  parseEcountPurchasingSnapshot: parseSnapshot,
}))

it('counts distinct supplier orders and deduplicates the same order across reports', async () => {
  const first = {
    sku: '111297-0001',
    purchaseManagementCode: '20261215-110151-11',
    purchaseDate: '2026-12-15',
    supplierOrderNumber: '3317052037347009579',
    quantity: 2000,
  }
  const second = { ...first, supplierOrderNumber: '3317230128366009579', quantity: 1000 }
  parseSnapshot.mockResolvedValue({
    activeRequests: [],
    purchaseCompleted: [first, second],
    confirmedChinaArrivals: [first, { ...second, supplierOrderNumber: null }],
  })

  const args = ['workspace', '2026-12-16', '2026-11-30'] as const
  const result = await getSsjEcountPurchasing(...args)
  expect(result?.debitCents).toBe(1_272_000)
  expect(result?.monthlyPayments).toEqual([
    { month: '2026-12', amountCents: 1_272_000, count: 2, unknown: 0 },
  ])

  const paidBulk = new Map([
    [JSON.stringify([first.purchaseManagementCode, first.sku]), { day: '2026-12-16', amount: 1_200_000 }],
  ])
  const bulkResult = await getSsjEcountPurchasing(...args, paidBulk)
  expect(bulkResult?.debitCents).toBe(1_200_000)
  expect(bulkResult?.monthlyPayments).toEqual([
    { month: '2026-12', amountCents: 1_200_000, count: 1, unknown: 0 },
  ])
})
