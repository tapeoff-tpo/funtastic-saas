import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { InquiryAttachmentGallery } from './inquiry-attachment-gallery'

const fetchMock = vi.fn()

describe('InquiryAttachmentGallery lightbox, inline video player, and manual share button', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        webhookSent: true,
        mediaShareRequestedAt: '2026-12-31T03:10:00.000Z',
        message: '종석 과장님(피클/오카)께 사진·영상 확인 공유 요청을 전송했습니다.',
      }),
    })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('renders inline video player, image thumbnails with lightbox prev/next navigation, and manual share button', async () => {
    render(
      <InquiryAttachmentGallery
        inquiryId="inq-media-1"
        attachments={[
          { url: 'https://cdn.example.com/photo-1.jpg', type: 'image' },
          { url: 'https://cdn.example.com/photo-2.webp', type: 'image' },
          {
            url: 'https://cdn.example.com/defect-video.mp4',
            type: 'video',
            mimeType: 'video/mp4',
            fileName: 'defect-video.mp4',
          },
        ]}
      />,
    )

    // Inline video player & new-tab link
    const videoEl = screen.getByTestId('inquiry-video-player-0')
    expect(videoEl.tagName).toBe('VIDEO')
    expect(videoEl).toHaveAttribute('src', 'https://cdn.example.com/defect-video.mp4')
    expect(videoEl).toHaveAttribute('controls')
    expect(videoEl).toHaveAttribute('preload', 'metadata')
    expect(screen.getByRole('link', { name: /원본 영상 새 탭 열기/ })).toHaveAttribute(
      'href',
      'https://cdn.example.com/defect-video.mp4',
    )

    // Image thumbnail click -> Lightbox modal with prev/next
    fireEvent.click(screen.getByRole('button', { name: '첨부 사진 1 크게 보기' }))
    const lightbox = screen.getByTestId('inquiry-image-lightbox')
    expect(lightbox).toHaveTextContent('첨부 사진 1 / 2')
    fireEvent.click(screen.getByRole('button', { name: '다음 사진' }))
    expect(lightbox).toHaveTextContent('첨부 사진 2 / 2')
    fireEvent.click(screen.getByRole('button', { name: '라이트박스 닫기' }))
    expect(screen.queryByTestId('inquiry-image-lightbox')).not.toBeInTheDocument()

    // Manual share button -> POST /api/cs/inquiries/inq-media-1/share-media
    fireEvent.click(screen.getByTestId('inquiry-share-media-button'))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    expect(fetchMock.mock.calls[0][0]).toBe('/api/cs/inquiries/inq-media-1/share-media')
    expect(await screen.findByTestId('inquiry-media-shared-badge')).toBeInTheDocument()
  })
})
