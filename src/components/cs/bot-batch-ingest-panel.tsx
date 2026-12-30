'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { parseDelimitedRecords } from '@/lib/bot-ingest/delimited'
import { MARKETPLACE_DISPLAY_NAMES } from '@/lib/marketplace/collect-options'

type EntityOption = 'auto' | 'order' | 'claim' | 'inquiry'

interface IngestItemResult {
  index: number
  entityType: string
  marketplaceId: string | null
  externalId: string | null
  marketplaceOrderId: string | null
  status: 'inserted' | 'would_insert' | 'updated' | 'would_update' | 'skipped_duplicate' | 'conflict' | 'error'
  recordId: string | null
  linkedOrderId: string | null
  reasonCode: string
  message: string
}

interface IngestReport {
  ok: boolean
  dryRun: boolean
  summary: {
    received: number
    inserted: number
    wouldInsert: number
    updated?: number
    wouldUpdate?: number
    skippedDuplicate: number
    conflict: number
    error: number
  }
  results: IngestItemResult[]
}

const MARKETPLACE_CHOICES = Object.entries(MARKETPLACE_DISPLAY_NAMES)
  .map(([value, label]) => ({ value, label }))
  .sort((a, b) => a.label.localeCompare(b.label, 'ko-KR'))

export function BotBatchIngestPanel({
  defaultEntityType = 'auto',
  defaultOpen = false,
  title = 'JSON / CSV 일괄 안전 등록',
  compact = false,
}: {
  defaultEntityType?: EntityOption
  defaultOpen?: boolean
  title?: string
  compact?: boolean
}) {
  const router = useRouter()
  const [open, setOpen] = useState(defaultOpen)
  const [entityType, setEntityType] = useState<EntityOption>(defaultEntityType)
  const [marketplaceId, setMarketplaceId] = useState('')
  const [rawText, setRawText] = useState('')
  const [fileName, setFileName] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [report, setReport] = useState<IngestReport | null>(null)

  async function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return
    setFileName(file.name)
    setError(null)
    setReport(null)

    const text = await file.text()
    if (file.name.toLowerCase().endsWith('.csv') || file.name.toLowerCase().endsWith('.tsv')) {
      const records = parseDelimitedRecords(text)
      if (records.length === 0) {
        setError('CSV/TSV 파일에서 유효한 행을 찾지 못했습니다.')
        return
      }
      setRawText(JSON.stringify(records, null, 2))
    } else {
      setRawText(text)
    }
  }

  function buildRequestPayload(dryRun: boolean): Record<string, unknown> {
    const trimmed = rawText.trim()
    if (!trimmed) {
      throw new Error('JSON 또는 CSV 데이터를 입력하거나 파일을 선택해주세요.')
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      const csvRows = parseDelimitedRecords(trimmed)
      if (csvRows.length === 0) {
        throw new Error('유효한 JSON 또는 CSV 형식이 아닙니다.')
      }
      parsed = csvRows
    }

    const commonOverrides: Record<string, unknown> = {
      dryRun,
      ...(marketplaceId.trim() ? { marketplaceId: marketplaceId.trim() } : {}),
      ...(entityType !== 'auto' ? { entityType } : {}),
    }

    if (Array.isArray(parsed)) {
      return { ...commonOverrides, items: parsed }
    }

    if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>
      if ('items' in obj || 'orders' in obj || 'claims' in obj || 'inquiries' in obj || 'item' in obj) {
        return {
          ...obj,
          ...commonOverrides,
        }
      }
      // Support raw collection wrappers (e.g., domeggook { rows: [...] }, domesin { items: [...] }, toss { groups: [...] })
      if (Array.isArray(obj.rows)) {
        return { ...commonOverrides, items: obj.rows }
      }
      if (Array.isArray(obj.groups)) {
        return { ...commonOverrides, items: obj.groups }
      }
      if (Array.isArray(obj.contact_rooms)) {
        return { ...commonOverrides, items: obj.contact_rooms }
      }
      if (Array.isArray(obj.list)) {
        return { ...commonOverrides, items: obj.list }
      }
      return { ...commonOverrides, item: obj }
    }

    throw new Error('지원하지 않는 JSON 구조입니다.')
  }

  async function submitIngest(dryRun: boolean) {
    setError(null)
    setPending(true)
    try {
      const payload = buildRequestPayload(dryRun)
      const res = await fetch('/api/bot/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setError(data?.error ?? '일괄 등록 요청에 실패했습니다.')
        return
      }
      setReport(data as IngestReport)
      if (!dryRun && ((data as IngestReport).summary?.inserted > 0 || ((data as IngestReport).summary?.updated ?? 0) > 0)) {
        router.refresh()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '요청 처리 중 오류가 발생했습니다.')
    } finally {
      setPending(false)
    }
  }

  return (
    <div
      className={
        compact
          ? `${open ? 'w-full p-3' : 'px-2.5 py-1'} rounded border bg-white text-xs`
          : 'rounded-lg border bg-white p-3 text-sm'
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          className="font-medium text-blue-700 hover:underline"
        >
          {open ? `${title} 닫기` : title}
        </button>
        {(!compact || open) && (
          <span className="text-xs text-gray-500">
            기존 주문/재고 비파괴 · 원본 ID 중복 자동 스킵 · Dry-Run 사전 검증 지원
          </span>
        )}
      </div>

      {open && (
        <div className="mt-3 space-y-3 border-t pt-3">
          <div className="grid gap-3 md:grid-cols-3">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-gray-600">등록 유형</span>
              <select
                value={entityType}
                onChange={(e) => setEntityType(e.target.value as EntityOption)}
                className="h-9 w-full rounded border bg-white px-2 text-sm"
              >
                <option value="auto">자동 판별 (주문/클레임/문의)</option>
                <option value="order">주문 (orders)</option>
                <option value="claim">클레임 (claims)</option>
                <option value="inquiry">문의·Q&amp;A (inquiries)</option>
              </select>
            </label>

            <label className="block">
              <span className="mb-1 block text-xs font-medium text-gray-600">기본 쇼핑몰 (항목에 없을 때 적용)</span>
              <select
                value={marketplaceId}
                onChange={(e) => setMarketplaceId(e.target.value)}
                className="h-9 w-full rounded border bg-white px-2 text-sm"
              >
                <option value="">항목 내 marketplaceId 사용</option>
                {MARKETPLACE_CHOICES.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label} ({choice.value})
                  </option>
                ))}
              </select>
            </label>

            <label className="block">
              <span className="mb-1 block text-xs font-medium text-gray-600">JSON / CSV 파일 불러오기</span>
              <input
                type="file"
                accept=".json,.csv,.tsv,application/json,text/csv"
                onChange={handleFileChange}
                className="block h-9 w-full rounded border bg-white px-2 py-1 text-xs"
              />
              {fileName && <span className="mt-1 block text-[11px] text-gray-500">선택됨: {fileName}</span>}
            </label>
          </div>

          <label className="block">
            <span className="mb-1 block text-xs font-medium text-gray-600">
              JSON 또는 CSV 본문
            </span>
            <textarea
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              rows={5}
              placeholder='[{"marketplaceId":"ably","entityType":"inquiry","inquiryId":"123","orderNumber":null,"question":"배송 문의","requestedAt":"2026-12-22T10:00:00+09:00"}]'
              className="w-full rounded border bg-gray-50 p-2 font-mono text-xs focus:bg-white focus:outline-none"
            />
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={() => void submitIngest(true)}
              className="rounded border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50"
            >
              {pending ? '검증 중...' : '사전 검증 (Dry-Run)'}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => void submitIngest(false)}
              className="rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {pending ? '등록 중...' : '안전 일괄 등록'}
            </button>
          </div>

          {error && (
            <p role="alert" className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </p>
          )}

          {report && (
            <div className="space-y-2 rounded border bg-gray-50 p-3">
              <div className="flex flex-wrap items-center gap-3 text-xs font-medium">
                <span className="rounded bg-gray-200 px-2 py-0.5 text-gray-800">
                  {report.dryRun ? '사전 검증 결과 (DB 미반영)' : '등록 결과'}
                </span>
                <span>수신 {report.summary.received}건</span>
                {report.dryRun ? (
                  <>
                    <span className="text-blue-700">등록 예정 {report.summary.wouldInsert}건</span>
                    {(report.summary.wouldUpdate ?? 0) > 0 && (
                      <span className="text-indigo-700">완료 갱신 예정 {report.summary.wouldUpdate}건</span>
                    )}
                  </>
                ) : (
                  <>
                    <span className="text-emerald-700">신규 등록 {report.summary.inserted}건</span>
                    {(report.summary.updated ?? 0) > 0 && (
                      <span className="text-indigo-700">답변완료 갱신 {report.summary.updated}건</span>
                    )}
                  </>
                )}
                <span className="text-gray-600">중복 스킵 {report.summary.skippedDuplicate}건</span>
                <span className="text-amber-700">충돌 {report.summary.conflict}건</span>
                <span className="text-red-700">오류 {report.summary.error}건</span>
              </div>

              {report.results.length > 0 && (
                <div className="max-h-48 overflow-auto rounded border bg-white">
                  <table className="min-w-full text-left text-xs">
                    <thead className="border-b bg-gray-50 text-gray-500">
                      <tr>
                        <th className="px-2 py-1.5">#</th>
                        <th className="px-2 py-1.5">유형</th>
                        <th className="px-2 py-1.5">마켓</th>
                        <th className="px-2 py-1.5">원본 ID</th>
                        <th className="px-2 py-1.5">주문번호</th>
                        <th className="px-2 py-1.5">결과</th>
                        <th className="px-2 py-1.5">사유</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {report.results.slice(0, 100).map((item, idx) => (
                        <tr key={`${item.index}-${idx}`}>
                          <td className="px-2 py-1 text-gray-500">{item.index + 1}</td>
                          <td className="px-2 py-1">{item.entityType}</td>
                          <td className="px-2 py-1">{item.marketplaceId ?? '-'}</td>
                          <td className="px-2 py-1 font-mono">{item.externalId ?? '-'}</td>
                          <td className="px-2 py-1 font-mono">{item.marketplaceOrderId ?? '-'}</td>
                          <td className="px-2 py-1 font-medium">{item.status}</td>
                          <td className="px-2 py-1 text-gray-600">{item.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
