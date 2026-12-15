import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { TaxWorkflow } from './tax-workflow'

it('lists newest deposits on refresh and applies saved rules only after automatic matching is clicked', async () => {
  const workspaceId = 'refresh-test'
  const customers = [{ id: 'customer-1', name: '가온유통', businessNo: '' }]
  const refreshDepositsAction = vi.fn().mockResolvedValue({
    status: 'ready',
    deposits: [
      { id: 'old', day: '2026-12-15 09:12:00', payer: '가온김대표', amount: 10000 },
      { id: 'new', day: '2026-12-15 11:42:00', payer: '가온김대표', amount: 20000 },
    ],
  })
  const storageKey = 'funtastic-tax-workflow-preview-v1:b2b:' + workspaceId
  localStorage.setItem(storageKey, JSON.stringify({
    deposits: [], rules: { 'IBK:가온김대표': 'customer-1' }, matches: {},
  }))
  try {
    render(<TaxWorkflow customers={customers} workspaceId={workspaceId} refreshDepositsAction={refreshDepositsAction} />)
    expect(refreshDepositsAction).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '입금 내역 새로고침' }))
    await screen.findByText('입금 내역 2건을 불러왔습니다.')
    expect(refreshDepositsAction).toHaveBeenCalledTimes(1)
    const rows = within(screen.getByRole('table')).getAllByRole('row')
    expect(rows[1]).toHaveTextContent('2026-12-15 11:42:00')
    expect(rows[2]).toHaveTextContent('2026-12-15 09:12:00')
    expect(screen.queryAllByText('가온유통 · 자동')).toHaveLength(0)
    expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}').matches).toEqual({})
    fireEvent.click(screen.getByRole('button', { name: '자동 매칭' }))
    expect(await screen.findByText('자동 매칭 2건을 반영했습니다.')).toBeVisible()
    expect(refreshDepositsAction).toHaveBeenCalledTimes(1)
    expect(screen.getAllByText('가온유통 · 자동')).toHaveLength(2)
  } finally {
    localStorage.removeItem(storageKey)
  }
})
