import { describe, expect, it } from 'vitest'
import {
  extractImageUrlsFromQuestionText,
  extractInquiryImages,
  extractInquiryImagesFromRawData,
  MAX_INQUIRY_IMAGE_COUNT,
  mergeInquiryImagesNonDestructively,
  validateAndNormalizeInquiryImages,
} from './inquiry-attachments'
import { shouldUpgradeInquiryQuestion } from '@/lib/bot-ingest/normalize'

describe('inquiry attachment extraction & URL safety', () => {
  it('validates http/https image URLs, deduplicates, blocks base64/javascript/vbscript, and enforces 15-image cap', () => {
    const valid = validateAndNormalizeInquiryImages([
      'https://prs.ohouse.com/uploads/photo-1.jpg',
      { url: 'https://prs.ohouse.com/uploads/photo-2.webp?w=1080' },
      { imageUrl: 'https://prs.ohouse.com/uploads/photo-1.jpg' },
    ])
    expect(valid).toEqual({
      ok: true,
      urls: [
        'https://prs.ohouse.com/uploads/photo-1.jpg',
        'https://prs.ohouse.com/uploads/photo-2.webp?w=1080',
      ],
    })

    expect(
      validateAndNormalizeInquiryImages(['data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==']),
    ).toMatchObject({ ok: false })
    expect(validateAndNormalizeInquiryImages(['javascript:alert(1)'])).toMatchObject({ ok: false })
    expect(validateAndNormalizeInquiryImages(['vbscript:msgbox(1)'])).toMatchObject({ ok: false })

    const sixteen = Array.from(
      { length: MAX_INQUIRY_IMAGE_COUNT + 1 },
      (_, idx) => `https://cdn.example.com/img-${idx}.jpg`,
    )
    expect(validateAndNormalizeInquiryImages(sixteen)).toMatchObject({ ok: false })
  })

  it('extracts safe image URLs from raw_data variants and multiline question text while blocking unsafe schemes', () => {
    const question = [
      '■ 요청 사항',
      '파손 사진 확인 부탁드립니다 (https://prs.ohouse.com/a/b/damage-1.jpg?w=800).',
      '추가 사진: https://prs.ohouse.com/a/b/damage-2.PNG',
      '일반 링크는 제외: https://ohou.se/productions/123456',
      '위험 링크 차단: javascript:alert(1).jpg data:image/png;base64,AAAA.png',
    ].join('\n')

    expect(extractImageUrlsFromQuestionText(question)).toEqual([
      'https://prs.ohouse.com/a/b/damage-1.jpg?w=800',
      'https://prs.ohouse.com/a/b/damage-2.PNG',
    ])

    const rawData = {
      images: ['https://prs.ohouse.com/a/b/damage-1.jpg?w=800', 'javascript:alert(1)'],
      attachments: [{ url: 'https://cdn.example.com/box.webp' }, 'data:image/jpeg;base64,xyz'],
      photos: ['vbscript:evil'],
    }

    expect(extractInquiryImagesFromRawData(rawData)).toEqual([
      'https://prs.ohouse.com/a/b/damage-1.jpg?w=800',
      'https://cdn.example.com/box.webp',
    ])

    expect(extractInquiryImages(rawData, question)).toEqual([
      'https://prs.ohouse.com/a/b/damage-1.jpg?w=800',
      'https://cdn.example.com/box.webp',
      'https://prs.ohouse.com/a/b/damage-2.PNG',
    ])
  })

  it('merges incoming images non-destructively without removing existing images or exceeding 15', () => {
    const merged = mergeInquiryImagesNonDestructively(
      ['https://cdn.example.com/1.jpg'],
      ['https://cdn.example.com/1.jpg', 'https://cdn.example.com/2.jpg', 'javascript:alert(1)'],
    )
    expect(merged).toEqual(['https://cdn.example.com/1.jpg', 'https://cdn.example.com/2.jpg'])

    // No new images -> null
    expect(
      mergeInquiryImagesNonDestructively(
        ['https://cdn.example.com/1.jpg'],
        ['https://cdn.example.com/1.jpg'],
      ),
    ).toBeNull()
  })
})

describe('shouldUpgradeInquiryQuestion non-destructive upgrade rules', () => {
  it('upgrades blank, ellipsis-truncated, or shorter summaries to fuller text and blocks downgrades', () => {
    expect(shouldUpgradeInquiryQuestion('', '신규 전문')).toBe(true)
    expect(shouldUpgradeInquiryQuestion('배송 관련 문의드립니다...', '배송 관련 문의드립니다.')).toBe(true)
    expect(
      shouldUpgradeInquiryQuestion(
        '■ 요청 사항: 오늘의집 고객센터 반품 요청드립니다. 상품 상태...',
        '■ 요청 사항\n오늘의집 고객센터 반품 요청드립니다.\n■ 확인된 내용\n파손 확인\n■ 회신 부탁드릴 내용\n교환 일정 안내 부탁드립니다.',
      ),
    ).toBe(true)

    // Anti-downgrade & idempotency
    expect(
      shouldUpgradeInquiryQuestion(
        '■ 요청 사항\n긴 전체 원문입니다.\n■ 확인된 내용\n상세 설명 포함.',
        '■ 요청 사항: 짧은 요약...',
      ),
    ).toBe(false)
    expect(shouldUpgradeInquiryQuestion('PG18 에이블리 배송 문의', '변형 원문 무시')).toBe(false)
    expect(shouldUpgradeInquiryQuestion('동일 문구', '동일 문구')).toBe(false)
    expect(shouldUpgradeInquiryQuestion('기존 원문', '')).toBe(false)
  })
})
