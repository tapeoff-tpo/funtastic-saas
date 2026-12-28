'use client'

import { useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { deleteMarketplaceConnection } from './actions'
import { Button } from '@/components/ui/button'

interface DeleteConnectionButtonProps {
  connectionId: string
  onResult?: (result: { type: 'success' | 'error'; message: string }) => void
}

export function DeleteConnectionButton({
  connectionId,
  onResult,
}: DeleteConnectionButtonProps) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()

  function handleDelete() {
    startTransition(async () => {
      const fd = new FormData()
      fd.set('connection_id', connectionId)
      try {
        const result = await deleteMarketplaceConnection(null, fd)
        if (result?.success) {
          const msg = result.message ?? '연결이 해제되었습니다.'
          toast.success(msg)
          onResult?.({ type: 'success', message: msg })
          router.refresh()
        } else if (result?.error) {
          toast.error(result.error)
          onResult?.({ type: 'error', message: result.error })
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '연결 해제 중 오류가 발생했습니다.'
        toast.error(msg)
        onResult?.({ type: 'error', message: msg })
      }
    })
  }

  return (
    <Button
      type="button"
      variant="destructive"
      size="sm"
      disabled={isPending}
      onClick={handleDelete}
    >
      {isPending ? '삭제 중...' : '연결 해제'}
    </Button>
  )
}
