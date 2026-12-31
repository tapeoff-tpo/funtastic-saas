'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Film,
  ImageOff,
  X,
  ZoomIn,
} from 'lucide-react'
import { isSafeExternalImageUrl } from '@/lib/orders/claim-attachments'

export interface ClaimMediaItem {
  url: string
  kind: 'image' | 'video'
  label?: string | null
  source?: 'customer' | 'warehouse'
}

const VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v|ogg)(\?|$)/i

export function inferClaimMediaKind(url: string, hint?: 'image' | 'video'): 'image' | 'video' {
  if (hint === 'video' || VIDEO_EXT_RE.test(url)) return 'video'
  return 'image'
}

interface ClaimMediaViewerProps {
  media: readonly ClaimMediaItem[]
  title?: string
  emptyText?: string
  compact?: boolean
}

export function ClaimMediaViewer({
  media,
  title = '첨부 사진·영상',
  emptyText = '첨부된 사진·영상이 없습니다.',
  compact = false,
}: ClaimMediaViewerProps) {
  const [failedUrls, setFailedUrls] = useState<Record<string, boolean>>({})
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null)

  const safeMedia = useMemo(() => {
    const seen = new Set<string>()
    const out: ClaimMediaItem[] = []
    for (const item of media) {
      if (!item.url) continue
      const trimmed = item.url.trim()
      if (!trimmed) continue
      if (!trimmed.startsWith('/') && !isSafeExternalImageUrl(trimmed)) continue
      if (seen.has(trimmed)) continue
      seen.add(trimmed)
      out.push({
        ...item,
        url: trimmed,
        kind: inferClaimMediaKind(trimmed, item.kind),
      })
    }
    return out
  }, [media])

  const imageItems = useMemo(() => safeMedia.filter((m) => m.kind === 'image'), [safeMedia])
  const videoItems = useMemo(() => safeMedia.filter((m) => m.kind === 'video'), [safeMedia])

  const closeLightbox = useCallback(() => setLightboxIdx(null), [])
  const prevLightbox = useCallback(() => {
    setLightboxIdx((idx) => {
      if (idx === null || imageItems.length === 0) return null
      return (idx - 1 + imageItems.length) % imageItems.length
    })
  }, [imageItems.length])
  const nextLightbox = useCallback(() => {
    setLightboxIdx((idx) => {
      if (idx === null || imageItems.length === 0) return null
      return (idx + 1) % imageItems.length
    })
  }, [imageItems.length])

  useEffect(() => {
    if (lightboxIdx === null) return
    const onKeyDown = (event: KeyboardEvent) => {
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
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [lightboxIdx, closeLightbox, prevLightbox, nextLightbox])

  const activeLightbox =
    lightboxIdx !== null && imageItems[lightboxIdx] ? imageItems[lightboxIdx] : null

  if (safeMedia.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/70 px-3 py-2.5 text-xs text-slate-500">
        {emptyText}
      </div>
    )
  }

  return (
    <div className="space-y-2.5" data-testid="claim-media-viewer">
      <div className="flex flex-wrap items-center gap-2 text-xs font-bold text-slate-700">
        <span className="inline-flex items-center gap-1">
          <Camera className="h-3.5 w-3.5 text-indigo-600" />
          {title}
        </span>
        {imageItems.length > 0 && (
          <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 ring-1 ring-indigo-200">
            사진 {imageItems.length}장
          </span>
        )}
        {videoItems.length > 0 && (
          <span className="inline-flex items-center gap-1 rounded-full bg-purple-50 px-2 py-0.5 text-[11px] font-semibold text-purple-800 ring-1 ring-purple-200">
            <Film className="h-3 w-3" />
            동영상 {videoItems.length}건
          </span>
        )}
      </div>

      {/* Photo thumbnail grid */}
      {imageItems.length > 0 && (
        <div
          className={`grid gap-2 ${
            compact ? 'grid-cols-3 sm:grid-cols-4' : 'grid-cols-3 sm:grid-cols-4 md:grid-cols-5'
          }`}
        >
          {imageItems.map((img, idx) => {
            const isFailed = Boolean(failedUrls[img.url])
            return (
              <div
                key={`${img.url}-${idx}`}
                className="group relative overflow-hidden rounded-lg border border-slate-200 bg-slate-50 transition hover:border-indigo-400"
              >
                {isFailed ? (
                  <a
                    href={img.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex h-20 flex-col items-center justify-center gap-1 px-2 text-center text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50"
                  >
                    <ImageOff className="h-4 w-4 text-slate-400" />
                    <span>사진 {idx + 1} 열기 ↗</span>
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() => setLightboxIdx(idx)}
                    aria-label={`첨부 사진 ${idx + 1} 확대 보기`}
                    className="relative block h-20 w-full cursor-zoom-in overflow-hidden bg-slate-100"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={img.url}
                      alt={img.label || `클레임 첨부 사진 ${idx + 1}`}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      onError={() =>
                        setFailedUrls((prev) => ({ ...prev, [img.url]: true }))
                      }
                      className="h-full w-full object-cover transition-transform duration-150 group-hover:scale-105"
                    />
                    <span className="pointer-events-none absolute right-1 bottom-1 inline-flex items-center rounded bg-slate-900/70 p-0.5 text-white opacity-0 transition group-hover:opacity-100">
                      <ZoomIn className="h-3 w-3" />
                    </span>
                    {img.source === 'warehouse' && (
                      <span className="pointer-events-none absolute top-1 left-1 rounded bg-sky-700/90 px-1 py-0.2 text-[9px] font-bold text-white">
                        물류
                      </span>
                    )}
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* Inline Video Players */}
      {videoItems.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          {videoItems.map((vid, idx) => (
            <div
              key={`${vid.url}-${idx}`}
              className="overflow-hidden rounded-lg border border-purple-200 bg-slate-950"
            >
              <video
                src={vid.url}
                controls
                preload="metadata"
                playsInline
                className="max-h-56 w-full bg-black"
              />
              <div className="flex items-center justify-between bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200">
                <span className="truncate font-medium">
                  {vid.label || `첨부 동영상 ${idx + 1}`}
                </span>
                <a
                  href={vid.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center gap-0.5 text-sky-300 hover:underline"
                >
                  새 탭 <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Lightbox Modal */}
      {activeLightbox && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="첨부 사진 확대 보기"
          data-testid="claim-media-lightbox"
          onClick={closeLightbox}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-xs"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative flex max-h-[90vh] max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-slate-900 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5 text-xs text-slate-200">
              <div className="flex items-center gap-2 font-semibold">
                <span>
                  {activeLightbox.label || `첨부 사진 ${(lightboxIdx ?? 0) + 1}`}
                </span>
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] tabular-nums text-slate-300">
                  {(lightboxIdx ?? 0) + 1} / {imageItems.length}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={activeLightbox.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-1 text-[11px] font-medium text-sky-300 hover:bg-slate-700"
                >
                  원본 새 탭 <ExternalLink className="h-3 w-3" />
                </a>
                <button
                  type="button"
                  onClick={closeLightbox}
                  aria-label="라이트박스 닫기"
                  className="rounded p-1 text-slate-300 hover:bg-slate-800 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="relative flex min-h-[280px] items-center justify-center bg-black p-2">
              {imageItems.length > 1 && (
                <button
                  type="button"
                  onClick={prevLightbox}
                  aria-label="이전 사진"
                  className="absolute left-3 z-10 rounded-full bg-slate-900/80 p-2 text-white hover:bg-slate-800"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
              )}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={activeLightbox.url}
                alt={activeLightbox.label || `확대 사진 ${(lightboxIdx ?? 0) + 1}`}
                referrerPolicy="no-referrer"
                className="max-h-[75vh] max-w-full object-contain"
              />
              {imageItems.length > 1 && (
                <button
                  type="button"
                  onClick={nextLightbox}
                  aria-label="다음 사진"
                  className="absolute right-3 z-10 rounded-full bg-slate-900/80 p-2 text-white hover:bg-slate-800"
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
