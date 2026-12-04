import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ writeFile: vi.fn() }))
vi.mock('xlsx', async (importOriginal) => ({
  ...await importOriginal<typeof import('xlsx')>(),
  writeFile: mocks.writeFile,
}))

import { downloadShortMeetingPurchaseWorkbook } from './short-meeting-purchase-export'

describe('purchase export stage', () => {
  it('distinguishes the provisional first-round file without changing the completed-day filename', () => {
    downloadShortMeetingPurchaseWorkbook([], '2026-11-30', true)
    expect(mocks.writeFile).toHaveBeenLastCalledWith(expect.anything(), '숏미팅_발주_2026-11-30_1차기준.xlsx')
    downloadShortMeetingPurchaseWorkbook([], '2026-11-30')
    expect(mocks.writeFile).toHaveBeenLastCalledWith(expect.anything(), '숏미팅_발주_2026-11-30.xlsx')
  })
})
