import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { QuarantineDashboard } from './quarantine-dashboard'
import { QuarantineAlertMiniBanner } from '../import-documents/quarantine-alert-mini-banner'
import type { QuarantineOverviewData } from '@/lib/purchasing/quarantine-types'

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

const sampleData: QuarantineOverviewData = {
  summary: {
    asOfDateKst: '2026-12-31',
    manufacturersTotal: 2,
    manufacturersExpiredCount: 0,
    manufacturersExpiringSoonCount: 1,
    manufacturersRenewalWindowCount: 0,
    manufacturersAlertCount: 1,
    urgentManufacturers: [
      {
        manufacturerCode: 'CN000013686',
        manufacturerNameEn: 'HUBEI SPORTMAN CUP&POT MANUFACTUERING CO.,LTD',
        expiresAt: '2027-01-19',
        daysRemaining: 19,
        status: '갱신필요(30일내)',
        linkedSkuCount: 2,
        notes: '1월 19일 이전 즉시 연장 신청 필수',
      },
    ],
    certificationsTotal: 2,
    certificationsExpiredCount: 0,
    certificationsExpiringSoonCount: 1,
    certificationsRenewalWindowCount: 0,
    certificationsAlertCount: 1,
    randomExtendedCertCount: 1,
    skuMappingsTotal: 2,
    uniqueSkuCount: 2,
    multiPartSkuCount: 0,
    skuValidCount: 1,
    skuExpiringSoonCount: 1,
    skuCertExpiredCount: 0,
    skuMissingCertCount: 0,
    skuManufacturerExpiredCount: 0,
    skuAttentionRequiredCount: 1,
    skuPlantCount: 0,
    skuKcCount: 0,
    skuDiscontinuedCount: 0,
    skuRandomExtendedCount: 1,
    skuSpecialPhotoNoteCount: 1,
    prohibitedItemsTotal: 1,
    nonMfdsUnipassTotal: 1,
  },
  manufacturers: [
    {
      id: 'mfr-1',
      manufacturerCode: 'CN000013686',
      manufacturerNameEn: 'HUBEI SPORTMAN CUP&POT MANUFACTUERING CO.,LTD',
      country: '중국 (CN)',
      category: '스테인리스 텀블러/보온병',
      firstRegisteredAt: '2021-03-02',
      lastRenewedAt: '2025-01-14',
      latestCivilAppNo: '202500005098',
      expiresAt: '2027-01-19',
      daysRemaining: 19,
      status: '갱신필요(30일내)',
      totalDeclarations: 120,
      declarations2026: 13,
      linkedSkuCount: 2,
      notes: '1월 19일 이전 즉시 연장 신청 필수',
      updatedAt: '2026-12-31T00:00:00.000Z',
    },
    {
      id: 'mfr-2',
      manufacturerCode: 'CN000021299',
      manufacturerNameEn: 'RUIAN YUQI CRAFT GIFT FACTORY',
      country: '중국 (CN)',
      category: '주방용품 종합',
      firstRegisteredAt: '2019-06-11',
      lastRenewedAt: '2025-04-30',
      latestCivilAppNo: '202500046480',
      expiresAt: '2027-05-18',
      daysRemaining: 138,
      status: '유효',
      totalDeclarations: 1183,
      declarations2026: 390,
      linkedSkuCount: 99,
      notes: '정상 유효',
      updatedAt: '2026-12-31T00:00:00.000Z',
    },
  ],
  certifications: [
    {
      id: 'cert-1',
      receiptNo: '202200067353',
      approvalNo: '2CA2022100067353',
      inspectionType: '정밀',
      manufacturerCode: 'CN000021299',
      manufacturerNameEn: 'RUIAN YUQI CRAFT GIFT FACTORY',
      productNameEn: 'PP CONTAINER',
      productNameKo: 'PP 보관통',
      materialColorGroup: '흰색 PP · 반투명 PP',
      hskCode: '3924100000',
      netWeightKg: 120,
      is100kgQualified: true,
      receiptDate: '2022-02-01',
      approvedAt: '2022-02-11',
      initialExpiresAt: '2027-02-11',
      randomInspectionRcno: '202600870763',
      randomApprovedAt: '2026-12-16',
      allRandomHits: ['202600870763'],
      effectiveExpiresAt: '2031-12-16',
      daysRemaining: 1811,
      status: '유효',
      isExtendedByRandom: true,
      customsReuseCount: 45,
      lastUsedAt: '2026-12-16',
      linkedSkuCount: 37,
      linkedSkus: ['110344-0001'],
      notes: '무작위표본 적합 +5년 연장',
      updatedAt: '2026-12-31T00:00:00.000Z',
    },
    {
      id: 'cert-2',
      receiptNo: '202200099999',
      approvalNo: null,
      inspectionType: '정밀',
      manufacturerCode: 'CN000013686',
      manufacturerNameEn: 'HUBEI SPORTMAN CUP&POT MANUFACTUERING CO.,LTD',
      productNameEn: 'TUMBLER',
      productNameKo: '텀블러',
      materialColorGroup: '스테인리스',
      hskCode: '9617000000',
      netWeightKg: 50,
      is100kgQualified: false,
      receiptDate: '2022-02-01',
      approvedAt: '2022-02-15',
      initialExpiresAt: '2027-02-15',
      randomInspectionRcno: null,
      randomApprovedAt: null,
      allRandomHits: [],
      effectiveExpiresAt: '2027-02-15',
      daysRemaining: 46,
      status: '만료임박(90일내)',
      isExtendedByRandom: false,
      customsReuseCount: 3,
      lastUsedAt: '2026-08-01',
      linkedSkuCount: 1,
      linkedSkus: ['102325-0001'],
      notes: null,
      updatedAt: '2026-12-31T00:00:00.000Z',
    },
  ],
  skuMappings: [
    {
      id: 'sku-1',
      productId: null,
      sourceSheet: '제품별 검역 정보',
      rowNo: 10,
      sku: '110344-0001',
      productName: '베비오 조미료 보관통',
      optionSpec: '오일통',
      quarantineType: '식품검역(기구·용기)',
      rawTargetFlag: '검역',
      materials: 'PP',
      colors: '흰색',
      manufacturerCode: 'CN000021299',
      manufacturerNameEn: 'RUIAN YUQI CRAFT GIFT FACTORY',
      manufacturerExpiresAt: '2027-05-18',
      manufacturerDaysRemaining: 138,
      manufacturerStatus: '유효',
      certReceiptNos: ['202200067353'],
      partCertifications: [
        {
          receiptNo: '202200067353',
          materialColor: '흰색 PP',
          approvedAt: '2022-02-11',
          randomRcno: '202600870763',
          expiresAt: '2031-12-16',
          status: '유효',
          is100kg: true,
          isExtendedByRandom: true,
        },
      ],
      earliestCertExpiresAt: '2031-12-16',
      earliestCertDaysRemaining: 1811,
      hasRandomExtension: true,
      legacy100kgText: null,
      legacyExpiryText: null,
      customsPhotoAndSpecialNotes: null,
      hasSpecialPhotoNote: false,
      isDiscontinued: false,
      overallClearanceStatus: '통관가능(유효)',
      updatedAt: '2026-12-31T00:00:00.000Z',
    },
    {
      id: 'sku-2',
      productId: null,
      sourceSheet: '제품별 검역 정보',
      rowNo: 11,
      sku: '102325-0001',
      productName: '케이크 스탠드 세트',
      optionSpec: '화이트',
      quarantineType: '식품검역(기구·용기)',
      rawTargetFlag: '검역',
      materials: '도자기제',
      colors: '화이트',
      manufacturerCode: 'CN000013686',
      manufacturerNameEn: 'HUBEI SPORTMAN CUP&POT MANUFACTUERING CO.,LTD',
      manufacturerExpiresAt: '2027-01-19',
      manufacturerDaysRemaining: 19,
      manufacturerStatus: '갱신필요(30일내)',
      certReceiptNos: ['202200099999'],
      partCertifications: [
        {
          receiptNo: '202200099999',
          materialColor: '스테인리스',
          approvedAt: '2022-02-15',
          randomRcno: null,
          expiresAt: '2027-02-15',
          status: '만료임박(90일내)',
          is100kg: false,
          isExtendedByRandom: false,
        },
      ],
      earliestCertExpiresAt: '2027-02-15',
      earliestCertDaysRemaining: 46,
      hasRandomExtension: false,
      legacy100kgText: null,
      legacyExpiryText: null,
      customsPhotoAndSpecialNotes: '사진 상 커버 및 케이크칼 빼고 촬영 필수 (도자기제로만 신고)',
      hasSpecialPhotoNote: true,
      isDiscontinued: false,
      overallClearanceStatus: '만료임박(90일내갱신)',
      updatedAt: '2026-12-31T00:00:00.000Z',
    },
  ],
  prohibitedItems: [
    {
      id: 'proh-1',
      lineNo: 1,
      sku: '100531-0001',
      productName: '올레오 텀블러',
      optionSpec: '그레이',
      quarantineFlag: '검역',
      banReason: '내역 없음',
      materials: '고무제,pp',
      decision: '진행안함',
      statusNote: '단종',
      updatedAt: '2026-12-31T00:00:00.000Z',
    },
  ],
  nonMfdsUnipassCerts: [
    {
      id: 'uni-1',
      reqRqstDt: '2026-12-30',
      prcsDttm: '2026-12-31 09:59:39',
      orgCd: '107',
      orgNm: '농림축산검역본부(식물)',
      formNm: '식물검역대상물품 수입신고 및 검역신청서',
      reqRqstNo: '6T45326000ONC',
      acapNo: '26059625',
      apreNo: '2026064199',
      hsk: '26230926',
      prnm: '오헨 압축형 작물 수세미',
      blNo: 'HSLI024365100086-WHSSJ3651E1228L',
      status: '통관완료',
      factory: '',
      updatedAt: '2026-12-31T00:00:00.000Z',
    },
  ],
}

