'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'

type Summary = { existing: number; added: number; skipped: number; duplicates: number; total: number }

export function Purchase1688ArchiveUpload({ endpoint = '/api/purchasing/raw-data/purchase-history', onApplied }: {
  endpoint?: string
  onApplied?: () => void
}) {
  const [file, setFile] = useState<File>()
  const [summary, setSummary] = useState<Summary>()
  const [mode, setMode] = useState<'preview' | 'apply'>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(nextMode: 'preview' | 'apply') {
    if (!file || busy) return
    setBusy(true)
    setError('')
    try {
      const form = new FormData()
      form.set('file', file)
      form.set('mode', nextMode)
      const res = await fetch(endpoint, { method: 'POST', body: form })
      const result = await res.json()
      if (!res.ok) throw new Error(result.error ?? '구매 이력 파일을 처리하지 못했습니다.')
      setSummary(result)
      setMode(nextMode)
      if (nextMode === 'apply') onApplied?.()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '구매 이력 파일을 처리하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">과거 1688 구매 이력 등록</h2>
        <p className="text-sm text-muted-foreground">Ecount 구매현황 엑셀을 구매 이력 저장소에 등록합니다. 발주·재고 반영은 기존 로우데이터 업로드에서 합니다.</p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm">
          구매현황 엑셀 (.xlsx)
          <input type="file" accept=".xlsx" disabled={busy} className="max-w-full rounded-md border p-1.5 text-sm"
            onChange={(event) => {
              setFile(event.target.files?.[0])
              setSummary(undefined)
              setMode(undefined)
              setError('')
            }} />
        </label>
        <Button type="button" variant="outline" disabled={!file || busy} onClick={() => void submit('preview')}>미리보기</Button>
        <Button type="button" disabled={mode !== 'preview' || !summary?.total || busy}
          onClick={() => void submit('apply')}>구매 이력 저장</Button>
      </div>
      {busy && <p role="status" className="text-sm">구매현황 파일을 확인하는 중입니다.</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {summary && <div role="status" className="space-y-1 rounded-md bg-muted/50 p-3 text-sm">
        <p className="font-medium">{mode === 'apply' ? '구매 이력을 저장했습니다.' : '구매 이력 미리보기'}</p>
        <p>신규 {summary.added.toLocaleString('ko-KR')}건 · 기존 {summary.existing.toLocaleString('ko-KR')}건 · 파일 내 중복 {summary.duplicates.toLocaleString('ko-KR')}건 · 확인 필요 {summary.skipped.toLocaleString('ko-KR')}행</p>
      </div>}
    </section>
  )
}
