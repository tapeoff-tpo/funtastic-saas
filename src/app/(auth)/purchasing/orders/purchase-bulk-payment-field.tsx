'use client'

import { useId, useState, useTransition, type FormEvent } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { Square, SquareCheck } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export function PurchaseBulkPaymentField({ id, productName, bulkPaymentPending, bulkPaymentDueDate }: {
  id: string
  productName: string
  bulkPaymentPending: boolean
  bulkPaymentDueDate: string | null
}) {
  const router = useRouter()
  const dateInputId = useId()
  const [open, setOpen] = useState(false)
  const [saved, setSaved] = useState({ pending: bulkPaymentPending, dueDate: bulkPaymentDueDate })
  const [draft, setDraft] = useState(bulkPaymentDueDate ?? '')
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()
  const Icon = saved.pending ? SquareCheck : Square

  function save(nextPending: boolean) {
    if (isPending) return
    const nextDueDate = nextPending ? draft || null : null
    setError(null)
    startTransition(async () => {
      try {
        const response = await fetch(`/api/purchasing/purchase-requests/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bulkPaymentPending: nextPending, bulkPaymentDueDate: nextDueDate }),
        })
        if (!response.ok) {
          const body = await response.json().catch(() => ({}))
          throw new Error(body.error ?? '대량결제대기를 저장하지 못했습니다.')
        }
        setSaved({ pending: nextPending, dueDate: nextDueDate })
        setOpen(false)
        router.refresh()
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : '대량결제대기를 저장하지 못했습니다.')
      }
    })
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    save(true)
  }

  return (
    <Dialog.Root open={open} onOpenChange={(nextOpen) => {
      if (isPending) return
      if (nextOpen) {
        setDraft(saved.dueDate ?? '')
        setError(null)
      }
      setOpen(nextOpen)
    }}>
      <Dialog.Trigger
        className="inline-flex items-center gap-1 whitespace-nowrap rounded-sm px-1.5 py-1 text-xs font-medium text-amber-700 hover:bg-amber-50"
        disabled={isPending}
        aria-label={`대량결제대기 ${saved.pending ? '설정됨' : '미설정'} · ${productName}`}
        title={saved.dueDate ? `예정일 ${saved.dueDate}` : undefined}
      >
        <Icon className="size-3.5" aria-hidden="true" />
        대량결제대기
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[min(400px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border bg-background p-5 shadow-xl">
          <Dialog.Title className="text-base font-semibold">대량결제대기 설정</Dialog.Title>
          <Dialog.Description data-no-translate className="mt-1 break-words text-sm text-muted-foreground">{productName}</Dialog.Description>
          <form onSubmit={submit} className="mt-4 space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor={dateInputId}>대량결제 예정일 (선택)</Label>
              <Input id={dateInputId} type="date" value={draft} disabled={isPending} onChange={(event) => setDraft(event.target.value)} />
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              {saved.pending && <Button type="button" variant="outline" size="sm" disabled={isPending} onClick={() => save(false)}>대기 해제</Button>}
              <Dialog.Close render={<Button type="button" variant="outline" size="sm" disabled={isPending} />}>취소</Dialog.Close>
              <Button type="submit" size="sm" disabled={isPending}>{isPending ? '저장 중…' : '저장'}</Button>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