describe('QuarantineDashboard (Material -> Color -> Product 3-stage UI) & 30-day rule', () => {
  it('removes legacy top alert banner center, opens on Tab ① Material-Color tree, supports 3-stage drilldown, detail sheet, and all 5 tabs', () => {
    render(<QuarantineDashboard initialData={sampleData} canEdit />)

    // Legacy 4-card top alert banner center MUST be completely removed
    expect(screen.queryByRole('region', { name: '긴급 연장 · 특이건 알람 배너 센터' })).not.toBeInTheDocument()
    expect(screen.queryByText('긴급 연장 · 특이건 알람 배너 센터')).not.toBeInTheDocument()

    // Slim 30-day renewal badge appears ONLY for <=30d manufacturer (CN000013686 D-19), NOT D-138 RUIAN
    const slimBadge = screen.getByTestId('mfr-30d-slim-badge')
    expect(slimBadge).toHaveTextContent(/해외제조업소 30일내 갱신 1건/)
    expect(slimBadge).toHaveTextContent(/HUBEI SPORTMAN/)
    expect(slimBadge).toHaveTextContent(/D-19/)
    expect(slimBadge).not.toHaveTextContent(/RUIAN/)

    // Default active tab = ① 재질 · 색상별 인증제품
    expect(screen.getByRole('tab', { name: /재질 · 색상별 인증제품/ })).toHaveAttribute('aria-selected', 'true')

    // Stage 1: Click PP material card -> Stage 2 color swatches -> Stage 3 certs & products
    fireEvent.click(screen.getByTestId('material-card-pp'))
    expect(screen.getByTestId('color-chip-white')).toBeInTheDocument()
    expect(screen.getByTestId('color-chip-translucent')).toBeInTheDocument()

    // Click White color swatch -> filters Stage 3 to White PP room
    fireEvent.click(screen.getByTestId('color-chip-white'))
    const whiteSection = screen.getByTestId('color-section-white')
    expect(within(whiteSection).getAllByText('202200067353').length).toBeGreaterThanOrEqual(2)
    expect(within(whiteSection).getByText(/무작위 \+5년 연장/)).toBeInTheDocument()
    expect(within(whiteSection).getByText('110344-0001')).toBeInTheDocument()
    expect(within(whiteSection).getByText('베비오 조미료 보관통')).toBeInTheDocument()
    expect(screen.queryByTestId('color-section-translucent')).not.toBeInTheDocument()

    // Switch to Ceramic material card -> verify lossless photo note & open responsive detail sheet
    fireEvent.click(screen.getByTestId('material-card-ceramic'))
    expect(screen.getByText(/사진 상 커버 및 케이크칼 빼고 촬영 필수/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '102325-0001 상세 보기' }))
    const detailSheet = screen.getByTestId('sku-detail-sheet')
    expect(within(detailSheet).getByText('케이크 스탠드 세트')).toBeInTheDocument()
    expect(within(detailSheet).getByText(/사진 상 커버 및 케이크칼 빼고 촬영 필수/)).toBeInTheDocument()
    fireEvent.click(within(detailSheet).getByRole('button', { name: /목록으로/ }))
    expect(screen.queryByTestId('sku-detail-sheet')).not.toBeInTheDocument()

    // Tab ②: Overseas Manufacturers (strict 30-day display: RUIAN YUQI D-138 = 정상(유효), HUBEI D-19 = 갱신 필요 (D-19))
    fireEvent.click(screen.getByRole('tab', { name: /해외제조업소 기한관리/ }))
    expect(screen.getByRole('heading', { name: 'HUBEI SPORTMAN CUP&POT MANUFACTUERING CO.,LTD' })).toBeInTheDocument()
    expect(screen.getByText('갱신 필요 (D-19)')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'RUIAN YUQI CRAFT GIFT FACTORY' })).toBeInTheDocument()
    expect(screen.getAllByText('정상(유효)').length).toBeGreaterThanOrEqual(1)

    // Tab ③: All Certifications & SKUs (+5y modal live preview preserved 100%)
    fireEvent.click(screen.getByRole('tab', { name: /전체 인증서 · SKU 통합검색/ }))
    fireEvent.click(screen.getByRole('button', { name: /신규 정밀\/무작위 인증 등록/ }))
    fireEvent.change(screen.getByLabelText(/최초 정밀 판정일/), { target: { value: '2021-12-31' } })
    fireEvent.change(screen.getByLabelText(/무작위 적합 판정일/), { target: { value: '2026-12-31' } })
    const preview = screen.getByTestId('cert-5y-preview')
    expect(preview).toHaveTextContent('2031-12-31')
    expect(preview).toHaveTextContent('무작위 표본검사 +5년 자동 연장 적용됨!')
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))

    // Tab ④: Prohibited Items
    fireEvent.click(screen.getByRole('tab', { name: /입고금지 · 단종 품목/ }))
    expect(screen.getByText('올레오 텀블러')).toBeInTheDocument()

    // Tab ⑤: UNI-PASS Plant / KC / Radio
    fireEvent.click(screen.getByRole('tab', { name: /식물검역 · KC · 전파 이력/ }))
    expect(screen.getByText('오헨 압축형 작물 수세미')).toBeInTheDocument()
  })

  it('hides the slim top renewal badge completely when zero manufacturers expire within 30 days', () => {
    const no30dData: QuarantineOverviewData = {
      ...sampleData,
      summary: {
        ...sampleData.summary,
        manufacturersExpiringSoonCount: 0,
        manufacturersAlertCount: 0,
        urgentManufacturers: [],
      },
      manufacturers: [sampleData.manufacturers[1]], // Only RUIAN YUQI (D-138, 유효)
    }

    render(<QuarantineDashboard initialData={no30dData} canEdit={false} />)
    expect(screen.queryByTestId('mfr-30d-slim-badge')).not.toBeInTheDocument()
  })

  it('renders QuarantineAlertMiniBanner only for <=30d renewal manufacturers with no cross-menu jump link', () => {
    const { rerender, container } = render(<QuarantineAlertMiniBanner summary={sampleData.summary} />)
    expect(screen.getByText(/해외제조업소 30일내 갱신 1건:/)).toBeInTheDocument()
    expect(screen.getByText(/CN000013686/)).toBeInTheDocument()
    expect(screen.getByText(/D-19/)).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()

    // No 30-day renewal manufacturer (only D-138 / non-urgent) -> renders nothing (zero noise)
    rerender(
      <QuarantineAlertMiniBanner
        summary={{
          ...sampleData.summary,
          manufacturersExpiringSoonCount: 0,
          urgentManufacturers: [
            {
              manufacturerCode: 'CN000021299',
              manufacturerNameEn: 'RUIAN YUQI CRAFT GIFT FACTORY',
              expiresAt: '2027-05-18',
              daysRemaining: 138,
              status: '유효',
              linkedSkuCount: 99,
              notes: null,
            },
          ],
        }}
      />,
    )
    expect(container.firstChild).toBeNull()

    // Null fallback -> renders nothing
    rerender(<QuarantineAlertMiniBanner summary={null} />)
    expect(container.firstChild).toBeNull()
  })
})
