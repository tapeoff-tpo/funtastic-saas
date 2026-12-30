import { describe, expect, it } from 'vitest'
import {
  MAX_CLAIM_IMAGE_COUNT,
  MAX_CLAIM_IMAGE_URL_LENGTH,
  extractClaimImagesFromRawData,
  extractClaimOriginalReason,
  extractClaimProcessingMemoFromRawData,
  scrubDisallowedUrisFromRawData,
  validateAndNormalizeClaimImages,
} from './claim-attachments'

describe('claim-attachments validation and sanitization', () => {
  it('accepts valid http/https image URLs, deduplicates, and supports array/object/multiline inputs', () => {
    const arrRes = validateAndNormalizeClaimImages([
      'https://cdn.example.com/a.webp',
      'https://cdn.example.com/a.webp',
      { url: 'http://cdn.example.com/b.jpg' },
      { imageUrl: 'https://cdn.example.com/c.png?v=1' },
    ])
    expect(arrRes).toEqual({
      ok: true,
      urls: [
        'https://cdn.example.com/a.webp',
        'http://cdn.example.com/b.jpg',
        'https://cdn.example.com/c.png?v=1',
      ],
    })

    const strRes = validateAndNormalizeClaimImages(
      'https://cdn.example.com/1.webp\n\n  https://cdn.example.com/2.webp  ',
    )
    expect(strRes).toEqual({
      ok: true,
      urls: ['https://cdn.example.com/1.webp', 'https://cdn.example.com/2.webp'],
    })
  })

  it('rejects data: base64, javascript:, vbscript:, file:, malformed URLs, oversized URLs, and excess counts', () => {
    const base64 = validateAndNormalizeClaimImages(['data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='])
    expect(base64.ok).toBe(false)

    const jsScheme = validateAndNormalizeClaimImages(['javascript:alert(1)'])
    expect(jsScheme.ok).toBe(false)

    const fileScheme = validateAndNormalizeClaimImages(['file:///etc/passwd'])
    expect(fileScheme.ok).toBe(false)

    const relative = validateAndNormalizeClaimImages(['/local/relative.png'])
    expect(relative.ok).toBe(false)

    const tooLong = validateAndNormalizeClaimImages([
      `https://cdn.example.com/${'a'.repeat(MAX_CLAIM_IMAGE_URL_LENGTH)}`,
    ])
    expect(tooLong.ok).toBe(false)

    const tooMany = validateAndNormalizeClaimImages(
      Array.from({ length: MAX_CLAIM_IMAGE_COUNT + 1 }, (_, i) => `https://cdn.example.com/${i}.webp`),
    )
    expect(tooMany.ok).toBe(false)
  })

  it('defensively filters read-side rawData images and scrubs disallowed URIs', () => {
    const extracted = extractClaimImagesFromRawData({
      images: [
        'https://cdn.example.com/good.webp',
        'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
        'javascript:alert(1)',
      ],
      rawReturn: {
        images: ['https://cdn.example.com/good.webp', 'https://cdn.example.com/second.webp'],
      },
    })
    expect(extracted).toEqual([
      'https://cdn.example.com/good.webp',
      'https://cdn.example.com/second.webp',
    ])

    const scrubbed = scrubDisallowedUrisFromRawData({
      ok: 'https://cdn.example.com/ok.webp',
      bad: 'data:image/png;base64,AAAA',
      nested: { xss: 'javascript:void(0)', keep: 'hello' },
    })
    expect(scrubbed).toEqual({
      ok: 'https://cdn.example.com/ok.webp',
      nested: { keep: 'hello' },
    })
  })

  it('extracts original customer reason and processing memo independently', () => {
    expect(
      extractClaimOriginalReason('반품접수', {
        originalReason: '거울에 기스가 있어요',
        processingMemo: 'CJ반품수거접수 완료(예약번호: 26126813789852)',
      }),
    ).toBe('거울에 기스가 있어요')

    expect(
      extractClaimProcessingMemoFromRawData({
        adminMemo: 'CJ반품수거접수 완료(예약번호: 26125813760400)',
      }),
    ).toBe('CJ반품수거접수 완료(예약번호: 26125813760400)')
  })
})
