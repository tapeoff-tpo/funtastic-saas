import { describe, expect, it } from 'vitest'
import { claimHandoffStatus, inquiryHandoffStatus } from './handoff-readiness'
import type { ClaimWorkflow } from './claim-workflow'

const done: ClaimWorkflow = {
  logistics: 'done',
  staff: 'done',
  assignee: '담당자',
  marketplace: 'pending',
  resultNote: '',
  revision: 'v1',
  updatedBy: 'actor',
  updatedAt: '2026-12-17',
}

describe('bot handoff display', () => {
  it('does not claim dispatch after internal approval, edits, or an existing answer', () => {
    expect(inquiryHandoffStatus(false, false, true)).toContain('연동 미구현')
    expect(inquiryHandoffStatus(false, true, true)).toContain('다시 승인')
    expect(inquiryHandoffStatus(true, false, true)).toContain('전달하지 않음')
  })

  it('requires both internal steps and reports manual result distinctly', () => {
    expect(claimHandoffStatus({ ...done, logistics: 'processing' }, false)).toContain('처리 대기')
    expect(claimHandoffStatus({ ...done, staff: 'processing' }, false)).toContain('처리 대기')
    expect(claimHandoffStatus(done, true)).toContain('저장 필요')
    expect(claimHandoffStatus(done, false)).toContain('연동 미구현')
    expect(claimHandoffStatus({ ...done, marketplace: 'confirmed' }, false)).toContain('수동 결과')
  })
})
