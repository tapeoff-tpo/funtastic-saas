'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileText,
  Film,
  ImageOff,
  Share2,
  X,
  ZoomIn,
} from 'lucide-react'
import { isSafeExternalImageUrl } from '@/lib/orders/claim-attachments'
import {
  inferInquiryMediaType,
  MAX_INQUIRY_IMAGE_COUNT,
  type InquiryMediaAttachment,
} from '@/lib/cs/inquiry-attachments'

interface InquiryAttachmentGalleryProps {
  inquiryId: string
  images?: readonly string[]
  attachments?: readonly InquiryMediaAttachment[]
  lastMediaReceivedAt?: string | null
  mediaShareRequestedAt?: string | null
  canShare?: boolean
  onMediaShared?: (requestedAt: string) => void
}

function formatKoTime(value: string | null | undefined): string | null {
  if (!value) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Intl.DateTimeFormat('ko-KR', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Seoul',
  }).format(date)
}

export function InquiryAttachmentGallery({
  inquiryId,
  images = [],
  attachments = [],
  lastMediaReceivedAt = null,
  mediaShareRequestedAt = null,
  canShare = true,
  onMediaShared,
}: InquiryAttachmentGalleryProps) {
  const [failedMap, setFailedMap] = useState<Record<string, boolean>>({})
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)
  const [sharing, setSharing] = useState(false)
  const [shareFeedback, setShareFeedback] = useState<{ type: 'ok' | 'error'; text: string } | null>(
    null,
  )
  const [localSharedAt, setLocalSharedAt] = useState<string | null>(mediaShareRequestedAt)

  useEffect(() => {
    setLocalSharedAt(mediaShareRequestedAt)
    setShareFeedback(null)
    setLightboxIndex(null)
  }, [inquiryId, mediaShareRequestedAt])

  const safeAttachments = useMemo(() => {
    const byUrl = new Map<string, InquiryMediaAttachment>()
    const out: InquiryMediaAttachment[] = []

    const pushItem = (item: InquiryMediaAttachment) => {
      if (out.length >= MAX_INQUIRY_IMAGE_COUNT) return
      if (!isSafeExternalImageUrl(item.url)) return
      const normalized = new URL(item.url.trim()).toString()
      const inferredType = inferInquiryMediaType({
        url: normalized,
        explicitType: item.type,
        mimeType: item.mimeType,
        fileName: item.fileName,
      })
      const existing = byUrl.get(normalized)
      if (!existing) {
        const next: InquiryMediaAttachment = {
          ...item,
          url: normalized,
          type: inferredType,
        }
        byUrl.set(normalized, next)
        out.push(next)
      } else if (existing.type === 'image' && inferredType === 'video') {
        existing.type = 'video'
      }
    }

    for (const att of attachments) pushItem(att)
    for (const url of images) {
      pushItem({
        url,
        type: inferInquiryMediaType({ url }),
      })
    }

    return out
  }, [attachments, images])

  const imageItems = useMemo(
    () => safeAttachments.filter((item) => item.type === 'image'),
    [safeAttachments],
  )
  const videoItems = useMemo(
    () => safeAttachments.filter((item) => item.type === 'video'),
    [safeAttachments],
  )
  const fileItems = useMemo(
    () => safeAttachments.filter((item) => item.type === 'file'),
    [safeAttachments],
  )

  const closeLightbox = useCallback(() => setLightboxIndex(null), [])
  const prevLightbox = useCallback(() => {
    setLightboxIndex((idx) => {
      if (idx === null || imageItems.length === 0) return null
      return (idx - 1 + imageItems.length) % imageItems.length
    })
  }, [imageItems.length])
  const nextLightbox = useCallback(() => {
    setLightboxIndex((idx) => {
      if (idx === null || imageItems.length === 0) return null
      return (idx + 1) % imageItems.length
    })
  }, [imageItems.length])

  useEffect(() => {
    if (lightboxIndex === null) return
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeLightbox()
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        prevLightbox()
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        nextLightbox()
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [lightboxIndex, closeLightbox, prevLightbox, nextLightbox])

  const handleRequestShare = async () => {
    setSharing(true)
    setShareFeedback(null)
    try {
      const res = await fetch(`/api/cs/inquiries/${inquiryId}/share-media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      })
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean
        error?: string
        message?: string
        mediaShareRequestedAt?: string
      }
      if (!res.ok || !body.ok) {
        setShareFeedback({
          type: 'error',
          text: body.error ?? '사진·영상 공유 요청에 실패했습니다.',
        })
        return
      }
      const ts = body.mediaShareRequestedAt ?? new Date().toISOString()
      setLocalSharedAt(ts)
      onMediaShared?.(ts)
      setShareFeedback({
        type: 'ok',
        text: body.message ?? '종석 과장님께 사진·영상 확인 공유 요청을 보냈습니다.',
      })
    } catch {
      setShareFeedback({
        type: 'error',
        text: '네트워크 오류로 공유 요청에 실패했습니다.',
      })
    } finally {
      setSharing(false)
    }
  }

  if (safeAttachments.length === 0) return null

  const activeLightboxItem =
    lightboxIndex !== null && imageItems[lightboxIndex] ? imageItems[lightboxIndex] : null
  const formattedLastMedia = formatKoTime(lastMediaReceivedAt)
  const formattedSharedAt = formatKoTime(localSharedAt)

  return (
    <div
      data-testid="inquiry-attachment-gallery"
      className="space-y-3 border-t border-gray-200 pt-3"
    >
      {/* Header & Pickle/Orca Share Button */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-gray-700">
          <Camera className="h-3.5 w-3.5 text-indigo-600" />
          <span>첨부 사진·영상</span>
          <span
            data-testid="inquiry-attachment-count"
            className="inline-flex items-center rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 ring-1 ring-indigo-200"
          >
            총 {safeAttachments.length}건
            {videoItems.length > 0 ? ` (영상 ${videoItems.length})` : ''}
          </span>
          {formattedLastMedia && (
            <span className="text-[11px] font-normal text-gray-500">
              최근 도착 {formattedLastMedia}
            </span>
          )}
          {formattedSharedAt && (
            <span
              data-testid="inquiry-media-shared-badge"
              className="inline-flex items-center rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200"
            >
              공유 요청됨 · {formattedSharedAt}
            </span>
          )}
        </div>

        {canShare && (
          <button
            type="button"
            data-testid="inquiry-share-media-button"
            disabled={sharing}
            onClick={handleRequestShare}
            className="inline-flex items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-800 transition hover:bg-indigo-100 disabled:opacity-50"
          >
            <Share2 className="h-3.5 w-3.5" />
            {sharing ? '공유 요청 중...' : '종석 과장님께 사진·영상 확인 공유 요청'}
          </button>
        )}
      </div>

      {shareFeedback && (
        <div
          role="status"
          className={`rounded border px-2.5 py-1.5 text-xs ${
            shareFeedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {shareFeedback.text}
        </div>
      )}

      {/* Inline Video Players */}
      {videoItems.length > 0 && (
        <div className="space-y-2" data-testid="inquiry-video-list">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-purple-800">
            <Film className="h-3.5 w-3.5" />
            <span>첨부 동영상 ({videoItems.length}건)</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {videoItems.map((video, idx) => (
              <div
                key={`${inquiryId}-video-${idx}`}
                className="overflow-hidden rounded-md border border-purple-200 bg-black/95"
              >
                <video
                  src={video.url}
                  controls
                  playsInline
                  preload="metadata"
                  data-testid={`inquiry-video-player-${idx}`}
                  className="max-h-72 w-full bg-black object-contain"
                />
                <div className="flex items-center justify-between gap-2 border-t border-gray-800 bg-white px-2.5 py-1.5 text-[11px] text-gray-700">
                  <span className="truncate font-medium">
                    {video.fileName || video.caption || `동영상 ${idx + 1}`}
                  </span>
                  <a
                    href={video.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex shrink-0 items-center gap-1 font-semibold text-indigo-700 hover:underline"
                  >
                    원본 영상 새 탭 열기
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Image Thumbnail Grid + Lightbox Trigger */}
      {imageItems.length > 0 && (
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
          {imageItems.map((img, idx) => {
            const isFailed = Boolean(failedMap[img.url])
            return (
              <div
                key={`${inquiryId}-attachment-${idx}`}
                className="group relative flex flex-col overflow-hidden rounded-md border border-gray-200 bg-white transition hover:border-indigo-400 hover:shadow-sm"
              >
                {isFailed ? (
                  <a
                    href={img.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`첨부 사진 ${idx + 1} 원본 이미지 새 탭 열기`}
                    className="flex h-28 flex-col items-center justify-center gap-1 bg-gray-50 px-2 text-center text-[11px] text-gray-600"
                  >
                    <ImageOff className="h-5 w-5 text-gray-400" />
                    <span className="font-medium text-gray-700">미리보기 불가</span>
                    <span className="inline-flex items-center gap-0.5 text-indigo-700 underline underline-offset-2">
                      원본 이미지 새 탭 열기
                      <ExternalLink className="h-3 w-3" />
                    </span>
                  </a>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setLightboxIndex(idx)}
                      aria-label={`첨부 사진 ${idx + 1} 크게 보기`}
                      className="relative h-28 w-full overflow-hidden bg-gray-100 text-left"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={img.url}
                        alt={img.caption || `문의 첨부 사진 ${idx + 1}`}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onError={() =>
                          setFailedMap((prev) =>
                            prev[img.url] ? prev : { ...prev, [img.url]: true },
                          )
                        }
                        className="h-full w-full object-cover transition duration-150 group-hover:scale-[1.03]"
                      />
                      <span className="pointer-events-none absolute right-1.5 top-1.5 rounded bg-black/55 p-1 text-white opacity-0 transition group-hover:opacity-100">
                        <ZoomIn className="h-3.5 w-3.5" />
                      </span>
                    </button>
                    <div className="flex items-center justify-between border-t border-gray-100 bg-white px-2 py-1 text-[11px] text-gray-600">
                      <button
                        type="button"
                        onClick={() => setLightboxIndex(idx)}
                        className="font-medium hover:text-indigo-700"
                      >
                        사진 {idx + 1}
                      </button>
                      <a
                        href={img.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`첨부 사진 ${idx + 1} 원본 새 탭 열기`}
                        className="inline-flex items-center gap-0.5 hover:text-indigo-700"
                      >
                        원본
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  </>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* Other File Links */}
      {fileItems.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {fileItems.map((file, idx) => (
            <a
              key={`${inquiryId}-file-${idx}`}
              href={file.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:border-indigo-300 hover:text-indigo-700"
            >
              <FileText className="h-3.5 w-3.5" />
              <span>{file.fileName || `첨부파일 ${idx + 1}`}</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          ))}
        </div>
      )}

      {/* Image Lightbox Modal */}
      {activeLightboxItem && lightboxIndex !== null && (
        <div
          data-testid="inquiry-image-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="첨부 사진 크게 보기"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={closeLightbox}
        >
          <div
            className="relative flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-lg bg-zinc-950 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-2.5 text-xs text-zinc-200">
              <div className="flex items-center gap-2">
                <span className="font-semibold">
                  첨부 사진 {lightboxIndex + 1} / {imageItems.length}
                </span>
                {activeLightboxItem.caption && (
                  <span className="text-zinc-400">· {activeLightboxItem.caption}</span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={activeLightboxItem.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 font-medium text-zinc-100 hover:bg-zinc-800"
                >
                  원본 새 탭 열기
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
                <button
                  type="button"
                  onClick={closeLightbox}
                  aria-label="라이트박스 닫기"
                  className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="relative flex min-h-[300px] flex-1 items-center justify-center bg-black p-4">
              {imageItems.length > 1 && (
                <button
                  type="button"
                  onClick={prevLightbox}
                  aria-label="이전 사진"
                  className="absolute left-3 z-10 rounded-full bg-black/60 p-2 text-white hover:bg-black/85"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
              )}

              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={activeLightboxItem.url}
                alt={activeLightboxItem.caption || `문의 첨부 사진 ${lightboxIndex + 1}`}
                referrerPolicy="no-referrer"
                className="max-h-[76vh] max-w-full object-contain"
              />

              {imageItems.length > 1 && (
                <button
                  type="button"
                  onClick={nextLightbox}
                  aria-label="다음 사진"
                  className="absolute right-3 z-10 rounded-full bg-black/60 p-2 text-white hover:bg-black/85"
                >
                  <ChevronRight className="h-5 w-5" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
