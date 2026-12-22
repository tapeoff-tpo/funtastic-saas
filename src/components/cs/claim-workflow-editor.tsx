'use client'

import { useEffect, useState } from 'react'
import type { ClaimWorkflow, ClaimWorkflowValues } from '@/lib/cs/claim-workflow'
import { claimHandoffStatus } from '@/lib/cs/handoff-readiness'

const initial: ClaimWorkflowValues = {
  logistics: 'pending',
  staff: 'pending',
  assignee: '',
  marketplace: 'pending',
  resultNote: '',
}

function normalizeValues(workflow: ClaimWorkflow | null): ClaimWorkflowValues {
  return {
    logistics: workflow?.logistics ?? initial.logistics,
    staff: workflow?.staff ?? initial.staff,
    assignee: workflow?.assignee ?? initial.assignee,
    marketplace: workflow?.marketplace ?? initial.marketplace,
    resultNote: workflow?.resultNote ?? initial.resultNote,
  }
}

export function ClaimWorkflowEditor({ id, workflow }: { id: string; workflow: ClaimWorkflow | null }) {
  const [saved, setSaved] = useState(workflow)
  const [values, setValues] = useState<ClaimWorkflowValues>(() => normalizeValues(workflow))
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const baseline = normalizeValues(saved)
  const dirty =
    values.logistics !== baseline.logistics
    || values.staff !== baseline.staff
    || values.assignee !== baseline.assignee
    || values.marketplace !== baseline.marketplace
    || values.resultNote !== baseline.resultNote

  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  async function save() {
    setBusy(true)
    setMessage('')
    try {
      const response = await fetch(`/api/cs/claims/${id}/workflow`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...values, revision: saved?.revision ?? '' }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? '저장하지 못했습니다.')
      setSaved(result.workflow)
      setValues(normalizeValues(result.workflow))
      setMessage('사스 내부 기록 저장됨')
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '저장하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="min-w-52 space-y-1 text-xs">
      <label className="block">
        물류{' '}
        <select
          aria-label="물류 처리"
          value={values.logistics}
          onChange={(e) => setValues({ ...values, logistics: e.target.value as ClaimWorkflowValues['logistics'] })}
          className="rounded border p-1"
        >
          <option value="pending">대기</option>
          <option value="processing">처리 중</option>
          <option value="done">완료</option>
          <option value="not_required">해당 없음</option>
        </select>
      </label>
      <label className="block">
        담당자{' '}
        <select
          aria-label="담당자 처리"
          value={values.staff}
          onChange={(e) => setValues({ ...values, staff: e.target.value as ClaimWorkflowValues['staff'] })}
          className="rounded border p-1"
        >
          <option value="pending">대기</option>
          <option value="processing">처리 중</option>
          <option value="done">완료</option>
        </select>
      </label>
      <label className="block">
        담당자명{' '}
        <input
          aria-label="담당자명"
          value={values.assignee ?? ''}
          onChange={(e) => setValues({ ...values, assignee: e.target.value })}
          className="w-full rounded border p-1"
        />
      </label>
      <label className="block">
        몰{' '}
        <select
          aria-label="몰 처리 결과"
          value={values.marketplace}
          onChange={(e) => setValues({ ...values, marketplace: e.target.value as ClaimWorkflowValues['marketplace'] })}
          className="rounded border p-1"
        >
          <option value="pending">처리 대기</option>
          <option value="result_unconfirmed">결과 미확인</option>
          <option value="confirmed">수동 결과 확인</option>
        </select>
      </label>
      <textarea
        aria-label="몰 결과 확인 근거"
        placeholder="수동 확인 근거 (결과 확인 시 필수)"
        value={values.resultNote}
        onChange={(e) => setValues({ ...values, resultNote: e.target.value })}
        className="w-full rounded border p-1"
      />
      <button
        type="button"
        disabled={busy}
        onClick={save}
        className="rounded border px-2 py-1 disabled:opacity-50"
      >
        단계 저장
      </button>
      <p>담당봇 전달: {claimHandoffStatus(saved, dirty)}. 외부 작업에는 별도 실행 승인이 필요합니다.</p>
      {saved && <p>기록 {saved.updatedAt}</p>}
      {message && <p role="status">{message}</p>}
    </div>
  )
}
