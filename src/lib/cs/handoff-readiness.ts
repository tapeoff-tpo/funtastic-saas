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
    return '완료된 문의 · 답변 본문 읽기 전용 (외부 발송 안 함)'
  }
  if (state === 'processing') {
    return '처리중 잠금 · 답변 본문 읽기 전용 (Phase 1 외부 몰 자동 발송 비활성)'
  }
  if (dirty) {
    return '저장되지 않은 변경사항 있음 · 저장 후 승인 가능 (외부 몰 자동 발송 비활성)'
  }
  if (state === 'approved') {
    return '내부 승인 스냅샷 고정됨 · Phase 1에서는 외부 몰 자동/봇 발송이 비활성입니다'
  }
  if (state === 'held') {
    return '보류 상태 · 초안 수정 저장 또는 초안 복귀 후 재승인 가능 (외부 발송 비활성)'
  }
  if (state === 'failed') {
    return '등록 실패 상태 · 본문 확인/수정 저장 후 재승인 가능 (외부 발송 비활성)'
  }
  return '내부 초안 단계 · 승인 전이며 Phase 1 외부 몰 자동/봇 발송은 비활성입니다'
}

export function claimHandoffStatus(workflow: ClaimWorkflow | null, dirty: boolean): string {
  if (dirty) return '변경 저장 필요'
  if (!workflow || !['done', 'not_required'].includes(workflow.logistics) || workflow.staff !== 'done') {
    return '물류·담당자 처리 대기'
  }
  if (workflow.marketplace === 'confirmed') return '수동 결과 확인됨'
  return '내부 처리 완료 · 봇 전달 및 결과 회신 연동 미구현'
}
