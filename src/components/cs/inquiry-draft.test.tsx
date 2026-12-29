import { StrictMode } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InquiryDraft, type InquiryDetailData } from './inquiry-draft'

const data: InquiryDetailData = {
  canEdit: true,
  reply: { state: 'drafted', draftText: '초기 초안', draftVersion: 1, authorType: 'manual', authorId: null, botDraftBy: null, needsHumanReview: false, reviewReason: null, draftUpdatedAt: null, approvedText: null, approvedVersion: null, approvedRevision: null, approvedBy: null, approvedAt: null, holdReason: null, completionSource: null, completedAt: null, claimed: false, lastErrorCode: null, lastErrorSummary: null },
  draft: { text: '초기 초안', revision: '1', status: 'draft', updatedAt: '2026-01-01' },
  answeredAt: null,
  evidence: { orderId: null, orderStatus: null, collectedAt: null, orderUpdatedAt: null, marketplaceOrderId: null, order: null, items: [], masterProducts: [], delivery: [], inventory: [] },
}

afterEach(() => vi.unstubAllGlobals())

describe('InquiryDraft bootstrap', () => {
  it('renders the first draft without a fetch, including StrictMode, and fetches on selection change', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...data, reply: { ...data.reply!, draftText: '다른 초안' }, draft: { ...data.draft!, text: '다른 초안' } }) })
    vi.stubGlobal('fetch', fetcher)
    const onDirtyChange = vi.fn()
    const view = render(<StrictMode><InquiryDraft id="first" initialInquiryId="first" initialData={data} onDirtyChange={onDirtyChange} /></StrictMode>)
    expect(screen.getByLabelText('문의 답변 초안')).toHaveValue('초기 초안')
    expect(fetcher).not.toHaveBeenCalled()
    view.rerender(<StrictMode><InquiryDraft id="second" initialInquiryId="first" initialData={data} onDirtyChange={onDirtyChange} /></StrictMode>)
    await waitFor(() => expect(screen.getByLabelText('문의 답변 초안')).toHaveValue('다른 초안'))
    expect(fetcher).toHaveBeenCalledWith('/api/cs/inquiries/second', expect.any(Object))
  })
})
