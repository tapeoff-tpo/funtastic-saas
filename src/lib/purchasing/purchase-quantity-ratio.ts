export const CHAMBERT_SET_BUDGET_GROUP = '112226 세트 발주'
export const CHAMBERT_SET_COMPONENTS = new Map<string, number>([
  ['112226-0001', 1],
  ['112226-0002', 1],
  ['112226-0003', 1],
  ['112226-0004', 1],
  ['112226-0005', 1],
  ['112226-0006', 1],
  ['112226-0007', 6],
])

export type PurchaseQuantityCandidate = {
  sku: string
  allocatedQuantity: number
  moqProductGroupName?: string | null
  moqMinimumOrderQuantity?: number | null
  moqRoundingUnit?: number | null
  siblingOptionBundleGroupName?: string | null
  purchaseMinimumQuantity?: number | null
  purchaseRoundingUnit?: number | null
}

export function purchaseAllocationGroup(candidate: Omit<PurchaseQuantityCandidate, 'allocatedQuantity'>) {
  return candidate.moqProductGroupName?.trim() || candidate.siblingOptionBundleGroupName?.trim() || null
}

export function scalePurchaseAllocation<T extends PurchaseQuantityCandidate>(items: T[], percent: number): T[] {
  if (percent === 100) return items

  const scaled = items.map((item) => {
    const increment = Math.max(1, item.purchaseRoundingUnit ?? 1, item.moqRoundingUnit ?? 1)
    const allocatedQuantity = Math.floor(item.allocatedQuantity * percent / (100 * increment)) * increment
    return { ...item, allocatedQuantity }
  })
  const groups = new Map<string, T[]>()
  for (const item of scaled) {
    const group = purchaseAllocationGroup(item)
    if (!group) continue
    const members = groups.get(group) ?? []
    members.push(item)
    groups.set(group, members)
  }

  const meetsMinimum = (item: T) => item.allocatedQuantity >= Math.max(1, item.purchaseMinimumQuantity ?? 1)
  const heldGroups = new Set<string>()
  for (const [group, members] of groups) {
    const groupMinimum = Math.max(...members.map((item) => item.moqMinimumOrderQuantity ?? 0))
    const total = members.reduce((sum, item) => sum + item.allocatedQuantity, 0)
    const incompleteSet = group === CHAMBERT_SET_BUDGET_GROUP && members.length !== CHAMBERT_SET_COMPONENTS.size
    if (incompleteSet || total < groupMinimum || !members.every(meetsMinimum)) heldGroups.add(group)
  }

  return scaled.filter((item) => {
    const group = purchaseAllocationGroup(item)
    return meetsMinimum(item) && (!group || !heldGroups.has(group))
  })
}
