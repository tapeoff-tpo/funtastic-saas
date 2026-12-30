'use client'

import { useMemo, useState } from 'react'
import { ExternalLink, ImageOff, Images } from 'lucide-react'
import { isSafeExternalImageUrl } from '@/lib/orders/claim-attachments'
import { MAX_INQUIRY_IMAGE_COUNT } from '@/lib/cs/inquiry-attachments'

interface InquiryAttachmentGalleryProps {
  inquiryId: string
  images: readonly string[]
}

export function InquiryAttachmentGallery({
  inquiryId,
  images,
}: InquiryAttachmentGalleryProps) {
  const [failedMap, setFailedMap] = useState<Record<string, boolean>>({})

  const safeImages = useMemo(() => {
    const seen = new Set<string>()
    const out: string[] = []
    for (const url of images) {
      if (out.length >= MAX_INQUIRY_IMAGE_COUNT) break
      if (!isSafeExternalImageUrl(url)) continue
      const normalized = new URL(url.trim()).toString()
      if (!seen.has(normalized)) {
        seen.add(normalized)
        out.push(normalized)
      }
    }
    return out
  }, [images])

  if (safeImages.length === 0) return null

  return (
    <div
      data-testid="inquiry-attachment-gallery"
      className="space-y-2 border-t border-gray-200 pt-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-700">
          <Images className="h-3.5 w-3.5 text-indigo-600" />
          <span>첨부 사진</span>
          <span
            data-testid="inquiry-attachment-count"
            className="inline-flex items-center rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 ring-1 ring-indigo-200"
          >
            {safeImages.length}장
          </span>
        </div>
        <span className="text-[11px] text-gray-500">클릭 시 새 탭에서 원본 크게 보기</span>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
        {safeImages.map((url, idx) => {
          const isFailed = Boolean(failedMap[url])
          return (
            <a
              key={`${inquiryId}-attachment-${idx}`}
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`첨부 사진 ${idx + 1} 원본 크게 보기`}
              className="group relative flex flex-col overflow-hidden rounded-md border border-gray-200 bg-white transition hover:border-indigo-400 hover:shadow-sm"
            >
              {isFailed ? (
                <div className="flex h-28 flex-col items-center justify-center gap-1 bg-gray-50 px-2 text-center text-[11px] text-gray-600">
                  <ImageOff className="h-5 w-5 text-gray-400" />
                  <span className="font-medium text-gray-700">미리보기 불가</span>
                  <span className="inline-flex items-center gap-0.5 text-indigo-700 underline underline-offset-2">
                    원본 새 탭 열기
                    <ExternalLink className="h-3 w-3" />
                  </span>
                </div>
              ) : (
                <>
                  <div className="relative h-28 w-full overflow-hidden bg-gray-100">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={url}
                      alt={`문의 첨부 사진 ${idx + 1}`}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      onError={() =>
                        setFailedMap((prev) => (prev[url] ? prev : { ...prev, [url]: true }))
                      }
                      className="h-full w-full object-cover transition duration-150 group-hover:scale-[1.03]"
                    />
                  </div>
                  <div className="flex items-center justify-between border-t border-gray-100 bg-white px-2 py-1 text-[11px] text-gray-600 group-hover:text-indigo-700">
                    <span className="font-medium">사진 {idx + 1}</span>
                    <span className="inline-flex items-center gap-0.5">
                      원본
                      <ExternalLink className="h-3 w-3" />
                    </span>
                  </div>
                </>
              )}
            </a>
          )
        })}
      </div>
    </div>
  )
}
