import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MenuPermissionsDialog } from './menu-permissions-dialog'

const mocks = vi.hoisted(() => ({ save: vi.fn(), refresh: vi.fn() }))
vi.mock('@/lib/admin-accounts/actions', () => ({ saveMenuPermissions: mocks.save }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
const account = { id: 'staff-id', email: 'staff@example.test', allowedMenus: null }

describe('menu permission editor', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.save.mockResolvedValue({ success: true })
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event('close')) }
  })

  it('lets an unrestricted account read a menu without editing it', async () => {
    render(<MenuPermissionsDialog account={account} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('checkbox', { name: '중국출고 수정 허용' }))
    fireEvent.click(screen.getByRole('button', { name: '권한 저장' }))
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith({
      targetId: account.id, allowedMenus: null, readOnlyMenus: ['/purchasing/china-shipments'], canDeletePurchases: false,
    }))
    expect(mocks.refresh).toHaveBeenCalled()
  })

  it('sets a whole section and allows an individual exception', async () => {
    render(<MenuPermissionsDialog account={{ ...account, allowedMenus: [] }} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('checkbox', { name: '상품·품목 모두 열기' }))
    expect(screen.getByRole('checkbox', { name: '상품관리 수정 허용' })).toBeChecked()
    fireEvent.click(screen.getByRole('checkbox', { name: '품목·원가 수정 허용' }))
    fireEvent.click(screen.getByRole('button', { name: '권한 저장' }))
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({
      allowedMenus: expect.arrayContaining(['/new-products', '/costs']),
      readOnlyMenus: expect.arrayContaining(['/costs']),
    })))
    expect(mocks.save.mock.calls[0][0].readOnlyMenus).not.toContain('/new-products')
  })

  it('limits section editing to open menus and retains a read-only choice when reopened', () => {
    render(<MenuPermissionsDialog account={{ ...account, allowedMenus: ['/new-products', '/costs'], readOnlyMenus: ['/new-products'] }} onClose={vi.fn()} />)
    const open = screen.getByRole('checkbox', { name: '상품관리 메뉴 열기' })
    const edit = screen.getByRole('checkbox', { name: '상품관리 수정 허용' })
    fireEvent.click(open)
    expect(edit).toBeDisabled()
    expect(edit).not.toBeChecked()
    const group = screen.getByRole('checkbox', { name: '상품·품목 열린 메뉴 모두 수정 허용' })
    fireEvent.click(group)
    fireEvent.click(group)
    expect(screen.getByRole('checkbox', { name: '품목·원가 수정 허용' })).toBeChecked()
    fireEvent.click(open)
    expect(edit).toBeEnabled()
    expect(edit).not.toBeChecked()
  })

  it('keeps the editor in preview before the migration', () => {
    render(<MenuPermissionsDialog account={account} menuPermissionsReady={false} onClose={vi.fn()} />)
    expect(screen.getByRole('button', { name: '권한 저장' })).toBeDisabled()
  })
})
