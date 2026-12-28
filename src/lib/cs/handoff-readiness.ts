import type { ClaimWorkflow } from './claim-workflow'

// Informational only. These checks do not authorize or dispatch external work.
export function inquiryHandoffStatus(answered: boolean, dirty: boolean, approved: boolean): string {
  if (answered) return '이미 답변된 문의 · 전달하지 않음'
  if (dirty) return '수정 내용을 저장하고 다시 승인해야 함'
  return approved ? '내부 승인됨 · 봇 전달과 게시 결과 확인 연동 미구현' : '내부 승인 대기 · 봇 전달 미구현'
}

export function claimHandoffStatus(workflow: ClaimWorkflow | null, dirty: boolean): string {
  if (dirty) return '변경 저장 필요'
  if (!workflow || !['done', 'not_required'].includes(workflow.logistics) || workflow.staff !== 'done') {
    return '물류·담당자 처리 대기'
  }
  if (workflow.marketplace === 'confirmed') return '수동 결과 확인됨'
  return '내부 처리 완료 · 봇 전달 및 결과 회신 연동 미구현'
}
