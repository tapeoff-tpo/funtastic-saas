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
  const [readOnlyMenus, setReadOnlyMenus] = useState(() => new Set(account.readOnlyMenus ?? []))
  const [pending, startTransition] = useTransition()
  useEffect(() => { ref.current?.showModal() }, [])

  function setMode(paths: readonly string[], mode: string) {
    if (!unrestricted) {
      setSelected((current) => mode === 'off'
        ? current.filter((path) => !paths.includes(path))
        : [...new Set([...current, ...paths])])
    }
    setReadOnlyMenus((current) => {
      const next = new Set(current)
      for (const path of paths) {
        if (mode === 'read') next.add(path)
        else next.delete(path)
      }
      return next
    })
  }

  return <dialog ref={ref} onCancel={(event) => { if (pending) event.preventDefault() }} onClose={onClose}
    aria-labelledby="menu-permissions-title" className="fixed inset-0 m-auto max-h-[90dvh] w-[min(48rem,95vw)] rounded-xl border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/40">
    <form onSubmit={(event) => {
      event.preventDefault()
      if (!menuPermissionsReady) return
      startTransition(async () => {
        try {
          const result = await saveMenuPermissions({
            targetId: account.id, allowedMenus: unrestricted ? null : selected,
            canDeletePurchases, readOnlyMenus: [...readOnlyMenus],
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
        <p className="text-xs text-muted-foreground">분류 전체 또는 메뉴별로 접근 수준을 설정할 수 있습니다. 계정관리와 권한 변경은 최고관리자 전용입니다.</p>
      </div>
      <fieldset disabled={pending} className="space-y-4 p-4">
        {MENU_PERMISSION_GROUPS.map((group) => {
          const paths = group.items.map(([path]) => path)
          return <section key={group.title} className="rounded-lg border">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-3 py-2">
              <h3 className="text-sm font-semibold">{group.title}</h3>
              <select aria-label={`${group.title} 일괄 권한`} value="" onChange={(event) => setMode(paths, event.target.value)}
                className="rounded-md border bg-background px-2 py-1 text-xs">
                <option value="" disabled>분류 일괄 설정</option>
                {!unrestricted && <option value="off">모두 접근 차단</option>}
                <option value="read">모두 읽기 전용</option>
                <option value="edit">모두 읽기·수정</option>
              </select>
            </div>
            <div className="divide-y px-3">
              {group.items.map(([path, label]) => {
                const mode = !unrestricted && !selected.includes(path) ? 'off' : readOnlyMenus.has(path) ? 'read' : 'edit'
                return <label key={path} className="flex items-center justify-between gap-3 py-2 text-sm">
                  {label}
                  <select aria-label={`${label} 권한`} value={mode} onChange={(event) => setMode([path], event.target.value)}
                    className="w-32 rounded-md border bg-background px-2 py-1 text-xs">
                    {!unrestricted && <option value="off">접근 차단</option>}
                    <option value="read">읽기 전용</option>
                    <option value="edit">읽기·수정</option>
                  </select>
                </label>
              })}
            </div>
          </section>
        })}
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
