import { describe, expect, it } from 'vitest'
import { findHistoricalBulkCandidate } from './historical-bulk-outbound'

function completedMonths(august: number, september: number, october: number) {
  return [
    { month: '2026-08', quantity: august },
    { month: '2026-09', quantity: september },
    { month: '2026-10', quantity: october },
  ]
}

function episode(
  date: string,
  quantity: number,
  kind: 'order' | 'bulk_day' = 'order',
  attributableToOneMonth = true,
) {
  return { date, quantity, kind, attributableToOneMonth }
}

describe('findHistoricalBulkCandidate', () => {
  it('reduces the 3-month baseline for the isolated 900-unit bulk batch even with smaller November batches', () => {
    const result = findHistoricalBulkCandidate([
      episode('2026-09-14', 900, 'bulk_day'),
      episode('2026-11-17', 205, 'bulk_day'),
      episode('2026-11-25', 22, 'bulk_day'),
    ], completedMonths(19, 912, 5))

    expect(result).toEqual({
      date: '2026-09-14',
      kind: 'bulk_day',
      excludedQuantity: 900,
      originalAverage: 312,
      adjustedAverage: 12,
      adjustedRecentCompletedMonths: [12, 5],
    })
  })

  it.each(['2026-10-17', '2026-11-17'])(
    'retains a big order when a comparable independent order exists on %s',
    (laterDate) => {
      const completed = completedMonths(19, 912, laterDate.startsWith('2026-10') ? 455 : 5)

      expect(findHistoricalBulkCandidate([
        episode('2026-09-14', 900),
        episode(laterDate, 450),
      ], completed)).toBeNull()
    },
  )

  it.each([
    { rule: '100 units', quantity: 99, monthlyTotals: [10, 100, 0] as const },
    { rule: 'half of the affected month', quantity: 100, monthlyTotals: [9, 201, 0] as const },
    { rule: '40 percent of the completed period', quantity: 100, monthlyTotals: [100, 120, 40] as const },
  ])('keeps recorded demand if the order falls below $rule', ({ quantity, monthlyTotals }) => {
    expect(findHistoricalBulkCandidate(
      [episode('2026-09-14', quantity)],
      completedMonths(monthlyTotals[0], monthlyTotals[1], monthlyTotals[2]),
    )).toBeNull()
  })

  it('admits the exact quantitative thresholds and rounds only the resulting averages', () => {
    expect(findHistoricalBulkCandidate(
      [episode('2026-09-14', 100)],
      completedMonths(50, 200, 0),
    )).toMatchObject({
      excludedQuantity: 100,
      originalAverage: 83.3,
      adjustedAverage: 50,
      adjustedRecentCompletedMonths: [100, 0],
    })
  })

  it('does not mistake a current-month order for a completed-month adjustment', () => {
    expect(findHistoricalBulkCandidate(
      [episode('2026-11-17', 900)],
      completedMonths(19, 12, 5),
    )).toBeNull()
  })

  it('adjusts an ordinary order using its aggregated net quantity and keeps the latest month at zero', () => {
    expect(findHistoricalBulkCandidate(
      [episode('2026-10-23', 180)],
      completedMonths(15, 20, 180),
    )).toEqual({
      date: '2026-10-23',
      kind: 'order',
      excludedQuantity: 180,
      originalAverage: 71.7,
      adjustedAverage: 11.7,
      adjustedRecentCompletedMonths: [20, 0],
    })
  })

  it('retains a large order whose volume cannot be assigned to one month', () => {
    expect(findHistoricalBulkCandidate(
      [episode('2026-09-30', 180, 'order', false)],
      completedMonths(15, 200, 20),
    )).toBeNull()
  })

  it('does not erase a SKU’s whole demand history when no ordinary sales remain', () => {
    expect(findHistoricalBulkCandidate(
      [episode('2026-09-14', 900, 'bulk_day')],
      completedMonths(0, 900, 0),
    )).toBeNull()
  })
})
