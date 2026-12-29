import type { ClaimWorkflow } from './claim-workflow'
import type { InquiryReplyState } from './inquiry-reply'

// Informational only. These checks do not authorize or dispatch external work.
export function inquiryHandoffStatus(answered: boolean, dirty: boolean, approved: boolean): string {
  if (answered) return '이미 답변된 문의 · 전달하지 않음'
  if (dirty) return '수정 내용을 저장하고 다시 승인해야 함'
  return approved ? '내부 승인됨 · 봇 전달과 게시 결과 확인 연동 미구현' : '내부 승인 대기 · 봇 전달 미구현'
}

export function inquiryPhase1HandoffStatus(
  state: InquiryReplyState,
  dirty: boolean,
  answered: boolean,
): string {
  if (answered || state === 'completed') {
    return '등록완료 · 답변 본문 읽기 전용'
  }
  if (state === 'processing') {
    return '처리중 · 담당봇이 쇼핑몰에 답변을 등록 중입니다'
  }
  if (dirty) {
    return '수정 중 · 승인(몰 등록 요청)을 누르면 수정 내용이 바로 반영됩니다'
  }
  if (state === 'approved') {
    return '등록대기 · 담당봇이 순차적으로 쇼핑몰에 등록합니다'
  }
  if (state === 'held') {
    return '보류 · 검토 후 승인(몰 등록 요청)으로 전환할 수 있습니다'
  }
  if (state === 'failed') {
    return '등록실패 · 실패 사유 확인 후 수정하여 다시 승인(몰 등록 요청)할 수 있습니다'
  }
  return '미답변 · 초안 검토 후 승인(몰 등록 요청) 또는 보류를 선택하세요'
}

export function claimHandoffStatus(workflow: ClaimWorkflow | null, dirty: boolean): string {
  if (dirty) return '변경 저장 필요'
  if (!workflow || !['done', 'not_required'].includes(workflow.logistics) || workflow.staff !== 'done') {
    return '물류·담당자 처리 대기'
  }
  if (workflow.marketplace === 'confirmed') return '수동 결과 확인됨'
  return '내부 처리 완료 · 봇 전달 및 결과 회신 연동 미구현'
}
