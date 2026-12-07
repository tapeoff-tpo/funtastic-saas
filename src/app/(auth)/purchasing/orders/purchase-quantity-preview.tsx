'use client'

import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import { scalePurchaseAllocation, type PurchaseQuantityCandidate } from '@/lib/purchasing/purchase-quantity-ratio'

const PurchaseQuantityPreviewContext = createContext<{
  percent: number
  setPercent: (percent: number) => void
  estimates: Map<string, number>
} | null>(null)

export function PurchaseQuantityPreviewProvider({ candidates, children }: {
  candidates: PurchaseQuantityCandidate[]
  children: ReactNode
}) {
  const [percent, setPercent] = useState(100)
  const estimates = useMemo(() => new Map(
    scalePurchaseAllocation(candidates, percent).map((item) => [item.sku, item.allocatedQuantity]),
  ), [candidates, percent])

  return (
    <PurchaseQuantityPreviewContext.Provider value={{ percent, setPercent, estimates }}>
      {children}
    </PurchaseQuantityPreviewContext.Provider>
  )
}

export function usePurchaseQuantityPreview() {
  const context = useContext(PurchaseQuantityPreviewContext)
  if (!context) throw new Error('Purchase quantity preview provider is missing.')
  return context
}

export function PurchaseQuantityEstimate({ sku, showLabel = true }: { sku: string; showLabel?: boolean }) {
  const { estimates } = usePurchaseQuantityPreview()
  const quantity = estimates.get(sku) ?? 0

  return (
    <span className="whitespace-nowrap font-medium tabular-nums text-sky-700">
      {showLabel && '예상 '}{quantity.toLocaleString('ko-KR')}개
    </span>
  )
}
