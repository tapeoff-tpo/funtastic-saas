'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { MENU_PATHS, MENU_PERMISSION_GROUPS } from '@/lib/auth/menu-permissions'
import { saveMenuPermissions } from '@/lib/admin-accounts/actions'

export function MenuPermissionsDialog({ account, menuPermissionsReady = true, onClose }: {
  account: { id: string; email: string; allowedMenus: string[] | null; canDeletePurchases?: boolean; readOnlyMenus?: string[] }
  menuPermissionsReady?: boolean
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const router = useRouter()
  const [unrestricted, setUnrestricted] = useState(account.allowedMenus === null)
  const [canDeletePurchases, setCanDeletePurchases] = useState(account.canDeletePurchases ?? false)
  const [selected, setSelected] = useState<string[]>(account.allowedMenus ?? [...MENU_PATHS])
  const [readOnlyMenus, setReadOnlyMenus] = useState(() => new Set([
    ...(account.readOnlyMenus ?? []),
    ...MENU_PATHS.filter((path) => account.allowedMenus !== null && !account.allowedMenus.includes(path)),
  ]))
  const [pending, startTransition] = useTransition()
  useEffect(() => { ref.current?.showModal() }, [])

  function setMenusOpen(paths: readonly string[], open: boolean) {
    setSelected((current) => open
      ? [...new Set([...current, ...paths])]
      : current.filter((path) => !paths.includes(path)))
    if (!open) setEditingAllowed(paths, false)
  }

  function setEditingAllowed(paths: readonly string[], allowed: boolean) {
    setReadOnlyMenus((current) => {
      const next = new Set(current)
      for (const path of paths) {
        if (allowed) next.delete(path)
        else next.add(path)
      }
      return next
    })
  }

  const isOpen = (path: string) => unrestricted || selected.includes(path)

  return <dialog ref={ref} onCancel={(event) => { if (pending) event.preventDefault() }} onClose={onClose}
    aria-labelledby="menu-permissions-title" className="fixed inset-0 m-auto max-h-[90dvh] w-[min(48rem,95vw)] rounded-xl border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/40">
    <form onSubmit={(event) => {
      event.preventDefault()
      if (!menuPermissionsReady) return
      startTransition(async () => {
        try {
          const result = await saveMenuPermissions({
            targetId: account.id, allowedMenus: unrestricted ? null : selected,
            canDeletePurchases, readOnlyMenus: [...readOnlyMenus].filter(isOpen),
          })
          if (!result.success) { toast.error(result.error); return }
          toast.success('메뉴 권한을 저장했습니다.')
          router.refresh()
          ref.current?.close()
        } catch { toast.error('권한 저장에 실패했습니다. 다시 시도해주세요.') }
      })
    }}>
      <div className="sticky top-0 z-10 space-y-2 border-b bg-background p-4">
        <h2 id="menu-permissions-title" className="text-lg font-semibold">메뉴 권한</h2>
        <p className="break-all text-sm text-muted-foreground">{account.email}</p>
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" checked={unrestricted} disabled={pending} onChange={(event) => setUnrestricted(event.target.checked)} />
          전체 메뉴 허용 · 앞으로 추가되는 메뉴 포함
        </label>
        <p className="text-xs text-muted-foreground">메뉴를 열면 조회할 수 있습니다. 변경 작업은 수정 허용을 체크하세요.</p>
      </div>
      <fieldset disabled={pending} className="px-4 py-3">
        <table aria-label="메뉴별 권한" className="w-full table-fixed text-sm">
          <thead className="border-b text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="py-2 pl-3 text-left font-medium">메뉴</th>
              <th scope="col" className="w-24 font-medium sm:w-32">메뉴 열기</th>
              <th scope="col" className="w-24 font-medium sm:w-32">수정 허용</th>
            </tr>
          </thead>
          {MENU_PERMISSION_GROUPS.map((group) => {
            const paths = group.items.map(([path]) => path)
            const openPaths = paths.filter(isOpen)
            const allOpen = openPaths.length === paths.length
            const editableCount = openPaths.filter((path) => !readOnlyMenus.has(path)).length
            const allEditable = openPaths.length > 0 && editableCount === openPaths.length
            return <tbody key={group.title}>
              <tr className="border-y bg-muted/40">
                <th scope="rowgroup" className="py-2 pl-3 text-left font-semibold">{group.title}</th>
                <td className="text-center">
                  <PermissionCheckbox label={`${group.title} 모두 열기`} checked={allOpen}
                    mixed={openPaths.length > 0 && !allOpen} disabled={unrestricted}
                    onChange={(checked) => setMenusOpen(paths, checked)} />
                </td>
                <td className="text-center">
                  <PermissionCheckbox label={`${group.title} 열린 메뉴 모두 수정 허용`} checked={allEditable}
                    mixed={editableCount > 0 && !allEditable} disabled={openPaths.length === 0}
                    onChange={(checked) => setEditingAllowed(openPaths, checked)} />
                </td>
              </tr>
              {group.items.map(([path, label]) => {
                const open = isOpen(path)
                return <tr key={path} className="border-b border-border/50 hover:bg-muted/30">
                  <th scope="row" className="py-2 pl-5 text-left font-normal">{label}</th>
                  <td className="text-center">
                    <PermissionCheckbox label={`${label} 메뉴 열기`} checked={open} disabled={unrestricted}
                      onChange={(checked) => setMenusOpen([path], checked)} />
                  </td>
                  <td className="text-center">
                    <PermissionCheckbox label={`${label} 수정 허용`} checked={open && !readOnlyMenus.has(path)}
                      disabled={!open} onChange={(checked) => setEditingAllowed([path], checked)} />
                  </td>
                </tr>
              })}
            </tbody>
          })}
        </table>
      </fieldset>
      <label className="flex items-center gap-2 border-t p-4 text-sm font-medium">
        <input type="checkbox" checked={canDeletePurchases} disabled={pending} onChange={(event) => setCanDeletePurchases(event.target.checked)} />
        발주 삭제 허용 (개별·일괄)
      </label>
      <div className="sticky bottom-0 flex justify-end gap-2 border-t bg-background p-4">
        <Button type="button" variant="outline" disabled={pending} onClick={() => ref.current?.close()}>취소</Button>
        {!menuPermissionsReady && <p className="mr-auto self-center text-xs text-muted-foreground">권한 설정은 미리보기입니다. DB 마이그레이션 후 저장할 수 있습니다.</p>}
        <Button type="submit" disabled={pending || !menuPermissionsReady}>{pending ? '저장 중…' : '권한 저장'}</Button>
      </div>
    </form>
  </dialog>
}

function PermissionCheckbox({ label, checked, mixed = false, disabled, onChange }: {
  label: string
  checked: boolean
  mixed?: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  return <label className="inline-flex size-8 items-center justify-center">
    <input type="checkbox" aria-label={label} checked={checked} disabled={disabled}
      ref={(input) => { if (input) input.indeterminate = mixed }}
      onChange={(event) => onChange(event.target.checked)}
      className="size-4 cursor-pointer accent-primary disabled:cursor-default disabled:opacity-40" />
  </label>
}
