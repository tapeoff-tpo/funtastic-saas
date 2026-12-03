import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { PurchaseQualityPdfButton } from './purchase-quality-pdf'

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
})
afterEach(() => vi.unstubAllGlobals())

it('loads only the product management quality PDFs when the PDF button is clicked', async () => {
  const attachment = { id: 'first', fileName: '첫 라벨.pdf', source: 'attachment', kind: 'quality', contentType: 'application/pdf' }
  const fetcher = vi.fn(async () => Response.json({ files: [
    { ...attachment, id: 'upload', source: 'upload' },
    { ...attachment, id: 'legacy', source: 'works' },
    { ...attachment, id: 'wrong-kind', kind: 'barcode' },
    attachment,
    { ...attachment, id: 'second', fileName: '두 번째 라벨.pdf' },
  ] }))
  vi.stubGlobal('fetch', fetcher)

  render(<PurchaseQualityPdfButton id="purchase-id" productName="다용도 수납장" />)
  expect(fetcher).not.toHaveBeenCalled()
  const button = screen.getByRole('button', { name: '다용도 수납장 품질표시 PDF 보기' })
  expect(button).toHaveTextContent(/^PDF$/)
  fireEvent.click(button)
  expect(fetcher).toHaveBeenCalledWith('/api/purchasing/purchase-requests/purchase-id/inspection/labels', expect.objectContaining({ signal: expect.any(AbortSignal) }))
  expect(await screen.findByTitle('첫 라벨.pdf')).toHaveAttribute('src', expect.stringContaining('file=first&source=attachment'))
  const picker = screen.getByLabelText('품질표시 PDF 선택')
  expect(picker.querySelectorAll('option')).toHaveLength(2)
  fireEvent.change(picker, { target: { value: 'second' } })
  expect(screen.getByTitle('두 번째 라벨.pdf')).toHaveAttribute('src', expect.stringContaining('file=second&source=attachment'))
})

it('shows an empty state when product management has no registered PDF', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ files: [] })))
  render(<PurchaseQualityPdfButton id="purchase-id" productName="다용도 수납장" />)
  fireEvent.click(screen.getByRole('button', { name: '다용도 수납장 품질표시 PDF 보기' }))
  expect(await screen.findByText('상품관리에 등록된 품질표시 PDF가 없습니다.')).toBeVisible()
})
