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
    manufacturersRenewalWindowCount: 1,
    manufacturersAlertCount: 1,
    urgentManufacturers: [
      {
        manufacturerCode: 'CN000013686',
        manufacturerNameEn: 'HUBEI SPORTMAN CUP&POT MANUFACTUERING CO.,LTD',
        expiresAt: '2027-03-05',
        daysRemaining: 64,
        status: '만료임박(90일내)',
        linkedSkuCount: 2,
        notes: '기존 엑셀 2030년 오기재 정정 · 즉시 연장 신청 필수',
      },
      {
        manufacturerCode: 'CN000021299',
        manufacturerNameEn: 'RUIAN YUQI CRAFT GIFT FACTORY',
        expiresAt: '2027-05-18',
        daysRemaining: 138,
        status: '갱신예정(180일내)',
        linkedSkuCount: 99,
        notes: '180일 전 갱신기간 진입',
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
      expiresAt: '2027-03-05',
      daysRemaining: 64,
      status: '만료임박(90일내)',
      totalDeclarations: 120,
      declarations2026: 13,
      linkedSkuCount: 2,
      notes: '즉시 식약처 유효기간 연장 신청 필수',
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
      status: '갱신예정(180일내)',
      totalDeclarations: 1183,
      declarations2026: 390,
      linkedSkuCount: 99,
      notes: '180일 전 갱신기간 진입',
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
      manufacturerStatus: '갱신예정(180일내)',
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
      manufacturerExpiresAt: '2027-03-05',
      manufacturerDaysRemaining: 64,
      manufacturerStatus: '만료임박(90일내)',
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

describe('QuarantineDashboard & QuarantineAlertMiniBanner', () => {
  it('renders top 4 traffic-light alert banners, supports one-click jump, all 4 tabs, and +5y modal live preview', () => {
    render(<QuarantineDashboard initialData={sampleData} canEdit />)

    // Top alert banner center with CN000013686 D-64 & CN000021299 D-138
    const alertCenter = screen.getByRole('region', { name: '긴급 연장 · 특이건 알람 배너 센터' })
    expect(within(alertCenter).getByText('긴급 연장 · 특이건 알람 배너 센터')).toBeInTheDocument()
    expect(within(alertCenter).getByText(/CN000013686/)).toBeInTheDocument()
    expect(within(alertCenter).getByText('D-64')).toBeInTheDocument()
    expect(within(alertCenter).getByText(/CN000021299/)).toBeInTheDocument()
    expect(within(alertCenter).getByText('D-138')).toBeInTheDocument()

    // Photo note callout visible on Tab 1
    expect(screen.getAllByText(/사진 상 커버 및 케이크칼 빼고 촬영 필수/).length).toBeGreaterThanOrEqual(1)

    // Click Card 3 (Photo note alert) -> filters to only SKU with photo notes
    fireEvent.click(screen.getByRole('button', { name: /촬영 · 통관 특이사항 주의 SKU/ }))
    expect(screen.getByText('102325-0001')).toBeInTheDocument()
    expect(screen.queryByText('110344-0001')).not.toBeInTheDocument()

    // Click Card 4 (Random +5y alert) -> jumps to Tab 2 with random-only filter
    fireEvent.click(screen.getByRole('button', { name: /무작위 \+5년 자동 연장 완료/ }))
    expect(screen.getAllByText('202200067353').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('흰색 PP · 반투명 PP')).toBeInTheDocument()
    expect(screen.queryByText('202200099999')).not.toBeInTheDocument()

    // Open New Certification modal & verify real-time +5y auto preview
    fireEvent.click(screen.getByRole('button', { name: /신규 정밀\/무작위 인증 등록/ }))
    const approvedInput = screen.getByLabelText(/최초 정밀 판정일/)
    const randomInput = screen.getByLabelText(/무작위 적합 판정일/)
    fireEvent.change(approvedInput, { target: { value: '2021-12-31' } })
    fireEvent.change(randomInput, { target: { value: '2026-12-31' } })
    const preview = screen.getByTestId('cert-5y-preview')
    expect(preview).toHaveTextContent('2026-12-31')
    expect(preview).toHaveTextContent('2031-12-31')
    expect(preview).toHaveTextContent('무작위 표본검사 +5년 자동 연장 적용됨!')
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))

    // Click Card 1 (Urgent manufacturers) -> jumps to Tab 3
    fireEvent.click(screen.getByRole('button', { name: /긴급 — 해외제조업소 연장 필수/ }))
    expect(
      screen.getByRole('heading', { name: 'HUBEI SPORTMAN CUP&POT MANUFACTUERING CO.,LTD' }),
    ).toBeInTheDocument()

    // Switch to Tab 4 (Prohibited & UNI-PASS)
    fireEvent.click(screen.getByRole('tab', { name: /식물검역·KC 요건이력 & 입고금지 품목/ }))
    expect(screen.getByText('올레오 텀블러')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /유니패스 식물검역 · KC · 전파/ }))
    expect(screen.getByText('오헨 압축형 작물 수세미')).toBeInTheDocument()
  })

  it('renders QuarantineAlertMiniBanner for urgent alerts and safely handles empty/null states', () => {
    const { rerender } = render(<QuarantineAlertMiniBanner summary={sampleData.summary} />)
    expect(screen.getByText(/검역·인증 긴급 알람:/)).toBeInTheDocument()
    expect(screen.getByText(/CN000013686 D-64/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /검역·인증 관리 열기/ })).toHaveAttribute(
      'href',
      '/purchasing/quarantine',
    )

    // Empty summary (0 rows)
    rerender(
      <QuarantineAlertMiniBanner
        summary={{
          ...sampleData.summary,
          manufacturersTotal: 0,
          certificationsTotal: 0,
          skuMappingsTotal: 0,
          prohibitedItemsTotal: 0,
          nonMfdsUnipassTotal: 0,
          manufacturersAlertCount: 0,
          skuAttentionRequiredCount: 0,
          skuSpecialPhotoNoteCount: 0,
          urgentManufacturers: [],
        }}
      />,
    )
    expect(screen.getByText(/등록된 검역·인증 데이터가 없습니다/)).toBeInTheDocument()

    // Null fallback (before DB migration or fetch failure)
    rerender(<QuarantineAlertMiniBanner summary={null} />)
    expect(screen.getByRole('link', { name: /검역·인증 관리 열기/ })).toBeInTheDocument()
  })
})
