import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getCurrentUser } from '@/lib/auth/current-user'
import { OfficeRecallClient } from './office-recall-client'

export const metadata: Metadata = {
  title: '회수송장 스캔·폐기',
}

export default async function OfficeRecallPage() {
  const user = await getCurrentUser()
  if (!user) redirect('/login')

  return <OfficeRecallClient />
}
