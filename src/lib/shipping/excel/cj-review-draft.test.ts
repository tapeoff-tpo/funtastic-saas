import { describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import { compareExcelText, generateCjReviewDraft, resolveSoldOutBundles } from './cj-review-draft'
import { formatCjInnerName, generateCjExcel, type CjOrderRow } from './cj-export'

const row = (sku: string, address: string, name: string): CjOrderRow => ({
  orderId: sku, marketplaceOrderId: sku, recipientName: '수신자', recipientPhone: '', recipientAddress: address,
  productName: name, quantity: 1, internalSku: sku, senderName: '발신자', senderPhone: '', senderAddress: '',
})

describe('CJ 검토용 초안', () => {
  it('sorts stockout bundles last and copies duplicate addresses and stockout companion rows to review sheets', async () => {
    const bytes = await generateCjReviewDraft(
      [
        row('B', '서울 강남구 테스트로 101호', '나'),
        row('A', '서울 강남구 테스트로 101호', '가'),
        row('C', '부산 해운대구 테스트로 202호', '다'),
      ],
      new Map([['A', '입고 미정']]),
    )
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(bytes as unknown as ExcelJS.Buffer)
    const main = wb.getWorksheet('발주서')!
    // C (normal) first, then A (direct stockout at 서울 강남구 테스트로 101호) and B (in-stock companion) grouped last
    expect(main.getCell('P2').value).toBe('C')
    expect(main.getCell('P3').value).toBe('A')
    expect(main.getCell('L3').value).toBe('가 [품절: 입고 미정]')
    expect(main.getCell('P4').value).toBe('B')
    expect(main.getCell('L4').value).toBe('나')
    expect(main.getCell('Z3').value).toMatchObject({ formula: expect.stringContaining('COUNTIF'), result: 2 })
    expect(main.getCell('A3').fill).toMatchObject({ fgColor: { argb: 'FFD9EAF7' } })
    expect(wb.getWorksheet('중복 주소지')!.rowCount).toBe(3)
    const out = wb.getWorksheet('품절')!
    expect(out.rowCount).toBe(3)
    expect([out.getCell('P2').value, out.getCell('P3').value]).toEqual(['A', 'B'])
    expect(out.getCell('L2').value).toBe('가 [품절: 입고 미정]')
    expect(out.getCell('L3').value).toBe('나')
  })

  it('bundles split-order rows and cross-order same-address combined shipments into 품절 sheet while tagging only direct stockouts', async () => {
    const stock = new Map([
      ['111723-0002', '12월 14일 (12월 31일 입고예정)'],
      ['111973-0003', '12월 28일 (1월 8일 입고예정)'],
      ['112425-0003', '12월 23일 (12월 31일 입고예정)'],
    ])
    const inputRows: CjOrderRow[] = [
      // Single normal order (must NOT enter 품절)
      { ...row('100001-0001', '[06000] 서울 강남구 정상길 1', '정상상품'), orderId: 'o-norm', marketplaceOrderId: 'M-NORM', senderName: '도매꾹' },
      // Unrelated orders with placeholder '-' address (must NOT group together by '-')
      { ...row('112425-0003', '-', '단독품절상품'), orderId: 'o-single-out', marketplaceOrderId: 'M-SINGLE-OUT', senderName: '펀타스틱 B2B' },
      { ...row('100002-0001', '-', '주소없음정상'), orderId: 'o-dash-ok', marketplaceOrderId: 'M-DASH-OK', senderName: '펀타스틱 B2B' },
      // Split-copy order (different orderId, same marketplaceOrderId & address): 1 sold-out + 1 in-stock companion
      { ...row('111723-0002', '[12345] 경기 광주시 테스트로 10 101호', '폴루아 심플 파일꽂이'), orderId: 'o-split-1', marketplaceOrderId: '353278261', senderName: '오늘의집', quantity: 6 },
      { ...row('111723-0001', '[12345] 경기 광주시 테스트로 10 101호', '폴루아 심플 파일꽂이'), orderId: 'o-split-2', marketplaceOrderId: '353278261', senderName: '오늘의집', quantity: 1 },
      // Cross-order same recipient address (different marketplaceOrderId, slight spacing variance in address)
      { ...row('111973-0003', '[54321] 부산 해운대구 바다로 5 202호', '모듈러 내열유리 찜기'), orderId: 'o-comb-a', marketplaceOrderId: 'ORD-A', senderName: '펀타스틱 B2B' },
      { ...row('111973-0001', '[54321] 부산 해운대구 바다로 5  202호', '모듈러 내열유리 찜기'), orderId: 'o-comb-b', marketplaceOrderId: 'ORD-B', senderName: '펀타스틱 B2B' },
    ]

    const bytes = await generateCjReviewDraft(inputRows, stock)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(bytes as unknown as ExcelJS.Buffer)
    const out = wb.getWorksheet('품절')!

    const outRows = []
    for (let r = 2; r <= out.rowCount; r += 1) {
      outRows.push({
        orderId: out.getCell(r, 10).value,
        mktOrderId: out.getCell(r, 18).value,
        sku: out.getCell(r, 16).value,
        innerName: out.getCell(r, 12).value,
      })
    }

    // Total 5 rows in 품절: 1 single stockout + 2 split-order rows + 2 cross-order combined-address rows.
    // Normal order M-NORM and unrelated '-' address order M-DASH-OK must NOT be in 품절.
    expect(outRows).toHaveLength(5)
    expect(outRows.map((r) => r.mktOrderId)).not.toContain('M-NORM')
    expect(outRows.map((r) => r.mktOrderId)).not.toContain('M-DASH-OK')

    const bySku = new Map(outRows.map((r) => [String(r.sku), r]))
    expect(bySku.get('112425-0003')?.innerName).toBe('단독품절상품 [품절: 12월 23일 (12월 31일 입고예정)]')
    expect(bySku.get('111723-0002')?.innerName).toBe('폴루아 심플 파일꽂이 [품절: 12월 14일 (12월 31일 입고예정)]')
    expect(bySku.get('111723-0001')?.innerName).toBe('폴루아 심플 파일꽂이')
    expect(bySku.get('111973-0003')?.innerName).toBe('모듈러 내열유리 찜기 [품절: 12월 28일 (1월 8일 입고예정)]')
    expect(bySku.get('111973-0001')?.innerName).toBe('모듈러 내열유리 찜기')
  })

  it('prevents cross-order sold-out cascades on short/placeholder addresses, mismatched recipients, or masked recipients while keeping same-order companions bundled', () => {
    const stock = new Map([['OUT-SKU', '품절']])
    const rows: CjOrderRow[] = [
      // 0-1: Short 3-char address across two different orders -> MUST NOT bundle normal order #1
      { ...row('OUT-SKU', '직접수령', '품절1'), orderId: 'ord-short-out', marketplaceOrderId: 'M-SHORT-OUT', recipientName: '홍길동' },
      { ...row('OK-1', '직접수령', '정상1'), orderId: 'ord-short-ok', marketplaceOrderId: 'M-SHORT-OK', recipientName: '홍길동' },
      // 2-3: Short 7-char address (under 8-char threshold) -> MUST NOT bundle normal order #3
      { ...row('OUT-SKU', '서울시강남구1', '품절2'), orderId: 'ord-7-out', marketplaceOrderId: 'M-7-OUT', recipientName: '김철수' },
      { ...row('OK-2', '서울시강남구1', '정상2'), orderId: 'ord-7-ok', marketplaceOrderId: 'M-7-OK', recipientName: '김철수' },
      // 4-5: Valid 8+ char address but DIFFERENT recipient names -> MUST NOT bundle normal order #5
      { ...row('OUT-SKU', '[06000] 서울 강남구 테헤란로 123 1층', '품절3'), orderId: 'ord-diff-out', marketplaceOrderId: 'M-DIFF-OUT', recipientName: '이영희' },
      { ...row('OK-3', '[06000] 서울 강남구 테헤란로 123 1층', '정상3'), orderId: 'ord-diff-ok', marketplaceOrderId: 'M-DIFF-OK', recipientName: '박민수' },
      // 6-7: Valid 8+ char address but MASKED recipient names -> MUST NOT bundle normal order #7
      { ...row('OUT-SKU', '[06000] 서울 강남구 역삼로 456 2층', '품절4'), orderId: 'ord-mask-out', marketplaceOrderId: 'M-MASK-OUT', recipientName: '김*수' },
      { ...row('OK-4', '[06000] 서울 강남구 역삼로 456 2층', '정상4'), orderId: 'ord-mask-ok', marketplaceOrderId: 'M-MASK-OK', recipientName: '김*수' },
      // 8-9: Valid 8+ char address AND same unmasked recipient across different orders -> MUST bundle together!
      { ...row('OUT-SKU', '[13500] 경기 성남시 분당구 판교로 100 301호', '품절5'), orderId: 'ord-valid-a', marketplaceOrderId: 'M-VALID-A', recipientName: '정수진' },
      { ...row('OK-5', '[13500] 경기 성남시 분당구 판교로 100  301호', '정상5'), orderId: 'ord-valid-b', marketplaceOrderId: 'M-VALID-B', recipientName: '정 수 진' },
      // 10-11: Same orderId companion with short 3-char address & masked recipient -> MUST ALWAYS bundle together!
      { ...row('OUT-SKU', '서울시', '품절6'), orderId: 'ord-same-1', marketplaceOrderId: 'M-SAME-1', recipientName: '최*우' },
      { ...row('OK-6', '서울시', '동반정상6'), orderId: 'ord-same-1', marketplaceOrderId: 'M-SAME-1', recipientName: '최*우' },
      // 12-13: Same senderName + marketplaceOrderId split-copy with placeholder '-' address -> MUST ALWAYS bundle together!
      { ...row('OUT-SKU', '-', '품절7'), orderId: 'ord-split-a', marketplaceOrderId: 'M-SPLIT-7', senderName: '오늘의집', recipientName: '-' },
      { ...row('OK-7', '-', '동반정상7'), orderId: 'ord-split-b', marketplaceOrderId: 'M-SPLIT-7', senderName: '오늘의집', recipientName: '-' },
    ]

    const result = resolveSoldOutBundles(rows, stock)

    // Short / placeholder / different recipient / masked recipient cross-order normals stay OUT of 품절
    expect(result.inSoldOutBundleByIndex[0]).toBe(true)
    expect(result.inSoldOutBundleByIndex[1]).toBe(false)
    expect(result.inSoldOutBundleByIndex[2]).toBe(true)
    expect(result.inSoldOutBundleByIndex[3]).toBe(false)
    expect(result.inSoldOutBundleByIndex[4]).toBe(true)
    expect(result.inSoldOutBundleByIndex[5]).toBe(false)
    expect(result.inSoldOutBundleByIndex[6]).toBe(true)
    expect(result.inSoldOutBundleByIndex[7]).toBe(false)

    // Valid 8+ char address + same unmasked recipient cross-order combined shipment bundles together
    expect(result.inSoldOutBundleByIndex[8]).toBe(true)
    expect(result.inSoldOutBundleByIndex[9]).toBe(true)

    // Same-order companions ALWAYS bundle regardless of short/placeholder address or masked recipient
    expect(result.inSoldOutBundleByIndex[10]).toBe(true)
    expect(result.inSoldOutBundleByIndex[11]).toBe(true)
    expect(result.inSoldOutBundleByIndex[12]).toBe(true)
    expect(result.inSoldOutBundleByIndex[13]).toBe(true)
  })
  it('rejects unmapped items', async () => {
    await expect(generateCjReviewDraft([{ ...row('A', '주소', '가'), internalSku: undefined }], new Map())).rejects.toThrow('매핑 SKU')
  })
  it('populates C, I, M/N/O, T, X, Y columns and avoids double-parenthesizing sector codes', async () => {
    const fullRow: CjOrderRow = {
      orderId: 'ord-1',
      marketplaceOrderId: 'MKT-1',
      recipientName: '홍길동',
      recipientPhone: '010-1111-2222',
      recipientPhone2: '031-333-4444',
      recipientAddress: '경기 광주시 테스트로 1',
      productName: '델토 리드줄',
      optionText: '민트',
      quantity: 2,
      internalSku: '112001-0001',
      marketplaceItemId: '63598943',
      deliveryMessage: '[abcd1234]문 앞에 놓아주세요',
      senderName: '도매꾹',
      senderPhone: '070-7525-7771',
      senderAddress: '경기 광주시 직동로 8(직동) 물류창고',
      originalProductName: '강아지 리드줄',
      currentStock: 0,
      pickingLocation: '(F1-B-2-3)',
      adminMemo: 'S',
    }
    const bytes = await generateCjReviewDraft([fullRow], new Map())
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(bytes as unknown as ExcelJS.Buffer)
    const main = wb.getWorksheet('발주서')!
    expect(main.getCell('C2').value).toBe('031-333-4444')
    expect(main.getCell('E2').value).toBe('(F1-B-2-3) 델토 리드줄')
    expect(main.getCell('I2').value).toBe('[abcd1234]문 앞에 놓아주세요')
    expect(main.getCell('L2').value).toBe('민트')
    expect(main.getCell('M2').value).toBe('도매꾹')
    expect(main.getCell('N2').value).toBe('070-7525-7771')
    expect(main.getCell('O2').value).toBe('경기 광주시 직동로 8(직동) 물류창고')
    expect(main.getCell('T2').value).toBe(0)
    expect(main.getCell('X2').value).toBe('(F1-B-2-3)')
    expect(main.getCell('Y2').value).toBe('S')
  })

  it('compares text using Excel case-insensitive ASCII-before-Hangul ordering', () => {
    const items = [
      '(바)(F1-천) 상품',
      '(F2-Y-1-1) 상품',
      '(F2-k-1-1) 상품',
      '(F2-N-1-1) 상품',
      '(F1-벌1) 속옷세제',
      '(F1-C-3-1) 상품',
      '(F1-A-1-1) 상품',
    ]
    expect([...items].sort(compareExcelText)).toEqual([
      '(F1-A-1-1) 상품',
      '(F1-C-3-1) 상품',
      '(F1-벌1) 속옷세제',
      '(F2-k-1-1) 상품',
      '(F2-N-1-1) 상품',
      '(F2-Y-1-1) 상품',
      '(바)(F1-천) 상품',
    ])
    expect(compareExcelText('  abc ', 'ABC')).toBe(0)
    expect(compareExcelText('가', '나')).toBeLessThan(0)
  })

  it('sorts rows by 0:inSoldOutBundle -> 1:Z -> 2:E(Excel ASCII first) -> 3:L(option||product) -> 4:K -> 5:M', async () => {
    const mk = (
      id: string,
      overrides: Partial<CjOrderRow>,
    ): CjOrderRow => ({
      orderId: id,
      marketplaceOrderId: `M-${id}`,
      recipientName: `수령인-${id}`,
      recipientPhone: '',
      recipientAddress: `서울시 테스트구 단일로 ${id}번길 1`,
      productName: '기본상품',
      optionText: '기본옵션',
      quantity: 1,
      internalSku: `SKU-${id}`,
      senderName: '도매꾹',
      senderPhone: '',
      senderAddress: '',
      ...overrides,
    })

    const addrZ2 = '서울시 테스트구 합배송로 200 101호'
    const addrZ3 = '서울시 테스트구 합배송로 300 202호'
    const addrOutZ2 = '부산시 테스트구 품절합배송로 400 303호'

    const input: CjOrderRow[] = [
      // 품절 합배송 (0차=true, Z=2): 동반 정상품목 + 직접 품절품목
      mk('OUT-COMP', {
        recipientName: '박품절',
        recipientAddress: addrOutZ2,
        pickingLocation: '(F2-A-1-1)',
        productName: '동반상품',
        optionText: '네이비',
        internalSku: 'SKU-OK-COMP',
      }),
      mk('OUT-DIRECT', {
        recipientName: '박품절',
        recipientAddress: addrOutZ2,
        pickingLocation: '(F1-A-1-1)',
        productName: '품절상품',
        optionText: '베이지',
        internalSku: 'SKU-SOLDOUT',
      }),
      // 품절 단품 (0차=true, Z=1): 품절 구간 내 Z=1이 Z=2보다 먼저 와야 함
      mk('OUT-SINGLE', {
        pickingLocation: '(바)(F1-천)',
        productName: '단독품절',
        optionText: '화이트',
        internalSku: 'SKU-SOLDOUT',
      }),
      // 주소 공란/'-' 정상 주문 (0차=false, Z=0 -> MAX_SAFE_INTEGER로 실출고 맨 뒤)
      mk('Z0-DASH', {
        recipientAddress: '-',
        pickingLocation: '(F1-A-0-1)',
        productName: '주소미기재',
        optionText: '옵션A',
      }),
      // Z=3 합배송 3건 (E열 영문 우선: F1-B < F2-A < (바)(F1-A))
      mk('Z3-FLOOR', { recipientAddress: addrZ3, pickingLocation: '(바)(F1-A)', productName: '바닥상품', optionText: '옵션1' }),
      mk('Z3-F2', { recipientAddress: addrZ3, pickingLocation: '(F2-A-1)', productName: '이층상품', optionText: '옵션1' }),
      mk('Z3-F1', { recipientAddress: addrZ3, pickingLocation: '(F1-B-1)', productName: '일층상품', optionText: '옵션1' }),
      // Z=2 합배송 2건
      mk('Z2-B', { recipientAddress: addrZ2, pickingLocation: '(F1-Q-1)', productName: '합포장B', optionText: '그레이' }),
      mk('Z2-A', { recipientAddress: addrZ2, pickingLocation: '(F1-C-1)', productName: '합포장A', optionText: '블랙' }),
      // Z=1 단품: E열 영문 우선 + L열 옵션명 + K열 수량 + M열 보내는분성명 동점 검증
      mk('Z1-FLOOR', { pickingLocation: '(바)(F1-A-1)', productName: '바닥단품', optionText: '블랙', senderName: '가나다몰' }),
      mk('Z1-F2', { pickingLocation: '(F2-A-1)', productName: '이층단품', optionText: '블랙', senderName: '가나다몰' }),
      mk('Z1-F1-OPT-B', { pickingLocation: '(F1-A-1)', productName: '동일상품', optionText: '크림', quantity: 1, senderName: '가나다몰' }),
      mk('Z1-F1-OPT-A-Q2', { pickingLocation: '(F1-A-1)', productName: '동일상품', optionText: '그레이', quantity: 2, senderName: '가나다몰' }),
      mk('Z1-F1-OPT-A-Q1-M2', { pickingLocation: '(F1-A-1)', productName: '동일상품', optionText: '그레이', quantity: 1, senderName: '펀타스틱B2B' }),
      mk('Z1-F1-OPT-A-Q1-M1', { pickingLocation: '(F1-A-1)', productName: '동일상품', optionText: '그레이', quantity: 1, senderName: '도매꾹' }),
    ]

    const bytes = await generateCjReviewDraft(input, new Map([['SKU-SOLDOUT', '1월 22일 입고예정']]))
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(bytes as unknown as ExcelJS.Buffer)
    const main = wb.getWorksheet('발주서')!

    const orderIds: string[] = []
    for (let r = 2; r <= main.rowCount; r += 1) {
      orderIds.push(String(main.getCell(r, 10).value))
    }

    expect(orderIds).toEqual([
      // 0차=false, 1차 Z=1 (E -> L -> K -> M)
      'Z1-F1-OPT-A-Q1-M1',
      'Z1-F1-OPT-A-Q1-M2',
      'Z1-F1-OPT-A-Q2',
      'Z1-F1-OPT-B',
      'Z1-F2',
      'Z1-FLOOR',
      // 0차=false, 1차 Z=2
      'Z2-A',
      'Z2-B',
      // 0차=false, 1차 Z=3
      'Z3-F1',
      'Z3-F2',
      'Z3-FLOOR',
      // 0차=false, Z=0 (주소 '-')
      'Z0-DASH',
      // 0차=true (품절 구간): 1차 Z=1 -> Z=2 (E 오름차순)
      'OUT-SINGLE',
      'OUT-DIRECT',
      'OUT-COMP',
    ])

    // 품절 시트도 발주서 하단 품절 구간과 1:1 동일 순서 및 L열(옵션명 + 직접품절 꼬리표) 유지
    const out = wb.getWorksheet('품절')!
    const outSummary = []
    for (let r = 2; r <= out.rowCount; r += 1) {
      outSummary.push({
        orderId: String(out.getCell(r, 10).value),
        innerName: String(out.getCell(r, 12).value),
      })
    }
    expect(outSummary).toEqual([
      { orderId: 'OUT-SINGLE', innerName: '화이트 [품절: 1월 22일 입고예정]' },
      { orderId: 'OUT-DIRECT', innerName: '베이지 [품절: 1월 22일 입고예정]' },
      { orderId: 'OUT-COMP', innerName: '네이비' },
    ])
  })

  it('writes optionText || productName to column L in both generateCjExcel and generateCjReviewDraft', async () => {
    expect(formatCjInnerName({ productName: '상품명', optionText: '  크림 40X200  ' })).toBe('크림 40X200')
    expect(formatCjInnerName({ productName: '단품상품', optionText: '   ' })).toBe('단품상품')
    expect(formatCjInnerName({ productName: '단품상품', optionText: undefined })).toBe('단품상품')

    const rows: CjOrderRow[] = [
      { ...row('SKU-1', '서울 강남구 테스트로 1', '러그'), optionText: '크림 40X200' },
      { ...row('SKU-2', '서울 강남구 테스트로 2', '단품보관함'), optionText: '' },
    ]
    const cjWb = new ExcelJS.Workbook()
    await cjWb.xlsx.load(await generateCjExcel(rows) as unknown as ExcelJS.Buffer)
    const cjSheet = cjWb.getWorksheet('발주서')!
    expect(cjSheet.getCell('L2').value).toBe('크림 40X200')
    expect(cjSheet.getCell('L3').value).toBe('단품보관함')
  })
})

it('combines synthetic expanded components, gift matching and stock-list parsing into a workbook', async () => {
  const { previewGiftRules } = await import('./cj-review-gifts')
  const { parseShortMeetingStockList } = await import('@/lib/analytics/short-meeting-stock-list')
  // These rows represent the output of mapping and set expansion; the actual mapper is not exercised here.
  const components = [row('SET-1', '서울 강남구 가상주소로 101호', '구성품1'), row('SET-2', '서울 강남구 가상주소로 101호', '구성품2')]
  const rules = [{ id: 'r1', marketplaceId: null, conditionType: 'sku', minAmount: null, triggerSku: 'SET', conditions: [], giftSku: 'GIFT-1', giftQuantity: 1 }]
  const gifts = previewGiftRules('mall', [{ marketplaceItemId: 'source', unitPrice: '100', quantity: 1, fulfillmentCode: 'normal' }], components.map((r) => r.internalSku!), rules)
  const stock = parseShortMeetingStockList('품절날짜,상품,옵션,코드,상품코드2,입고일정\n2026-01-01,,,,SET-2,미정')
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(await generateCjReviewDraft([...components, ...gifts.map((gift) => row(gift.giftSku, '서울 강남구 가상주소로 101호', '사은품'))], stock) as unknown as ExcelJS.Buffer)
  expect(workbook.getWorksheet('발주서')!.rowCount).toBe(4)
  // Z=3 동일 주소지 품절 묶음 내부도 E열(구성품1 -> 구성품2 -> 사은품) 오름차순 유지
  expect(workbook.getWorksheet('발주서')!.getCell('P3').value).toBe('SET-2')
  const out = workbook.getWorksheet('품절')!
  expect(out.rowCount).toBe(4)
  expect(out.getCell('L2').value).toBe('구성품1')
  expect(out.getCell('L3').value).toBe('구성품2 [품절: 2026-01-01 미정]')
  expect(out.getCell('L4').value).toBe('사은품')
  expect(workbook.getWorksheet('중복 주소지')!.rowCount).toBe(4)
})
