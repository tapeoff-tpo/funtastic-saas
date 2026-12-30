import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import type { ReactNode } from 'react'

const actionMocks = vi.hoisted(() => ({
  adjustStockAction: vi.fn(),
  setStockAction: vi.fn(),
  getSkuWarehouseStocksAction: vi.fn(),
}))

vi.mock('./actions', () => ({
  adjustStockAction: actionMocks.adjustStockAction,
  setStockAction: actionMocks.setStockAction,
  getSkuWarehouseStocksAction: actionMocks.getSkuWarehouseStocksAction,
}))
vi.mock('./bulk-adjustment-dialog', () => ({ BulkAdjustmentDialog: () => null }))
vi.mock('./excel-upload-dialog', () => ({ ExcelUploadDialog: () => null }))
vi.mock('./history-dialog', () => ({ HistoryDialog: () => null }))
vi.mock('@/components/ui/synced-scroll', () => ({
  SyncedScrollContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

import { InventoryTable, type InventoryRow } from './inventory-table'

function makeRow(overrides: Partial<InventoryRow>): InventoryRow {
  return {
    id: 'inv-row-1',
    sku: '112226-0001',
    productName: '테스트 상품',
    optionName: '기본',
    warehouseZone: '1창고/2창고/쿠팡',
    sectorCode: 'A-01',
    availableStock: 56,
    oneWarehouseStock: 44,
    twoWarehouseStock: 7,
    coupangWarehouseStock: 5,
    primaryTotalStock: 0, // Simulates stale/zeroed legacy primary row
    currentMonthOutgoing: 12,
    threeMonthAverageOutgoing: 10,
    updatedAt: new Date('2026-12-29T00:00:00Z'),
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  actionMocks.adjustStockAction.mockResolvedValue({ success: true })
  actionMocks.getSkuWarehouseStocksAction.mockResolvedValue([])
})

afterEach(() => {
  cleanup()
})

describe('/inventory adjust modal real warehouse stock binding', () => {
  it('binds 1창고 real stock (44, 2) immediately instead of stale 0, updates when switching warehouse, and calculates projected stock', async () => {
    const rows: InventoryRow[] = [
      makeRow({
        id: 'inv-44',
        sku: 'SKU-44',
        oneWarehouseStock: 44,
        twoWarehouseStock: 7,
        coupangWarehouseStock: 5,
        availableStock: 56,
        primaryTotalStock: 0,
      }),
      makeRow({
        id: 'inv-2',
        sku: 'SKU-2',
        oneWarehouseStock: 2,
        twoWarehouseStock: 0,
        coupangWarehouseStock: 0,
        availableStock: 2,
        primaryTotalStock: 0,
      }),
    ]

    render(
      <NuqsTestingAdapter>
        <InventoryTable
          data={rows}
          total={2}
          page={1}
          pageSize={25}
          warehouseZones={['1창고', '2창고', '쿠팡']}
          searched
        />
      </NuqsTestingAdapter>,
    )

    // Open adjust modal for first row (1창고 = 44)
    const adjustButtons = screen.getAllByRole('button', { name: '조정' })
    fireEvent.click(adjustButtons[0])

    expect(screen.getByText('재고 조정')).toBeInTheDocument()
    const warehouseSelect = screen.getByLabelText('조정 창고') as HTMLSelectElement
    expect(warehouseSelect.value).toBe('1창고')
    expect(screen.getByText((_, el) => el?.tagName === 'P' && /SKU-44.*1창고 현재 재고: 44/.test(el.textContent ?? ''))).toBeInTheDocument()

    // Switch warehouse to 2창고 -> immediately shows 7
    fireEvent.change(warehouseSelect, { target: { value: '2창고' } })
    expect(screen.getByText((_, el) => el?.tagName === 'P' && /SKU-44.*2창고 현재 재고: 7/.test(el.textContent ?? ''))).toBeInTheDocument()

    // Switch warehouse to 쿠팡 -> immediately shows 5
    fireEvent.change(warehouseSelect, { target: { value: '쿠팡' } })
    expect(screen.getByText((_, el) => el?.tagName === 'P' && /SKU-44.*쿠팡 현재 재고: 5/.test(el.textContent ?? ''))).toBeInTheDocument()

    // Switch back to 1창고 (44), enter -4 -> projected stock 40
    fireEvent.change(warehouseSelect, { target: { value: '1창고' } })
    const deltaInput = screen.getByLabelText(/변동 수량/)
    fireEvent.change(deltaInput, { target: { value: '-4' } })
    expect(screen.getByText(/조정 후 예상 재고 \(1창고\):/)).toHaveTextContent('40')

    // Entering -50 shows warning and disables submit
    fireEvent.change(deltaInput, { target: { value: '-50' } })
    expect(screen.getByText(/현재 재고보다 많이 차감할 수 없습니다/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('사유'), { target: { value: 'physical_count' } })
    const submitButtons = screen.getAllByRole('button', { name: '조정' })
    const modalSubmitButton = submitButtons[submitButtons.length - 1]
    expect(modalSubmitButton).toBeDisabled()

    // Fix delta back to -4 and submit -> sends warehouseZone='1창고' & delta='-4'
    fireEvent.change(deltaInput, { target: { value: '-4' } })
    expect(modalSubmitButton).not.toBeDisabled()
    fireEvent.click(modalSubmitButton)

    await waitFor(() => expect(actionMocks.adjustStockAction).toHaveBeenCalledTimes(1))
    const submittedFormData = actionMocks.adjustStockAction.mock.calls[0][0] as FormData
    expect(submittedFormData.get('sku')).toBe('SKU-44')
    expect(submittedFormData.get('warehouseZone')).toBe('1창고')
    expect(submittedFormData.get('delta')).toBe('-4')
    expect(submittedFormData.get('reason')).toBe('physical_count')

    // Open adjust modal for second row (1창고 = 2)
    fireEvent.click(screen.getAllByRole('button', { name: '조정' })[1])
    expect(screen.getByText((_, el) => el?.tagName === 'P' && /SKU-2.*1창고 현재 재고: 2/.test(el.textContent ?? ''))).toBeInTheDocument()
  })
})
