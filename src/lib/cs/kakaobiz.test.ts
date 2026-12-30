import { describe, expect, it } from 'vitest'
import { MARKETPLACE_DISPLAY_NAMES } from '@/lib/marketplace/collect-options'
import { normalizeBotMarketplaceId } from '@/lib/bot-ingest/marketplaces'
import { normalizeBotIngestEntries } from '@/lib/bot-ingest/normalize'
import {
  extractInquiryChannelMeta,
  extractInquiryChannelName,
  KAKAOBIZ_SUB_CHANNELS,
  validateAndNormalizeInquirySourceUrl,
} from './kakaobiz'

describe('kakaobiz channel helpers & bot normalization', () => {
  it('recognizes kakaobiz canonical ID, aliases, and display name', () => {
    expect(MARKETPLACE_DISPLAY_NAMES.kakaobiz).toBe('카카오비즈니스')
    expect(normalizeBotMarketplaceId('kakaobiz')).toBe('kakaobiz')
    expect(normalizeBotMarketplaceId('kakao-biz')).toBe('kakaobiz')
    expect(normalizeBotMarketplaceId('kakao_business')).toBe('kakaobiz')
    expect(normalizeBotMarketplaceId('카카오비즈니스')).toBe('kakaobiz')
    expect(normalizeBotMarketplaceId('카카오비즈')).toBe('kakaobiz')
    expect(normalizeBotMarketplaceId('카카오채널')).toBe('kakaobiz')
  })

  it('resolves all 6 official KakaoBusiness sub-channels from raw fields, question brackets, and inquiry ID slugs', () => {
    expect(KAKAOBIZ_SUB_CHANNELS).toEqual([
      '펀타스틱',
      '펀타스틱#대량구매 상담',
      '펀타스틱cs 1',
      '펀타스틱cs 2',
      '집정리',
      '펀타스틱#구매대행 상담',
    ])

    expect(
      extractInquiryChannelName({
        marketplaceId: 'kakaobiz',
        rawData: { channelName: '펀타스틱#대량구매 상담' },
      }),
    ).toBe('펀타스틱#대량구매 상담')

    expect(
      extractInquiryChannelName({
        marketplaceId: 'kakaobiz',
        rawData: { subChannel: '펀타스틱cs 2' },
      }),
    ).toBe('펀타스틱cs 2')

    expect(
      extractInquiryChannelName({
        marketplaceId: 'kakaobiz',
        rawData: {},
        question: '[카카오비즈니스] [대량구매] 견적 문의드립니다.',
      }),
    ).toBe('펀타스틱#대량구매 상담')

    expect(
      extractInquiryChannelName({
        marketplaceId: 'kakaobiz',
        rawData: {},
        question: '[카카오비즈니스] [펀타스틱] [재유입] 배송 확인 부탁드립니다.',
      }),
    ).toBe('펀타스틱')

    expect(
      extractInquiryChannelName({
        marketplaceId: 'kakaobiz',
        rawData: {},
        question: '일반 문의입니다.',
        marketplaceInquiryId: 'kakaobiz-cs1-4870100483882235',
      }),
    ).toBe('펀타스틱cs 1')
  })

  it('allows only http/https sourceUrl and rejects javascript:, data:, vbscript:, file:, and malformed URLs', () => {
    expect(validateAndNormalizeInquirySourceUrl('https://center-pf.kakao.com/_abc/chats/12345')).toEqual({
      ok: true,
      url: 'https://center-pf.kakao.com/_abc/chats/12345',
    })
    expect(validateAndNormalizeInquirySourceUrl('http://example.com/room/1')).toEqual({
      ok: true,
      url: 'http://example.com/room/1',
    })
    expect(validateAndNormalizeInquirySourceUrl('')).toEqual({ ok: true, url: null })
    expect(validateAndNormalizeInquirySourceUrl(null)).toEqual({ ok: true, url: null })

    for (const unsafe of [
      'javascript:alert(1)',
      'JAVASCRIPT:void(0)',
      'data:text/html,<script>alert(1)</script>',
      'data:image/png;base64,AAAA',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'not-a-url',
    ]) {
      expect(validateAndNormalizeInquirySourceUrl(unsafe).ok).toBe(false)
    }

    expect(
      extractInquiryChannelMeta({
        marketplaceId: 'kakaobiz',
        rawData: {
          channelName: '집정리',
          sourceUrl: 'javascript:alert(1)',
        },
      }),
    ).toEqual({
      channelName: '집정리',
      sourceUrl: null,
    })
  })

  it('normalizes kakaobiz bot ingest entries, preserves lightweight channelName/sourceUrl, derives roomId, and blocks XSS/base64', () => {
    const result = normalizeBotIngestEntries({
      botId: 'kakao-collector',
      entries: [
        {
          index: 0,
          hintedEntityType: 'inquiry',
          raw: {
            marketplaceId: '카카오비즈니스',
            roomId: '4870100483882235',
            channelName: '펀타스틱#구매대행 상담',
            sourceUrl: 'https://center-pf.kakao.com/_demo/chats/4870100483882235',
            question: '구매대행 최소 수량 문의합니다.',
            requestedAt: '2026-12-30T01:00:00Z',
            unsafeBlob: 'data:image/png;base64,iVBORw0KGgo=',
          },
        },
        {
          index: 1,
          hintedEntityType: 'inquiry',
          raw: {
            marketplaceId: 'kakaobiz',
            inquiryId: 'kakaobiz-xss-1',
            subChannel: '펀타스틱',
            sourceUrl: 'javascript:alert(document.cookie)',
            question: 'XSS 테스트',
            requestedAt: '2026-12-30T01:05:00Z',
          },
        },
      ],
    })

    expect(result.inquiries).toHaveLength(1)
    expect(result.inquiries[0]).toMatchObject({
      marketplaceId: 'kakaobiz',
      marketplaceInquiryId: 'kakaobiz-purchasing-4870100483882235',
      rawData: expect.objectContaining({
        channelName: '펀타스틱#구매대행 상담',
        sourceUrl: 'https://center-pf.kakao.com/_demo/chats/4870100483882235',
      }),
    })
    expect(result.inquiries[0].rawData.unsafeBlob).toBeUndefined()

    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toMatchObject({
      index: 1,
      marketplaceId: 'kakaobiz',
      reasonCode: 'INVALID_SOURCE_URL',
    })
  })
})
