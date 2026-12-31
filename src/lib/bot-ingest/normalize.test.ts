import { describe, expect, it } from 'vitest'
import {
  listSupportedBotMarketplaces,
  normalizeBotMarketplaceId,
} from './marketplaces'
import {
  isBlankOrPlaceholderText,
  isUsableUnmaskedText,
  normalizeBotIngestEntries,
  parseBotIngestRequest,
  parseBotTimestamp,
  parseDelimitedRecords,
} from './normalize'

describe('bot-ingest marketplaces & timestamp normalization', () => {
  it('normalizes known aliases to canonical marketplace_id and rejects unknown ids', () => {
    expect(normalizeBotMarketplaceId('toss')).toBe('toss-shopping')
    expect(normalizeBotMarketplaceId('토스쇼핑')).toBe('toss-shopping')
    expect(normalizeBotMarketplaceId('banana_b2b')).toBe('banana-b2b')
    expect(normalizeBotMarketplaceId('도매매')).toBe('domeggook')
    expect(normalizeBotMarketplaceId('도매의신')).toBe('domesin')
    expect(normalizeBotMarketplaceId('오너클랜')).toBe('ownerclan')
    expect(normalizeBotMarketplaceId('에이블리')).toBe('ably')
    expect(normalizeBotMarketplaceId('올웨이즈')).toBe('always')
    expect(normalizeBotMarketplaceId('스마트스토어')).toBe('naver')
    expect(normalizeBotMarketplaceId('manual-custom01')).toBe('manual-custom01')
    expect(normalizeBotMarketplaceId('unknown-typo-mall')).toBeNull()
    expect(listSupportedBotMarketplaces().length).toBeGreaterThanOrEqual(30)
  })

  it('parses ISO8601, KST datetime strings, dot dates, and unix epochs', () => {
    expect(parseBotTimestamp('2026-12-22T01:00:00Z')?.toISOString()).toBe('2026-12-22T01:00:00.000Z')
    expect(parseBotTimestamp('2026-12-22 10:30:00')?.toISOString()).toBe('2026-12-22T01:30:00.000Z')
    expect(parseBotTimestamp('2026.12.22 10:30')?.toISOString()).toBe('2026-12-22T01:30:00.000Z')
    expect(parseBotTimestamp(1766368200)?.toISOString()).toBe('2025-12-22T01:50:00.000Z')
    expect(parseBotTimestamp('-')).toBeNull()
    expect(parseBotTimestamp('')).toBeNull()
  })

  it('parses CSV/TSV text cleanly with quoted fields', () => {
    const csv = '\uFEFFmarketplaceId,inquiryId,orderNumber,question,requestedAt\n"ably","1001","","상품 문의, 옵션 확인","2026-12-22 09:00:00"\n'
    const rows = parseDelimitedRecords(csv)
    expect(rows).toEqual([
      {
        marketplaceId: 'ably',
        inquiryId: '1001',
        question: '상품 문의, 옵션 확인',
        requestedAt: '2026-12-22 09:00:00',
      },
    ])
  })
})

