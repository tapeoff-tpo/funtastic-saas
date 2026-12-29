/** Frozen fulfillment components captured when an order item is confirmed. */
export type LockedComponent = {
  sku: string
  quantity: number
  productName: string
  optionName: string | null
}

export type LockedComponentsSnapshot = {
  version: 1
  components: LockedComponent[]
}

export function parseLockedComponents(value: unknown): LockedComponentsSnapshot | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const snapshot = value as Record<string, unknown>
  if (snapshot.version !== 1 || !Array.isArray(snapshot.components) || snapshot.components.length === 0) return null
  if (!snapshot.components.every((component: unknown) => {
    if (!component || typeof component !== 'object' || Array.isArray(component)) return false
    const c = component as Record<string, unknown>
    return typeof c.sku === 'string' && c.sku.trim().length > 0
      && Number.isSafeInteger(c.quantity) && (c.quantity as number) > 0
      && typeof c.productName === 'string' && c.productName.length > 0
      && (c.optionName === null || typeof c.optionName === 'string')
  })) return null
  return snapshot as LockedComponentsSnapshot
}
