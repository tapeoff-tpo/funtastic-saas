'use client'

import { useEffect, useId, useRef, useState } from 'react'
import type { InspectionLabelFile } from '@/lib/purchasing/purchase-inspection-label-types'

export function PurchaseQualityPdfButton({ id, productName }: { id: string; productName: string }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" aria-haspopup="dialog" data-no-translate
      aria-label={`${productName} 품질표시 PDF 보기`} title="품질표시 등록 PDF 보기"
      className="inline-flex h-7 items-center rounded-md border px-2 text-xs font-medium text-blue-700 hover:bg-blue-50"
      onClick={() => setOpen(true)}>PDF</button>
    {open && <PurchaseQualityPdfDialog id={id} productName={productName} onClose={() => setOpen(false)} />}
  </>
}

function PurchaseQualityPdfDialog({ id, productName, onClose }: { id: string; productName: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [files, setFiles] = useState<InspectionLabelFile[] | null>(null)
  const [selectedId, setSelectedId] = useState('')
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const endpoint = `/api/purchasing/purchase-requests/${encodeURIComponent(id)}/inspection/labels`

  useEffect(() => { dialog.current?.showModal() }, [])
  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        const response = await fetch(endpoint, { signal: controller.signal })
        if (!response.ok) throw new Error('Label lookup failed')
        const result: { files: InspectionLabelFile[] } = await response.json()
        if (!controller.signal.aborted) {
          setFiles(result.files.filter((file) => file.source === 'attachment'
            && file.kind === 'quality' && file.contentType === 'application/pdf'))
        }
      } catch {
        if (!controller.signal.aborted) setError(true)
      }
    })()
    return () => controller.abort()
  }, [endpoint, attempt])

  const selected = files?.find((file) => file.id === selectedId) ?? files?.[0]
  const pdfUrl = selected ? `${endpoint}?${new URLSearchParams({ file: selected.id, source: selected.source })}` : undefined
  return <dialog ref={dialog} aria-labelledby={titleId} onClose={onClose}
    className="fixed inset-0 m-auto max-h-[92dvh] w-[min(56rem,96vw)] overflow-y-auto rounded-xl border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/40">
    <header className="flex items-start justify-between gap-3 border-b p-4">
      <div className="min-w-0">
        <h2 id={titleId} className="text-lg font-semibold">품질표시 등록 PDF</h2>
        <p data-no-translate className="mt-1 truncate text-sm text-muted-foreground">{productName}</p>
      </div>
      <button type="button" className="rounded-md border px-3 py-1.5 text-sm" onClick={() => dialog.current?.close()}>닫기</button>
    </header>
    <div className="space-y-3 p-4">
      {error ? <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
        <span>품질표시 PDF를 불러오지 못했습니다.</span>
        <button type="button" className="rounded-md border px-3 py-1" onClick={() => { setError(false); setAttempt((value) => value + 1) }}>다시 불러오기</button>
      </div> : files === null ? <p role="status" className="text-sm">불러오는 중…</p>
        : files.length === 0 ? <p className="text-sm text-muted-foreground">상품관리에 등록된 품질표시 PDF가 없습니다.</p> : null}
      {selected && pdfUrl && <>
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          {files && files.length > 1 ? (
            <select aria-label="품질표시 PDF 선택" className="max-w-full rounded-md border bg-background px-2 py-1.5"
              value={selected.id} onChange={(event) => setSelectedId(event.target.value)}>
              {files.map((file) => <option key={file.id} value={file.id}>{file.fileName}</option>)}
            </select>
          ) : <span data-no-translate className="truncate">{selected.fileName}</span>}
          <a href={pdfUrl} target="_blank" rel="noreferrer" className="text-blue-700 underline">새 탭에서 열기</a>
        </div>
        <iframe title={selected.fileName} src={pdfUrl} className="h-[65dvh] w-full rounded-md border" />
      </>}
    </div>
  </dialog>
}
