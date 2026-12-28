export type ClaimWorkflowValues = {
  logistics: 'pending' | 'processing' | 'done' | 'not_required'
  staff: 'pending' | 'processing' | 'done'
  assignee: string
  marketplace: 'pending' | 'result_unconfirmed' | 'confirmed'
  resultNote: string
}

export type ClaimWorkflow = ClaimWorkflowValues & {
  revision: string
  updatedBy: string
  updatedAt: string
}

export function parseClaimWorkflow(body: Record<string, unknown> | null): ClaimWorkflowValues | null {
  if (
    !body
    || !['pending', 'processing', 'done', 'not_required'].includes(String(body.logistics))
    || !['pending', 'processing', 'done'].includes(String(body.staff))
    || !['pending', 'result_unconfirmed', 'confirmed'].includes(String(body.marketplace))
    || typeof body.resultNote !== 'string'
  ) {
    return null
  }
  if (typeof body.assignee !== 'string' || body.assignee.length > 100) return null
  const assignee = body.assignee.trim()
  const resultNote = body.resultNote.trim()
  if (resultNote.length > 2000 || (body.marketplace === 'confirmed' && !resultNote)) return null
  return {
    logistics: body.logistics as ClaimWorkflowValues['logistics'],
    staff: body.staff as ClaimWorkflowValues['staff'],
    assignee,
    marketplace: body.marketplace as ClaimWorkflowValues['marketplace'],
    resultNote,
  }
}
