import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { EditDialog, emptyForm } from './mapping-manager'

describe('mapping source marketplace', () => {
  it.each([
    ['funtastic-b2b', '펀타스틱B2B'],
    ['unknown-marketplace', 'unknown-marketplace'],
  ])('shows the stored marketplace %s', (id, label) => {
    const state = { ...emptyForm(), id: 'existing', sources: [{ mode: 'option' as const, marketplaceId: id, marketplaceProductId: '110730-0001', marketplaceOptionId: '티컵', productNameSnapshot: '', optionNameSnapshot: '' }] }
    const { unmount } = render(<EditDialog state={state} onChange={vi.fn()} onClose={vi.fn()} onSave={vi.fn()} saving={false} />)
    const option = screen.getByRole('option', { name: label }) as HTMLOptionElement
    expect(option.selected).toBe(true)
    unmount()
  })
})
