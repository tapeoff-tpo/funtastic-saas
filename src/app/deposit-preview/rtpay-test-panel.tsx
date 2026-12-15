'use client'

import { useEffect, useState, useRef } from 'react'
import { DepositTable, type Deposit } from '@/components/deposit-table'

export function RtpayTestPanel() {
  const [deposits, setDeposits] = useState<Deposit[]>([])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const lastId = useRef<string | null>(null)

  useEffect(() => {
    const abort = new AbortController()
    fetch('/deposit-preview/rtpay', { signal: abort.signal })
      .then((response) => {
        if (!response.ok) throw new Error('조회 실패')
        return response.json()
      })
      .then(setDeposits)
      .catch(() => {
        if (!abort.signal.aborted) setMessage('테스트 입금 내역을 불러오지 못했습니다.')
      })
    return () => abort.abort()
  }, [])

  async function send(scenario: 'new' | 'retry' | 'rejected') {
    const transactionId = scenario === 'retry' ? lastId.current : crypto.randomUUID()
    if (!transactionId) return
    setBusy(true)
    try {
      const response = await fetch('/deposit-preview/rtpay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ regPkey: 'local-rtpay-test', transactionId, scenario }),
      })
      const { outcome } = await response.json()
      if (outcome === 'RECEIVED') {
        lastId.current = transactionId
        const list = await fetch('/deposit-preview/rtpay')
        if (!list.ok) throw new Error('조회 실패')
        setDeposits(await list.json())
        setMessage('입금 알림을 확인해 목록에 추가했습니다.')
      } else if (outcome === 'DUPLICATE') {
        setMessage('이미 받은 알림입니다. 입금 건수는 그대로입니다.')
      } else if (outcome === 'REJECTED') {
        setMessage('거래 확인에 실패해 목록에 추가하지 않았습니다.')
      } else {
        throw new Error('수신 실패')
      }
    } catch {
      setMessage('테스트 요청을 처리하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-lg border bg-card p-4">
        <h2 className="font-semibold">RTPay 알림 테스트</h2>
        <p className="text-sm text-muted-foreground">거래 확인 응답을 모의로 재현합니다. 테스트 내역은 로컬 서버 메모리에 저장됩니다.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} onClick={() => send('new')} className="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50">테스트 입금 알림 보내기</button>
          <button type="button" disabled={busy || !lastId.current} onClick={() => send('retry')} className="rounded-md border px-3 py-2 text-sm disabled:opacity-50">같은 알림 다시 보내기</button>
          <button type="button" disabled={busy} onClick={() => send('rejected')} className="rounded-md border px-3 py-2 text-sm disabled:opacity-50">거래 확인 실패 테스트</button>
        </div>
        {message && <p role="status" className="text-sm">{message}</p>}
      </div>
      <DepositTable deposits={deposits} preview />
    </div>
  )
}
