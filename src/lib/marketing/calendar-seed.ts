/**
 * Canonical 6 marketing calendar seed items (2026-12-31 executed actions + 2027-01 high-margin promotions).
 * Used by both `scripts/seed-marketing-calendar.mjs` (mirrored) and PGlite integration tests.
 */

export interface MarketingCalendarSeedItem {
  externalKey: string
  startDate: string
  endDate: string
  channel: string
  channelCode: string
  eventType: string
  title: string
  status: string
  sellerBurdenText: string
  marginGuardrailText: string
  participatingSkuCount: number | null
  participatingSkusSummary: string | null
  externalEventId: string | null
  description: string
  metadata: Record<string, unknown>
}

export const INITIAL_MARKETING_CALENDAR_SEED_ITEMS: MarketingCalendarSeedItem[] = [
  {
    externalKey: 'naver-sallimdeal-mileage-20261231',
    startDate: '2026-12-31',
    endDate: '2027-01-02',
    channel: '네이버 스마트스토어(살림딜)',
    channelCode: 'naver',
    eventType: '마일리지/광고지원',
    title: '[네이버 살림딜] 무료 30만 성장 마일리지 신청 및 지급·전환 확인',
    status: 'applied_pending',
    sellerBurdenText: '무료 지원 300,000원 (셀러 분담 0%)',
    marginGuardrailText: '순마진 35%+ 주력 SKU · 실매출 TACoS ≤ 15%',
    participatingSkuCount: null,
    participatingSkusSummary: '순마진 35%+ 주력 SKU 투입 예정',
    externalEventId: 'applyId 200013952',
    description:
      'applyId 200013952 (새싹 등급 300,000원). 1/1~1/2 지급 예정 → 순마진 35%+ 주력 SKU 투입, 실매출 기준 목표 TACoS ≤ 15% 가드레일',
    metadata: {
      grantAmountKrw: 300000,
      targetTacosMaxPct: 15,
      minNetMarginPct: 35,
      seedBatch: '20261231-initial-6',
    },
  },
  {
    externalKey: 'zigzag-weekend-33963',
    startDate: '2027-01-08',
    endDate: '2027-01-11',
    channel: '지그재그(일오삼공·히얼이즈낫어카페)',
    channelCode: 'zigzag',
    eventType: '무료지원 기획전',
    title: '[지그재그] 라이프 0108-0111 주말특가 (쿠폰 100% 플랫폼 지원)',
    status: 'applied',
    sellerBurdenText: '쿠폰 10% 플랫폼 전액 부담 + 특가 10%',
    marginGuardrailText: '순마진 35.4~47.6%',
    participatingSkuCount: 6,
    participatingSkusSummary:
      '낫카페 2종(PLA 샌드텀블러·유리 머들러스틱) + 일오삼공 4종(속옷세제 3종·무향 주방세제)',
    externalEventId: '33963',
    description:
      '기획전 33963 (쿠폰 10% 지그재그 전액 부담 + 특가 10%). 낫카페 2종(PLA 샌드텀블러·유리 머들러스틱) + 일오삼공 4종(속옷세제 3종·무향 주방세제) 총 6종, 순마진 35.4~47.6%',
    metadata: {
      couponPlatformSharePct: 100,
      marginMinPct: 35.4,
      marginMaxPct: 47.6,
      seedBatch: '20261231-initial-6',
    },
  },
  {
    externalKey: 'ssg-jan3w-kitchen-free',
    startDate: '2027-01-11',
    endDate: '2027-01-17',
    channel: 'SSG.COM(테이포프)',
    channelCode: 'ssg',
    eventType: '무료 기획전',
    title: '[SSG.COM] 1월 3주차 주방 무료 팀기획전 (설날준비 주방/겨울맞이)',
    status: 'applied',
    sellerBurdenText: '셀러 추가 분담 0% 무료 기획전',
    marginGuardrailText: '순마진 35.1~58.9%',
    participatingSkuCount: 8,
    participatingSkusSummary:
      '사과필러·압축수세미·반죽주머니·계란보관함·와이드뒤집개·퍽스크린·머들러스틱·샐러드컵',
    externalEventId: null,
    description:
      '셀러 추가 분담 0% 무료 기획전(조현하 MD 접수 완료). 사과필러·압축수세미·반죽주머니·계란보관함·와이드뒤집개·퍽스크린·머들러스틱·샐러드컵 총 8종, 순마진 35.1~58.9%',
    metadata: {
      sellerAdditionalBurdenPct: 0,
      mdContact: '조현하 MD',
      marginMinPct: 35.1,
      marginMaxPct: 58.9,
      seedBatch: '20261231-initial-6',
    },
  },
  {
    externalKey: 'zigzag-weekend-34243',
    startDate: '2027-01-15',
    endDate: '2027-01-18',
    channel: '지그재그(일오삼공·히얼이즈낫어카페)',
    channelCode: 'zigzag',
    eventType: '무료지원 기획전',
    title: '[지그재그] 라이프 0115-0118 주말특가 (쿠폰 100% 플랫폼 지원)',
    status: 'applied',
    sellerBurdenText: '쿠폰 10% 플랫폼 전액 부담 + 특가 10%',
    marginGuardrailText: '순마진 35.4~47.6%',
    participatingSkuCount: 6,
    participatingSkusSummary:
      '낫카페 2종(PLA 샌드텀블러·유리 머들러스틱) + 일오삼공 4종(속옷세제 3종·무향 주방세제)',
    externalEventId: '34243',
    description:
      '기획전 34243 (쿠폰 10% 지그재그 전액 부담 + 특가 10%). 낫카페 2종 + 일오삼공 4종 총 6종 참여, 순마진 35.4~47.6%',
    metadata: {
      couponPlatformSharePct: 100,
      marginMinPct: 35.4,
      marginMaxPct: 47.6,
      seedBatch: '20261231-initial-6',
    },
  },
  {
    externalKey: 'esm-2027-seolbigsale-365',
    startDate: '2027-01-18',
    endDate: '2027-02-03',
    channel: 'ESM(지마켓·옥션)',
    channelCode: 'esm',
    eventType: '명절 빅프로모션',
    title: '[G마켓·옥션] 2027 설빅세일 (순마진 35%+ 10종 선별·43건 예외차단)',
    status: 'applied',
    sellerBurdenText: '쿠폰 100% 플랫폼 부담 / 수수료 +3%',
    marginGuardrailText: '순마진 35.4~67.1% (저마진 43건 예외차단)',
    participatingSkuCount: 10,
    participatingSkusSummary:
      '순마진 35.4~67.1% 검증 10종 참여 (저마진·소량재고 23종/43개 상품번호 예외차단)',
    externalEventId: 'eventId 365',
    description:
      'eventId 365 (접수마감 1/12, 쿠폰 100% 플랫폼 부담 / 수수료 +3%). 순마진 35.4~67.1% 검증 10종만 참여, 저마진·소량재고 23종(43개 상품번호) 예외상품 차단 완료',
    metadata: {
      applicationDeadline: '2027-01-12',
      extraCommissionPct: 3,
      excludedItemNumberCount: 43,
      marginMinPct: 35.4,
      marginMaxPct: 67.1,
      seedBatch: '20261231-initial-6',
    },
  },
  {
    externalKey: 'all-channels-restock-showcase-20261231',
    startDate: '2026-12-31',
    endDate: '2026-12-31',
    channel: '전 채널(7개 몰)',
    channelCode: 'multi',
    eventType: '노출최적화/판매복구',
    title: '[전 채널] 도매꾹 쇼케이스 40종·에이블리 오늘출발/구캠페인 OFF·실재고 주력 SKU 일괄 복구',
    status: 'completed',
    sellerBurdenText: '무료 노출최적화 (불필요 유료캠페인 OFF)',
    marginGuardrailText: '실재고 주력 SKU 판매복구',
    participatingSkuCount: 40,
    participatingSkusSummary:
      '도매꾹 쇼케이스 40/40 · 에이블리 오늘출발(정오 12시) · 7개 몰 실재고 주력 SKU 복구',
    externalEventId: null,
    description:
      '도매꾹 무료 쇼케이스 40/40 설정, 에이블리 구캠페인 634777 OFF 및 오늘출발(정오 12시) 가입, CJ온스타일·네이버·에이블리·오늘의집·펀타스틱B2B·카톡선물하기·ESM 실재고 주력 SKU 복구 완료',
    metadata: {
      domeggookShowcaseCount: 40,
      ablyDisabledCampaignId: '634777',
      channelsCovered: 7,
      seedBatch: '20261231-initial-6',
    },
  },
]