describe('bot-ingest marketplace-specific ID derivation and normalization', () => {
  it('expands Toss group claims into per-line claimIds without losing orderProductId or group metadata', () => {
    const parsed = parseBotIngestRequest({
      marketplaceId: 'toss',
      entityType: 'claim',
      items: [
        {
          claimGroupId: 9001,
          type: 'RETURN',
          orderId: 55001,
          requestedDt: '2026-12-21T14:00:00+09:00',
          reasonLabel: '단순 변심',
          detailReason: '사이즈 안 맞음',
          lines: [
            { claimId: 70011, orderProductId: 80011, productName: '상품A', status: 'COLLECTING' },
            { claimId: 70012, orderProductId: 80012, productName: '상품B', status: 'COMPLETED' },
          ],
        },
      ],
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const res = normalizeBotIngestEntries({ entries: parsed.data.entries, botId: 'toss-bot' })
    expect(res.errors).toEqual([])
    expect(res.claims).toHaveLength(2)
    expect(res.claims[0]).toMatchObject({
      marketplaceId: 'toss-shopping',
      marketplaceClaimId: '70011',
      marketplaceOrderId: '55001',
      claimType: 'return',
      claimStatus: 'processing',
      productName: '상품A',
    })
    expect(res.claims[1]).toMatchObject({
      marketplaceId: 'toss-shopping',
      marketplaceClaimId: '70012',
      marketplaceOrderId: '55001',
      claimType: 'return',
      claimStatus: 'completed',
      productName: '상품B',
    })
  })

  it('prevents Domeggook cancel/return/exchange and duplicate return no collisions', () => {
    const parsed = parseBotIngestRequest({
      marketplaceId: 'domeggook',
      entityType: 'claim',
      items: [
        { no: '991122', status: '구매취소', dateOrder: '2026-12-01 10:00:00', itemTitle: '상품1' },
        { no: '991122', status: '반품접수', dateApply: '2026.12.05 11:00:00', itemTitle: '상품1' },
        { no: '991122', status: '반품완료', dateApply: '2026.12.08 15:30:00', itemTitle: '상품1' },
        { no: '991122', status: '교환접수', dateApply: '2026.12.09 09:00:00', itemTitle: '상품1' },
      ],
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const res = normalizeBotIngestEntries({ entries: parsed.data.entries, botId: 'domeggook-bot' })
    expect(res.errors).toEqual([])
    expect(res.inBatchConflicts).toEqual([])
    expect(res.claims.map((c) => c.marketplaceClaimId)).toEqual([
      'cancel:991122',
      'return:991122:20261205110000',
      'return:991122:20261208153000',
      'exchange:991122:20261209090000',
    ])
  })

  it('scopes Banana B2B requestId by claimType and Ownerclan board_idx by vidx', () => {
    const parsed = parseBotIngestRequest({
      claims: [
        { marketplaceId: 'banana_b2b', requestId: 42, _queryStateLabel: '취소완료', regDate: '2026-12-10 09:00:00', orderNo: 'B-1', reason: '변심' },
        { marketplaceId: 'banana_b2b', requestId: 42, _queryStateLabel: '환불진행', regDate: '2026-12-11 09:00:00', orderNo: 'B-1', reason: '파손' },
      ],
      inquiries: [
        { marketplaceId: 'ownerclan', vidx: 'v1', board_idx: '500', title: '문의1', thread_content: '내용1', date: '2026-12-10 10:00', is_waiting: true },
        { marketplaceId: 'ownerclan', vidx: 'v2', board_idx: '500', title: '문의2', thread_content: '내용2', date: '2026-12-10 11:00', is_waiting: false, fields: { 답변: '완료' } },
      ],
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const res = normalizeBotIngestEntries({ entries: parsed.data.entries, botId: null })
    expect(res.errors).toEqual([])
    expect(res.claims.map((c) => c.marketplaceClaimId)).toEqual(['cancel:42', 'return:42'])
    expect(res.inquiries.map((q) => q.marketplaceInquiryId)).toEqual(['v1:500', 'v2:500'])
    expect(res.inquiries[0].answeredAt).toBeNull()
    expect(res.inquiries[1].answeredAt).toBeInstanceOf(Date)
    expect(res.inquiries[1].answer).toBe('완료')
  })

  it('supports orderless inquiries across Always, Ably, and Domesin', () => {
    const parsed = parseBotIngestRequest({
      entityType: 'inquiry',
      items: [
        {
          marketplaceId: 'always',
          _id: 'alw-q-1',
          orderId: null,
          type: 'item',
          questionInfo: { text: '사이즈 문의', createdAt: '2026-12-15T01:00:00Z' },
          answered: false,
        },
        {
          marketplaceId: 'ably',
          sno: 8881,
          status: 0,
          get_status_display: '대기',
          order_item: null,
          created_at: '2026-12-16T02:00:00Z',
          latest_message: { content: '재입고 언제인가요?' },
        },
        {
          marketplaceId: 'domesin',
          talkIdx: '7741',
          orderIdx: null,
          category: '상품문의',
          title: '배송 일정',
          detailText: '오늘 출고 되나요?',
          requestedAt: '2026-12-17 14:20:00',
        },
      ],
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const res = normalizeBotIngestEntries({ entries: parsed.data.entries, botId: 'qna-bot' })
    expect(res.errors).toEqual([])
    expect(res.inquiries).toHaveLength(3)
    expect(res.inquiries.every((i) => i.marketplaceOrderId === null && i.answeredAt === null)).toBe(true)
  })

  it('groups flat multi-line order items with the same orderId into one order', () => {
    const parsed = parseBotIngestRequest({
      marketplaceId: 'toss-shopping',
      entityType: 'order',
      items: [
        {
          orderId: 3001,
          orderProductId: 30011,
          productName: '상품1',
          optionName: '블랙',
          quantity: 1,
          price: 10000,
          ordererName: '홍길동',
          receiverName: '홍길동',
          orderedAt: '2026-12-20T12:00:00+09:00',
        },
        {
          orderId: 3001,
          orderProductId: 30012,
          productName: '상품2',
          optionName: '화이트',
          quantity: 2,
          price: 15000,
          ordererName: '홍길동',
          receiverName: '홍길동',
          orderedAt: '2026-12-20T12:00:00+09:00',
        },
      ],
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const res = normalizeBotIngestEntries({ entries: parsed.data.entries, botId: 'toss-bot' })
    expect(res.errors).toEqual([])
    expect(res.orders).toHaveLength(1)
    expect(res.orders[0].items).toHaveLength(2)
    expect(res.orders[0].totalAmount).toBe(40000)
  })

  it('recognizes answered/closed/completed/Korean status variants with or without answeredAt and allows lightweight completion sync', () => {
    const parsed = parseBotIngestRequest({
      marketplaceId: 'ohouse',
      entityType: 'inquiry',
      items: [
        { inquiryId: 'OH-C1', status: 'answered', question: '질문1', requestedAt: '2026-12-10T01:00:00Z' },
        { inquiryId: 'OH-C2', inquiryStatus: 'closed', question: '질문2', requestedAt: '2026-12-10T02:00:00Z' },
        { inquiryId: 'OH-C3', replyStatus: 'completed', question: '질문3', requestedAt: '2026-12-10T03:00:00Z', answer: '이미 답변 완료' },
        { inquiryId: 'OH-C4', state: '종결', question: '질문4', requestedAt: '2026-12-10T04:00:00Z' },
        { inquiryId: 'OH-C5', status: '처리완료' },
        { inquiryId: 'OH-C6', status: 'done', answer: '완료 처리했습니다.' },
        { inquiryId: 'OH-C7', status: 'resolved' },
        { inquiryId: 'OH-U1', status: 'unanswered', question: '미답변 질문', requestedAt: '2026-12-10T05:00:00Z' },
      ],
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const res = normalizeBotIngestEntries({ entries: parsed.data.entries, botId: 'ohouse-bot' })
    expect(res.errors).toEqual([])
    expect(res.inquiries).toHaveLength(8)

    for (const id of ['OH-C1', 'OH-C2', 'OH-C3', 'OH-C4', 'OH-C5', 'OH-C6', 'OH-C7']) {
      const item = res.inquiries.find((q) => q.marketplaceInquiryId === id)
      expect(item?.externalCompleted).toBe(true)
      expect(item?.answeredAt).toBeInstanceOf(Date)
    }

    // Lightweight completion sync items carry missingForInsert so they can update existing rows without inserting incomplete new ones
    expect(res.inquiries.find((q) => q.marketplaceInquiryId === 'OH-C5')?.missingForInsert?.reasonCode).toBe('MISSING_QUESTION')
    expect(res.inquiries.find((q) => q.marketplaceInquiryId === 'OH-C6')?.answer).toBe('완료 처리했습니다.')

    // Unanswered item stays answeredAt: null
    const openItem = res.inquiries.find((q) => q.marketplaceInquiryId === 'OH-U1')
    expect(openItem?.externalCompleted).toBe(false)
    expect(openItem?.answeredAt).toBeNull()
  })

  it('classifies Kakao Gift and address-pending system placeholders as blank/unusable while keeping real values usable', () => {
    const placeholders = [
      '',
      ' ',
      '-',
      null,
      undefined,
      '배송지미입력',
      '배송지 미입력',
      '카카오선물하기(배송지확인)',
      '카카오톡선물하기(배송지확인)',
      '카카오선물하기 (배송지확인)',
      '배송지확인',
      '배송지 확인',
      '배송지미확인',
      '배송지 미확인',
      '배송지입력전',
      '배송지 입력 전',
      '선물하기고객',
      '선물하기 고객',
      '미입력',
      '00000',
      '000-0000-0000',
      '010-0000-0000',
    ]

    for (const value of placeholders) {
      expect(isBlankOrPlaceholderText(value)).toBe(true)
      expect(isUsableUnmaskedText(value)).toBe(false)
    }

    expect(isUsableUnmaskedText('홍*동')).toBe(false)
    expect(isUsableUnmaskedText('010-****-1234')).toBe(false)

    for (const real of ['홍길동', '010-1234-5678', '06234', '서울시 강남구 테헤란로 123', '101동 202호']) {
      expect(isBlankOrPlaceholderText(real)).toBe(false)
      expect(isUsableUnmaskedText(real)).toBe(true)
    }
  })
})
