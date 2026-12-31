'use client'

import { useMemo, useState } from 'react'
import {
  Building2,
  Camera,
  Layers,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
  Sparkles,
  Sprout,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  addYearsYmd,
  computeCertificationDates,
  computeManufacturerExpiryStatus,
  formatDDay,
  isAttentionRequiredClearanceStatus,
  isManufacturerRenewalDue,
  type QuarantineCertificationView,
  type QuarantineManufacturerView,
  type QuarantineOverviewData,
  type QuarantineSkuMappingView,
} from '@/lib/purchasing/quarantine-types'
import { buildQuarantineMaterialTree } from '@/lib/purchasing/quarantine-material-tree'
import { MaterialColorExplorer } from './material-color-explorer'

type MainTab = 'material_tree' | 'manufacturers' | 'all_records' | 'prohibited' | 'unipass'
type AllRecordsSubTab = 'certifications' | 'sku'
type SkuQuickFilter =
  | 'all'
  | 'attention'
  | 'photo_notes'
  | 'valid'
  | 'random_extended'
  | 'expiring_soon'
  | 'cert_expired'
  | 'missing_cert'
  | 'mfr_expired'
  | 'plant'
  | 'kc'
  | 'discontinued'

type MfrFilter = 'all' | 'renewal30d' | 'expired' | 'valid' | 'shared'

interface QuarantineDashboardProps {
  initialData: QuarantineOverviewData
  canEdit: boolean
}

function getStatusBadgeClasses(status: string | null | undefined): string {
  switch (status) {
    case '통관가능(유효)':
    case '유효':
    case '정상(유효)':
      return 'border-emerald-200 bg-emerald-50 text-emerald-800'
    case '갱신필요(30일내)':
    case '만료':
    case '실적만료(신규정밀필요)':
    case '제조업소만료(수입불가)':
      return 'border-red-300 bg-red-50 text-red-800'
    case '만료임박(90일내)':
    case '만료임박(90일내갱신)':
      return 'border-orange-300 bg-orange-50 text-orange-900'
    case '갱신예정(180일내)':
      return 'border-amber-300 bg-amber-50 text-amber-900'
    case '실적번호미기재(확인필요)':
    case '확인필요':
      return 'border-amber-300 bg-yellow-50 text-amber-900'
    case '식물검역':
      return 'border-teal-200 bg-teal-50 text-teal-800'
    case 'KC인증/안전확인':
      return 'border-sky-200 bg-sky-50 text-sky-800'
    case '공유코드(통관정상)':
      return 'border-indigo-200 bg-indigo-50 text-indigo-800'
    case '단종':
      return 'border-slate-300 bg-slate-100 text-slate-600'
    default:
      return 'border-slate-200 bg-slate-50 text-slate-700'
  }
}

function getCertDDayBadgeClasses(daysRemaining: number | null | undefined): string {
  if (daysRemaining === null || daysRemaining === undefined) {
    return 'bg-slate-100 text-slate-600'
  }
  if (daysRemaining < 0) return 'bg-red-600 text-white'
  if (daysRemaining <= 90) return 'bg-orange-500 text-white'
  if (daysRemaining <= 180) return 'bg-amber-500 text-white'
  return 'bg-emerald-600 text-white'
}

function getMfrDDayBadgeClasses(daysRemaining: number | null | undefined): string {
  if (daysRemaining === null || daysRemaining === undefined) {
    return 'bg-slate-100 text-slate-600'
  }
  if (daysRemaining < 0) return 'bg-red-600 text-white'
  if (daysRemaining <= 30) return 'bg-red-500 text-white'
  return 'bg-emerald-600 text-white'
}

function formatManufacturerStatusLabel(mfr: Pick<QuarantineManufacturerView, 'status' | 'daysRemaining'>): string {
  if (mfr.status === '유효') return '정상(유효)'
  if (isManufacturerRenewalDue(mfr.status, mfr.daysRemaining)) {
    return `갱신 필요 (${formatDDay(mfr.daysRemaining)})`
  }
  return mfr.status
}

export function QuarantineDashboard({ initialData, canEdit }: QuarantineDashboardProps) {
  const [data, setData] = useState<QuarantineOverviewData>(initialData)
  const [refreshing, setRefreshing] = useState(false)

  // Main 5 tabs (default: ① 재질 · 색상별 인증제품)
  const [activeTab, setActiveTab] = useState<MainTab>('material_tree')

  // Tab ② (Manufacturers)
  const [mfrSearch, setMfrSearch] = useState('')
  const [mfrFilter, setMfrFilter] = useState<MfrFilter>('all')

  // Tab ③ (All Records: Certifications + SKU search)
  const [allRecordsSub, setAllRecordsSub] = useState<AllRecordsSubTab>('certifications')
  const [certSearch, setCertSearch] = useState('')
  const [certStatusFilter, setCertStatusFilter] = useState<string>('all')
  const [certTypeFilter, setCertTypeFilter] = useState<string>('all')
  const [certRandomOnly, setCertRandomOnly] = useState(false)

  const [skuSearch, setSkuSearch] = useState('')
  const [skuFilter, setSkuFilter] = useState<SkuQuickFilter>('all')
  const [skuMfrCodeFilter, setSkuMfrCodeFilter] = useState<string>('')
  const [skuVisibleLimit, setSkuVisibleLimit] = useState(60)

  // Tab ④ (Prohibited) & Tab ⑤ (UNI-PASS)
  const [prohibitedSearch, setProhibitedSearch] = useState('')
  const [unipassSearch, setUnipassSearch] = useState('')
  const [unipassOrgFilter, setUnipassOrgFilter] = useState<string>('all')

  // Modals (preserved 100%)
  const [certModalOpen, setCertModalOpen] = useState(false)
  const [certForm, setCertForm] = useState<{
    id?: string
    receiptNo: string
    approvalNo: string
    inspectionType: string
    manufacturerCode: string
    manufacturerNameEn: string
    materialColorGroup: string
    productNameEn: string
    hskCode: string
    is100kgQualified: boolean
    approvedAt: string
    randomInspectionRcno: string
    randomApprovedAt: string
    notes: string
  }>({
    receiptNo: '',
    approvalNo: '',
    inspectionType: '정밀',
    manufacturerCode: '',
    manufacturerNameEn: '',
    materialColorGroup: '',
    productNameEn: '',
    hskCode: '',
    is100kgQualified: false,
    approvedAt: '',
    randomInspectionRcno: '',
    randomApprovedAt: '',
    notes: '',
  })
  const [certSaving, setCertSaving] = useState(false)

  const [mfrModalOpen, setMfrModalOpen] = useState(false)
  const [mfrForm, setMfrForm] = useState<{
    id?: string
    manufacturerCode: string
    manufacturerNameEn: string
    country: string
    category: string
    firstRegisteredAt: string
    lastRenewedAt: string
    latestCivilAppNo: string
    expiresAt: string
    status: string
    notes: string
  }>({
    manufacturerCode: '',
    manufacturerNameEn: '',
    country: '중국 (CN)',
    category: '',
    firstRegisteredAt: '',
    lastRenewedAt: '',
    latestCivilAppNo: '',
    expiresAt: '',
    status: '유효',
    notes: '',
  })
  const [mfrSaving, setMfrSaving] = useState(false)

  const [skuModalOpen, setSkuModalOpen] = useState(false)
  const [skuForm, setSkuForm] = useState<{
    id?: string
    sku: string
    productName: string
    optionSpec: string
    quarantineType: string
    materials: string
    colors: string
    manufacturerCode: string
    certReceiptNosText: string
    customsPhotoAndSpecialNotes: string
    isDiscontinued: boolean
  }>({
    sku: '',
    productName: '',
    optionSpec: '',
    quarantineType: '식품검역(기구·용기)',
    materials: '',
    colors: '',
    manufacturerCode: '',
    certReceiptNosText: '',
    customsPhotoAndSpecialNotes: '',
    isDiscontinued: false,
  })
  const [skuSaving, setSkuSaving] = useState(false)

  const { summary } = data

  // Build 3-stage [Material -> Color -> Certs & SKUs] hierarchy
  const materialTree = useMemo(
    () =>
      buildQuarantineMaterialTree({
        manufacturers: data.manufacturers,
        certifications: data.certifications,
        skuMappings: data.skuMappings,
      }),
    [data.manufacturers, data.certifications, data.skuMappings],
  )

  // Strictly 30-day renewal manufacturers (0 <= daysRemaining <= 30)
  const renewal30dManufacturers = useMemo(
    () =>
      data.manufacturers
        .filter((m) => isManufacturerRenewalDue(m.status, m.daysRemaining))
        .sort((a, b) => (a.daysRemaining ?? 999) - (b.daysRemaining ?? 999)),
    [data.manufacturers],
  )

  const expiredManufacturersCount = useMemo(
    () => data.manufacturers.filter((m) => m.status === '만료').length,
    [data.manufacturers],
  )
  const validManufacturersCount = useMemo(
    () => data.manufacturers.filter((m) => m.status === '유효').length,
    [data.manufacturers],
  )
  const sharedManufacturersCount = useMemo(
    () => data.manufacturers.filter((m) => m.status.includes('공유코드')).length,
    [data.manufacturers],
  )

  async function refreshAll() {
    setRefreshing(true)
    try {
      const res = await fetch('/api/bot/quarantine/sync?section=all', { cache: 'no-store' })
      const json = (await res.json()) as QuarantineOverviewData & { ok?: boolean; error?: string }
      if (!res.ok || !json.ok) {
        throw new Error(json.error || '검역 데이터를 새로고침하지 못했습니다.')
      }
      setData({
        summary: json.summary,
        manufacturers: json.manufacturers,
        certifications: json.certifications,
        skuMappings: json.skuMappings,
        prohibitedItems: json.prohibitedItems,
        nonMfdsUnipassCerts: json.nonMfdsUnipassCerts,
      })
      toast.success('검역·인증 최신 데이터를 불러왔습니다.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '새로고침 실패')
    } finally {
      setRefreshing(false)
    }
  }

  // Filtered lists for Tabs ② ③ ④ ⑤
  const filteredManufacturers = useMemo(() => {
    const q = mfrSearch.trim().toLowerCase()
    return data.manufacturers.filter((m) => {
      if (mfrFilter === 'renewal30d' && !isManufacturerRenewalDue(m.status, m.daysRemaining)) {
        return false
      }
      if (mfrFilter === 'expired' && m.status !== '만료') return false
      if (mfrFilter === 'valid' && m.status !== '유효') return false
      if (mfrFilter === 'shared' && !m.status.includes('공유코드')) return false
      if (!q) return true
      const haystack = [
        m.manufacturerCode,
        m.manufacturerNameEn,
        m.country,
        m.category,
        m.latestCivilAppNo,
        m.notes,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [data.manufacturers, mfrSearch, mfrFilter])

  const filteredCertifications = useMemo(() => {
    const q = certSearch.trim().toLowerCase()
    return data.certifications.filter((cert) => {
      if (certRandomOnly && !cert.isExtendedByRandom) return false
      if (certStatusFilter !== 'all' && cert.status !== certStatusFilter) return false
      if (certTypeFilter !== 'all' && cert.inspectionType !== certTypeFilter) return false
      if (!q) return true
      const haystack = [
        cert.receiptNo,
        cert.approvalNo,
        cert.manufacturerCode,
        cert.manufacturerNameEn,
        cert.materialColorGroup,
        cert.productNameEn,
        cert.productNameKo,
        cert.hskCode,
        cert.randomInspectionRcno,
        cert.notes,
        ...cert.linkedSkus,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [data.certifications, certSearch, certStatusFilter, certTypeFilter, certRandomOnly])

  const filteredSkuMappings = useMemo(() => {
    const q = skuSearch.trim().toLowerCase()
    return data.skuMappings.filter((item) => {
      if (skuMfrCodeFilter && item.manufacturerCode !== skuMfrCodeFilter) return false

      if (skuFilter === 'attention' && !isAttentionRequiredClearanceStatus(item.overallClearanceStatus)) {
        return false
      }
      if (skuFilter === 'photo_notes' && !(item.hasSpecialPhotoNote && !item.isDiscontinued)) {
        return false
      }
      if (skuFilter === 'valid' && item.overallClearanceStatus !== '통관가능(유효)') return false
      if (skuFilter === 'random_extended' && !item.hasRandomExtension) return false
      if (skuFilter === 'expiring_soon' && item.overallClearanceStatus !== '만료임박(90일내갱신)') return false
      if (skuFilter === 'cert_expired' && item.overallClearanceStatus !== '실적만료(신규정밀필요)') return false
      if (skuFilter === 'missing_cert' && item.overallClearanceStatus !== '실적번호미기재(확인필요)') return false
      if (skuFilter === 'mfr_expired' && item.overallClearanceStatus !== '제조업소만료(수입불가)') return false
      if (skuFilter === 'plant' && item.overallClearanceStatus !== '식물검역') return false
      if (skuFilter === 'kc' && item.overallClearanceStatus !== 'KC인증/안전확인') return false
      if (skuFilter === 'discontinued' && !item.isDiscontinued) return false

      if (!q) return true
      const haystack = [
        item.sku,
        item.productName,
        item.optionSpec,
        item.materials,
        item.colors,
        item.manufacturerCode,
        item.manufacturerNameEn,
        item.customsPhotoAndSpecialNotes,
        item.overallClearanceStatus,
        ...item.certReceiptNos,
        ...item.partCertifications.flatMap((p) => [p.receiptNo, p.materialColor, p.randomRcno ?? '']),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [data.skuMappings, skuSearch, skuFilter, skuMfrCodeFilter])

  const filteredProhibited = useMemo(() => {
    const q = prohibitedSearch.trim().toLowerCase()
    if (!q) return data.prohibitedItems
    return data.prohibitedItems.filter((item) =>
      [item.sku, item.productName, item.optionSpec, item.banReason, item.materials, item.decision, item.statusNote]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q),
    )
  }, [data.prohibitedItems, prohibitedSearch])

  const unipassOrgs = useMemo(() => {
    const counts = new Map<string, number>()
    for (const u of data.nonMfdsUnipassCerts) {
      const org = u.orgNm || '기타'
      counts.set(org, (counts.get(org) ?? 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1])
  }, [data.nonMfdsUnipassCerts])

  const filteredUnipass = useMemo(() => {
    const q = unipassSearch.trim().toLowerCase()
    return data.nonMfdsUnipassCerts.filter((u) => {
      if (unipassOrgFilter !== 'all' && (u.orgNm || '기타') !== unipassOrgFilter) return false
      if (!q) return true
      return [u.prnm, u.orgNm, u.formNm, u.reqRqstNo, u.acapNo, u.apreNo, u.blNo, u.hsk, u.factory]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q)
    })
  }, [data.nonMfdsUnipassCerts, unipassSearch, unipassOrgFilter])

  // Live modal previews
  const certPreview = useMemo(
    () =>
      computeCertificationDates({
        approvedAt: certForm.approvedAt || null,
        randomApprovedAt: certForm.randomApprovedAt || null,
        todayYmd: summary.asOfDateKst,
      }),
    [certForm.approvedAt, certForm.randomApprovedAt, summary.asOfDateKst],
  )

  const mfrPreview = useMemo(
    () =>
      computeManufacturerExpiryStatus(
        mfrForm.expiresAt || null,
        mfrForm.status || '공유코드(통관정상)',
        summary.asOfDateKst,
      ),
    [mfrForm.expiresAt, mfrForm.status, summary.asOfDateKst],
  )

  // Modal openers
  function openNewCertModal() {
    setCertForm({
      id: undefined,
      receiptNo: '',
      approvalNo: '',
      inspectionType: '정밀',
      manufacturerCode: '',
      manufacturerNameEn: '',
      materialColorGroup: '',
      productNameEn: '',
      hskCode: '',
      is100kgQualified: false,
      approvedAt: '',
      randomInspectionRcno: '',
      randomApprovedAt: '',
      notes: '',
    })
    setCertModalOpen(true)
  }

  function openEditCertModal(cert: QuarantineCertificationView) {
    setCertForm({
      id: cert.id,
      receiptNo: cert.receiptNo,
      approvalNo: cert.approvalNo ?? '',
      inspectionType: cert.inspectionType || '정밀',
      manufacturerCode: cert.manufacturerCode ?? '',
      manufacturerNameEn: cert.manufacturerNameEn ?? '',
      materialColorGroup: cert.materialColorGroup ?? '',
      productNameEn: cert.productNameEn ?? '',
      hskCode: cert.hskCode ?? '',
      is100kgQualified: cert.is100kgQualified,
      approvedAt: cert.approvedAt ?? '',
      randomInspectionRcno: cert.randomInspectionRcno ?? '',
      randomApprovedAt: cert.randomApprovedAt ?? '',
      notes: cert.notes ?? '',
    })
    setCertModalOpen(true)
  }

  function openNewMfrModal() {
    setMfrForm({
      id: undefined,
      manufacturerCode: '',
      manufacturerNameEn: '',
      country: '중국 (CN)',
      category: '',
      firstRegisteredAt: '',
      lastRenewedAt: '',
      latestCivilAppNo: '',
      expiresAt: '',
      status: '유효',
      notes: '',
    })
    setMfrModalOpen(true)
  }

  function openEditMfrModal(mfr: QuarantineManufacturerView) {
    setMfrForm({
      id: mfr.id,
      manufacturerCode: mfr.manufacturerCode,
      manufacturerNameEn: mfr.manufacturerNameEn,
      country: mfr.country || '중국 (CN)',
      category: mfr.category,
      firstRegisteredAt: mfr.firstRegisteredAt ?? '',
      lastRenewedAt: mfr.lastRenewedAt ?? '',
      latestCivilAppNo: mfr.latestCivilAppNo ?? '',
      expiresAt: mfr.expiresAt ?? '',
      status: mfr.status,
      notes: mfr.notes ?? '',
    })
    setMfrModalOpen(true)
  }

  function openNewSkuModal() {
    setSkuForm({
      id: undefined,
      sku: '',
      productName: '',
      optionSpec: '',
      quarantineType: '식품검역(기구·용기)',
      materials: '',
      colors: '',
      manufacturerCode: '',
      certReceiptNosText: '',
      customsPhotoAndSpecialNotes: '',
      isDiscontinued: false,
    })
    setSkuModalOpen(true)
  }

  function openEditSkuModal(item: QuarantineSkuMappingView) {
    setSkuForm({
      id: item.id,
      sku: item.sku,
      productName: item.productName,
      optionSpec: item.optionSpec ?? '',
      quarantineType: item.quarantineType,
      materials: item.materials ?? '',
      colors: item.colors ?? '',
      manufacturerCode: item.manufacturerCode ?? '',
      certReceiptNosText: item.certReceiptNos.join(', '),
      customsPhotoAndSpecialNotes: item.customsPhotoAndSpecialNotes ?? '',
      isDiscontinued: item.isDiscontinued,
    })
    setSkuModalOpen(true)
  }

  // Modal submit handlers
  async function handleSaveCert(e: React.FormEvent) {
    e.preventDefault()
    if (!certForm.receiptNo.trim()) {
      toast.error('접수번호(실적번호)를 입력해 주세요.')
      return
    }
    setCertSaving(true)
    try {
      const method = certForm.id ? 'PATCH' : 'POST'
      const res = await fetch('/api/purchasing/quarantine/certifications', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: certForm.id,
          receiptNo: certForm.receiptNo.trim(),
          approvalNo: certForm.approvalNo.trim() || null,
          inspectionType: certForm.inspectionType,
          manufacturerCode: certForm.manufacturerCode.trim() || null,
          manufacturerNameEn: certForm.manufacturerNameEn.trim() || null,
          materialColorGroup: certForm.materialColorGroup.trim() || null,
          productNameEn: certForm.productNameEn.trim() || null,
          hskCode: certForm.hskCode.trim() || null,
          is100kgQualified: certForm.is100kgQualified,
          approvedAt: certForm.approvedAt || null,
          randomInspectionRcno: certForm.randomInspectionRcno.trim() || null,
          randomApprovedAt: certForm.randomApprovedAt || null,
          notes: certForm.notes.trim() || null,
        }),
      })
      const json = (await res.json()) as {
        ok?: boolean
        error?: string
        recalculatedSkuRows?: number
        overview?: QuarantineOverviewData
      }
      if (!res.ok || !json.ok || !json.overview) {
        throw new Error(json.error || '인증 저장 실패')
      }
      setData(json.overview)
      setCertModalOpen(false)
      toast.success(
        `수입식품 인증이 저장되었습니다.${json.recalculatedSkuRows ? ` (연결 SKU ${json.recalculatedSkuRows}건 자동 재계산)` : ''}`,
      )
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '인증 저장 실패')
    } finally {
      setCertSaving(false)
    }
  }

  async function handleSaveMfr(e: React.FormEvent) {
    e.preventDefault()
    if (!mfrForm.manufacturerCode.trim()) {
      toast.error('해외제조업소 코드를 입력해 주세요.')
      return
    }
    setMfrSaving(true)
    try {
      const method = mfrForm.id ? 'PATCH' : 'POST'
      const res = await fetch('/api/purchasing/quarantine/manufacturers', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: mfrForm.id,
          manufacturerCode: mfrForm.manufacturerCode.trim(),
          manufacturerNameEn: mfrForm.manufacturerNameEn.trim(),
          country: mfrForm.country.trim(),
          category: mfrForm.category.trim(),
          firstRegisteredAt: mfrForm.firstRegisteredAt || null,
          lastRenewedAt: mfrForm.lastRenewedAt || null,
          latestCivilAppNo: mfrForm.latestCivilAppNo.trim() || null,
          expiresAt: mfrForm.expiresAt || null,
          status: mfrForm.status.trim() || null,
          notes: mfrForm.notes.trim() || null,
        }),
      })
      const json = (await res.json()) as {
        ok?: boolean
        error?: string
        recalculatedSkuRows?: number
        overview?: QuarantineOverviewData
      }
      if (!res.ok || !json.ok || !json.overview) {
        throw new Error(json.error || '해외제조업소 저장 실패')
      }
      setData(json.overview)
      setMfrModalOpen(false)
      toast.success(
        `해외제조업소 정보가 저장되었습니다.${json.recalculatedSkuRows ? ` (연결 SKU ${json.recalculatedSkuRows}건 재계산)` : ''}`,
      )
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '해외제조업소 저장 실패')
    } finally {
      setMfrSaving(false)
    }
  }

  async function handleSaveSku(e: React.FormEvent) {
    e.preventDefault()
    if (!skuForm.sku.trim() || !skuForm.productName.trim()) {
      toast.error('품목코드(SKU)와 품목명을 입력해 주세요.')
      return
    }
    setSkuSaving(true)
    try {
      const certReceiptNos = skuForm.certReceiptNosText
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean)
      const method = skuForm.id ? 'PATCH' : 'POST'
      const res = await fetch('/api/purchasing/quarantine/sku-mappings', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: skuForm.id,
          sku: skuForm.sku.trim(),
          productName: skuForm.productName.trim(),
          optionSpec: skuForm.optionSpec.trim() || null,
          quarantineType: skuForm.quarantineType,
          materials: skuForm.materials.trim() || null,
          colors: skuForm.colors.trim() || null,
          manufacturerCode: skuForm.manufacturerCode.trim() || null,
          certReceiptNos,
          customsPhotoAndSpecialNotes: skuForm.customsPhotoAndSpecialNotes.trim() || null,
          isDiscontinued: skuForm.isDiscontinued,
        }),
      })
      const json = (await res.json()) as {
        ok?: boolean
        error?: string
        overview?: QuarantineOverviewData
      }
      if (!res.ok || !json.ok || !json.overview) {
        throw new Error(json.error || 'SKU 매핑 저장 실패')
      }
      setData(json.overview)
      setSkuModalOpen(false)
      toast.success('SKU 검역 매핑이 저장되었습니다.')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'SKU 매핑 저장 실패')
    } finally {
      setSkuSaving(false)
    }
  }

  function jumpToRenewal30dManufacturers() {
    setActiveTab('manufacturers')
    setMfrFilter('renewal30d')
    setMfrSearch('')
  }

  function jumpToManufacturerSkus(code: string) {
    setActiveTab('all_records')
    setAllRecordsSub('sku')
    setSkuFilter('all')
    setSkuMfrCodeFilter(code)
    setSkuSearch('')
  }

  const firstRenewal30d = renewal30dManufacturers[0]

  return (
    <div className="min-w-0 overflow-x-hidden space-y-4">
      {/* ─── MAIN 5 TABS + SLIM 30-DAY RENEWAL CHIP (ONLY WHEN <= 30D EXISTS) ─── */}
      <div className="flex flex-col gap-2 border-b border-slate-200 pb-2.5 lg:flex-row lg:items-center lg:justify-between">
        <div
          role="tablist"
          aria-label="검역·인증 관리 탭"
          className="flex min-w-0 items-center gap-1.5 overflow-x-auto pb-1 lg:flex-wrap lg:overflow-visible lg:pb-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'material_tree'}
            onClick={() => setActiveTab('material_tree')}
            className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'material_tree'
                ? 'bg-slate-900 text-white shadow-xs'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <Layers className="h-3.5 w-3.5 shrink-0" />
            재질 · 색상별 인증제품
            <span className="rounded-full bg-white/20 px-1.5 py-0.5 text-[10px]">
              {materialTree.stats.materialGroupCount}재질 · {materialTree.stats.uniqueSkuCount} SKU
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'manufacturers'}
            onClick={() => setActiveTab('manufacturers')}
            className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'manufacturers'
                ? 'bg-slate-900 text-white shadow-xs'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <Building2 className="h-3.5 w-3.5 shrink-0" />
            해외제조업소 기한관리
            <span className="rounded-full bg-white/20 px-1.5 py-0.5 text-[10px]">
              {summary.manufacturersTotal}
            </span>
            {renewal30dManufacturers.length > 0 && (
              <span className="rounded-full bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                30일내 {renewal30dManufacturers.length}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'all_records'}
            onClick={() => setActiveTab('all_records')}
            className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'all_records'
                ? 'bg-slate-900 text-white shadow-xs'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            전체 인증서 · SKU 통합검색
            <span className="rounded-full bg-white/20 px-1.5 py-0.5 text-[10px]">
              {summary.certificationsTotal} · {summary.skuMappingsTotal}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'prohibited'}
            onClick={() => setActiveTab('prohibited')}
            className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'prohibited'
                ? 'bg-slate-900 text-white shadow-xs'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <ShieldBan className="h-3.5 w-3.5 shrink-0" />
            입고금지 · 단종 품목
            <span className="rounded-full bg-white/20 px-1.5 py-0.5 text-[10px]">
              {summary.prohibitedItemsTotal}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'unipass'}
            onClick={() => setActiveTab('unipass')}
            className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'unipass'
                ? 'bg-slate-900 text-white shadow-xs'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <Sprout className="h-3.5 w-3.5 shrink-0" />
            식물검역 · KC · 전파 이력
            <span className="rounded-full bg-white/20 px-1.5 py-0.5 text-[10px]">
              {summary.nonMfdsUnipassTotal}
            </span>
          </button>
        </div>

        {/* Right: Quiet single-line 30-day renewal badge (ONLY when <= 30d exists) + Refresh */}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {firstRenewal30d && (
            <button
              type="button"
              data-testid="mfr-30d-slim-badge"
              onClick={jumpToRenewal30dManufacturers}
              className="inline-flex min-h-[36px] max-w-full items-center gap-1.5 rounded-full border border-red-200 bg-red-50 px-3 py-1 text-left text-[11px] font-semibold text-red-800 transition-colors hover:bg-red-100"
            >
              <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-red-600" />
              <span className="truncate">
                해외제조업소 30일내 갱신 {renewal30dManufacturers.length}건:{' '}
                <strong>
                  {firstRenewal30d.manufacturerNameEn.split(' ').slice(0, 2).join(' ')}
                </strong>{' '}
                ({firstRenewal30d.expiresAt ?? '-'} · {formatDDay(firstRenewal30d.daysRemaining)})
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={refreshAll}
            disabled={refreshing}
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            새로고침
          </button>
        </div>
      </div>

      {/* ════════════════════════════════════════════════════════════════
          TAB ① (DEFAULT): 재질 · 색상별 인증제품 (3단계 계층 드릴다운)
         ════════════════════════════════════════════════════════════════ */}
      {activeTab === 'material_tree' && (
        <MaterialColorExplorer
          tree={materialTree}
          certifications={data.certifications}
          canEdit={canEdit}
          onEditCert={openEditCertModal}
          onEditSku={openEditSkuModal}
        />
      )}

      {/* ════════════════════════════════════════════════════════════════
          TAB ②: 해외제조업소 기한관리 (30일 이내 갱신 기준 통일)
         ════════════════════════════════════════════════════════════════ */}
      {activeTab === 'manufacturers' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <div className="relative min-w-0 w-full sm:min-w-[240px] flex-1 max-w-md">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={mfrSearch}
                  onChange={(e) => setMfrSearch(e.target.value)}
                  placeholder="CN 업소코드, 영문 제조사명, 품목군, 민원번호 검색..."
                  className="h-9 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-xs focus:border-slate-500 focus:outline-none"
                />
              </div>

              {(
                [
                  ['all', `전체 (${summary.manufacturersTotal})`],
                  ['renewal30d', `30일내 갱신필요 (${renewal30dManufacturers.length})`],
                  ['expired', `만료 (${expiredManufacturersCount})`],
                  ['valid', `정상(유효) (${validManufacturersCount})`],
                  ['shared', `공유코드 (${sharedManufacturersCount})`],
                ] as Array<[MfrFilter, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setMfrFilter(key)}
                  className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                    mfrFilter === key
                      ? key === 'renewal30d'
                        ? 'border-red-600 bg-red-600 text-white'
                        : 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {canEdit && (
              <button
                type="button"
                onClick={openNewMfrModal}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                <Plus className="h-3.5 w-3.5" />
                해외제조업소 등록
              </button>
            )}
          </div>

          <p className="text-[11px] text-slate-500">
            ※ 해외제조업소 갱신 기준: 만료 <strong>30일 이내</strong>만 갱신 필요로 표시하며, 31일 이상 남은 업소는 모두 정상(유효)으로 관리합니다 (KST 기준일 {summary.asOfDateKst}).
          </p>

          {filteredManufacturers.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-10 text-center text-sm text-slate-500">
              조건에 해당하는 해외제조업소가 없습니다.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {filteredManufacturers.map((mfr) => {
                const isRenewalDue = isManufacturerRenewalDue(mfr.status, mfr.daysRemaining)
                const isExpired = mfr.status === '만료'
                const statusLabel = formatManufacturerStatusLabel(mfr)
                return (
                  <article
                    key={mfr.id}
                    className={`rounded-xl border bg-white p-4 shadow-2xs ${
                      isRenewalDue
                        ? 'border-2 border-red-300 bg-red-50/25'
                        : isExpired && mfr.linkedSkuCount > 0
                          ? 'border-red-200 bg-red-50/10'
                          : 'border-slate-200'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${getStatusBadgeClasses(
                            mfr.status,
                          )}`}
                        >
                          {statusLabel}
                        </span>
                        <span
                          className={`rounded px-2 py-0.5 text-xs font-extrabold ${getMfrDDayBadgeClasses(
                            mfr.daysRemaining,
                          )}`}
                        >
                          {mfr.expiresAt ? formatDDay(mfr.daysRemaining) : '공유코드'}
                        </span>
                        <span className="font-mono text-sm font-bold text-slate-900">
                          {mfr.manufacturerCode}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {mfr.linkedSkuCount > 0 && (
                          <button
                            type="button"
                            onClick={() => jumpToManufacturerSkus(mfr.manufacturerCode)}
                            className="rounded-md border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-100"
                          >
                            연결 SKU {mfr.linkedSkuCount}개 보기 →
                          </button>
                        )}
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => openEditMfrModal(mfr)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            <Pencil className="h-3 w-3" />
                            갱신일 수정
                          </button>
                        )}
                      </div>
                    </div>

                    <h3 className="mt-2 text-sm font-bold text-slate-900">{mfr.manufacturerNameEn}</h3>
                    <p className="mt-0.5 text-xs text-slate-600">
                      {mfr.country} · {mfr.category || '품목군 미기재'}
                    </p>

                    <div className="mt-3 grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50/80 p-2.5 text-[11px] sm:grid-cols-4">
                      <div>
                        <span className="text-slate-500">최초등록</span>
                        <p className="font-mono font-semibold text-slate-800">{mfr.firstRegisteredAt ?? '-'}</p>
                      </div>
                      <div>
                        <span className="text-slate-500">최근갱신</span>
                        <p className="font-mono font-semibold text-slate-800">{mfr.lastRenewedAt ?? '-'}</p>
                      </div>
                      <div>
                        <span className="text-slate-500">유효만료일</span>
                        <p className="font-mono font-bold text-slate-900">{mfr.expiresAt ?? '타사공유'}</p>
                      </div>
                      <div>
                        <span className="text-slate-500">2026 / 누적신고</span>
                        <p className="font-semibold text-slate-900">
                          {mfr.declarations2026.toLocaleString()} / {mfr.totalDeclarations.toLocaleString()}건
                        </p>
                      </div>
                    </div>

                    {mfr.latestCivilAppNo && (
                      <p className="mt-1.5 text-[11px] text-slate-500">
                        최근 식약처 민원접수번호:{' '}
                        <span className="font-mono font-medium text-slate-700">{mfr.latestCivilAppNo}</span>
                      </p>
                    )}

                    {mfr.notes && (
                      <div
                        className={`mt-2 rounded-lg border px-2.5 py-2 text-xs leading-relaxed ${
                          isRenewalDue
                            ? 'border-red-200 bg-red-50 text-red-950 font-medium'
                            : 'border-slate-200 bg-slate-50 text-slate-700'
                        }`}
                      >
                        {mfr.notes}
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* ════════════════════════════════════════════════════════════════
          TAB ③: 전체 인증서 · SKU 통합검색 (기존 +5년 등록/수정 및 SKU 편집 100% 보존)
         ════════════════════════════════════════════════════════════════ */}
      {activeTab === 'all_records' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setAllRecordsSub('certifications')}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors ${
                  allRecordsSub === 'certifications'
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                수입식품 인증서 (정밀 · 무작위 +5년) ({summary.certificationsTotal}건)
              </button>
              <button
                type="button"
                onClick={() => setAllRecordsSub('sku')}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors ${
                  allRecordsSub === 'sku'
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                전체 SKU 매핑 ({summary.skuMappingsTotal}행 · {summary.uniqueSkuCount} SKU)
              </button>
            </div>
          </div>

          {allRecordsSub === 'certifications' ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 flex-1">
                  <div className="relative min-w-0 w-full sm:min-w-[240px] flex-1 max-w-md">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input
                      type="search"
                      value={certSearch}
                      onChange={(e) => setCertSearch(e.target.value)}
                      placeholder="접수번호, 재질·색상, 제조사, 품명, HSK, 연결 SKU 검색..."
                      className="h-9 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-xs focus:border-slate-500 focus:outline-none"
                    />
                  </div>

                  <select
                    aria-label="인증 상태 필터"
                    value={certStatusFilter}
                    onChange={(e) => setCertStatusFilter(e.target.value)}
                    className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                  >
                    <option value="all">상태 전체</option>
                    <option value="유효">유효</option>
                    <option value="갱신예정(180일내)">갱신예정(180일내)</option>
                    <option value="만료임박(90일내)">만료임박(90일내)</option>
                    <option value="만료">만료</option>
                  </select>

                  <select
                    aria-label="검사 종류 필터"
                    value={certTypeFilter}
                    onChange={(e) => setCertTypeFilter(e.target.value)}
                    className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
                  >
                    <option value="all">검사종류 전체</option>
                    <option value="정밀">정밀</option>
                    <option value="무작위표본">무작위표본</option>
                    <option value="서류">서류</option>
                    <option value="현장">현장</option>
                  </select>

                  <button
                    type="button"
                    onClick={() => setCertRandomOnly((v) => !v)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
                      certRandomOnly
                        ? 'border-indigo-600 bg-indigo-600 text-white'
                        : 'border-indigo-200 bg-indigo-50 text-indigo-800 hover:bg-indigo-100'
                    }`}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    무작위 +5년 연장만 ({summary.randomExtendedCertCount})
                  </button>
                </div>

                {canEdit && (
                  <button
                    type="button"
                    onClick={openNewCertModal}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    신규 정밀/무작위 인증 등록
                  </button>
                )}
              </div>

              <p className="text-xs text-slate-500">
                총 <strong className="text-slate-900">{filteredCertifications.length}</strong>건 표시 중
              </p>

              {filteredCertifications.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-10 text-center text-sm text-slate-500">
                  조건에 해당하는 수입식품 인증서가 없습니다.
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
                  {filteredCertifications.map((cert) => (
                    <article
                      key={cert.id}
                      className={`rounded-xl border bg-white p-4 shadow-2xs ${
                        cert.isExtendedByRandom
                          ? 'border-indigo-200 bg-gradient-to-br from-indigo-50/30 to-white'
                          : cert.status === '만료'
                            ? 'border-red-200'
                            : cert.status === '만료임박(90일내)'
                              ? 'border-orange-200'
                              : 'border-slate-200'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-bold ${getStatusBadgeClasses(
                              cert.status,
                            )}`}
                          >
                            {cert.status}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[11px] font-bold ${getCertDDayBadgeClasses(
                              cert.daysRemaining,
                            )}`}
                          >
                            {formatDDay(cert.daysRemaining)}
                          </span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700">
                            {cert.inspectionType}
                          </span>
                          <span className="font-mono text-sm font-bold text-slate-900">{cert.receiptNo}</span>
                          {cert.is100kgQualified && (
                            <span className="rounded-full bg-teal-600 px-2 py-0.5 text-[10px] font-bold text-white">
                              100kg 실적 인정
                            </span>
                          )}
                          {cert.isExtendedByRandom && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-600 px-2 py-0.5 text-[10px] font-bold text-white">
                              <Sparkles className="h-3 w-3" />
                              무작위 +5년 연장
                            </span>
                          )}
                        </div>

                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => openEditCertModal(cert)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                          >
                            <Pencil className="h-3 w-3" />
                            수정 / 무작위 +5년 갱신
                          </button>
                        )}
                      </div>

                      <div className="mt-2 space-y-1 text-xs">
                        <p className="font-semibold text-slate-900">
                          {cert.materialColorGroup || cert.productNameKo || cert.productNameEn || '재질·품명 미기재'}
                        </p>
                        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-slate-600">
                          {cert.manufacturerCode && (
                            <span>
                              제조사: <strong className="font-mono text-slate-800">{cert.manufacturerCode}</strong>{' '}
                              {cert.manufacturerNameEn}
                            </span>
                          )}
                          {cert.hskCode && <span>HSK: {cert.hskCode}</span>}
                          <span>통관 재사용: {cert.customsReuseCount}회</span>
                          {cert.lastUsedAt && <span>최근사용: {cert.lastUsedAt}</span>}
                        </div>
                      </div>

                      <div className="mt-3 grid grid-cols-1 gap-2 rounded-lg border border-slate-200 bg-slate-50/80 p-2.5 text-[11px] sm:grid-cols-2">
                        <div>
                          <p className="font-semibold text-slate-500">최초 정밀 판정 → 최초 만료(+5년)</p>
                          <p className="mt-0.5 font-mono font-bold text-slate-800">
                            {cert.approvedAt ?? '-'} → {cert.initialExpiresAt ?? '-'}
                          </p>
                        </div>
                        <div
                          className={
                            cert.isExtendedByRandom
                              ? 'rounded-md border border-indigo-200 bg-indigo-50/80 px-2 py-1'
                              : ''
                          }
                        >
                          <p
                            className={`font-semibold ${
                              cert.isExtendedByRandom ? 'text-indigo-800' : 'text-slate-500'
                            }`}
                          >
                            {cert.isExtendedByRandom
                              ? '✨ 무작위 적합 → 최종 연장만기(+5년)'
                              : '최종 유효만료일'}
                          </p>
                          <p
                            className={`mt-0.5 font-mono font-bold ${
                              cert.isExtendedByRandom ? 'text-indigo-900' : 'text-slate-900'
                            }`}
                          >
                            {cert.randomApprovedAt
                              ? `${cert.randomApprovedAt} (${cert.randomInspectionRcno ?? '-'}) → ${cert.effectiveExpiresAt ?? '-'}`
                              : cert.effectiveExpiresAt ?? '-'}
                          </p>
                        </div>
                      </div>

                      {cert.linkedSkus.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-1 text-[10px]">
                          <span className="font-semibold text-slate-500">
                            연결 SKU ({cert.linkedSkuCount}):
                          </span>
                          {cert.linkedSkus.slice(0, 8).map((sku) => (
                            <span
                              key={sku}
                              className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-700"
                            >
                              {sku}
                            </span>
                          ))}
                          {cert.linkedSkus.length > 8 && (
                            <span className="text-slate-400">외 {cert.linkedSkus.length - 8}개</span>
                          )}
                        </div>
                      )}

                      {cert.notes && (
                        <p className="mt-2 rounded-md bg-slate-100/80 px-2.5 py-1.5 text-[11px] text-slate-700">
                          {cert.notes}
                        </p>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="relative min-w-0 w-full sm:min-w-[260px] flex-1 max-w-xl">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={skuSearch}
                    onChange={(e) => {
                      setSkuSearch(e.target.value)
                      setSkuVisibleLimit(60)
                    }}
                    placeholder="SKU, 품명, 재질, 해외제조업소(CN...), 실적번호, 촬영주의사항 통합검색..."
                    className="h-9 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-xs focus:border-slate-500 focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {skuMfrCodeFilter && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-indigo-300 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-800">
                      제조사 필터: {skuMfrCodeFilter}
                      <button
                        type="button"
                        onClick={() => setSkuMfrCodeFilter('')}
                        aria-label="제조사 필터 해제"
                        className="rounded-full p-0.5 hover:bg-indigo-200"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      onClick={openNewSkuModal}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      신규 SKU 매핑 추가
                    </button>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['all', `전체 (${summary.skuMappingsTotal})`, 'slate'],
                    ['valid', `통관가능 (${summary.skuValidCount})`, 'emerald'],
                    ['attention', `연장·재검 필요 (${summary.skuAttentionRequiredCount})`, 'red'],
                    ['photo_notes', `촬영·통관 특이사항 (${summary.skuSpecialPhotoNoteCount})`, 'amber'],
                    ['random_extended', `무작위 +5년 연장 (${summary.skuRandomExtendedCount})`, 'indigo'],
                    ['plant', `식물검역 (${summary.skuPlantCount})`, 'teal'],
                    ['kc', `KC인증 (${summary.skuKcCount})`, 'sky'],
                    ['discontinued', `단종 (${summary.skuDiscontinuedCount})`, 'slate'],
                  ] as Array<[SkuQuickFilter, string, string]>
                ).map(([key, label, tone]) => {
                  const active = skuFilter === key
                  const activeClass =
                    tone === 'red'
                      ? 'border-red-600 bg-red-600 text-white'
                      : tone === 'amber'
                        ? 'border-amber-600 bg-amber-600 text-white'
                        : tone === 'emerald'
                          ? 'border-emerald-600 bg-emerald-600 text-white'
                          : tone === 'indigo'
                            ? 'border-indigo-600 bg-indigo-600 text-white'
                            : tone === 'teal'
                              ? 'border-teal-600 bg-teal-600 text-white'
                              : tone === 'sky'
                                ? 'border-sky-600 bg-sky-600 text-white'
                                : 'border-slate-900 bg-slate-900 text-white'
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => {
                        setSkuFilter(key)
                        setSkuVisibleLimit(60)
                      }}
                      className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                        active ? activeClass : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                <span className="font-medium text-slate-500">세부 상태:</span>
                {(
                  [
                    ['expiring_soon', `만료임박(90일내) ${summary.skuExpiringSoonCount}`],
                    ['cert_expired', `실적만료(신규정밀) ${summary.skuCertExpiredCount}`],
                    ['missing_cert', `실적번호미기재 ${summary.skuMissingCertCount}`],
                    ['mfr_expired', `제조업소만료 ${summary.skuManufacturerExpiredCount}`],
                  ] as Array<[SkuQuickFilter, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSkuFilter((curr) => (curr === key ? 'all' : key))}
                    className={`rounded-md border px-2 py-0.5 font-medium transition-colors ${
                      skuFilter === key
                        ? 'border-orange-500 bg-orange-100 text-orange-950'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
                <span className="ml-auto text-xs text-slate-500">
                  검색 결과 <strong className="text-slate-900">{filteredSkuMappings.length}</strong>행
                </span>
              </div>

              {filteredSkuMappings.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-10 text-center text-sm text-slate-500">
                  조건에 해당하는 SKU 검역 매핑이 없습니다.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredSkuMappings.slice(0, skuVisibleLimit).map((item) => {
                    const isDanger =
                      item.overallClearanceStatus === '실적만료(신규정밀필요)'
                      || item.overallClearanceStatus === '제조업소만료(수입불가)'
                    const isWarn =
                      item.overallClearanceStatus === '만료임박(90일내갱신)'
                      || item.overallClearanceStatus === '실적번호미기재(확인필요)'

                    return (
                      <article
                        key={item.id}
                        className={`rounded-xl border bg-white p-3.5 shadow-2xs transition-shadow hover:shadow-sm ${
                          isDanger
                            ? 'border-l-4 border-red-200 border-l-red-500'
                            : isWarn
                              ? 'border-l-4 border-orange-200 border-l-orange-500'
                              : item.hasRandomExtension
                                ? 'border-l-4 border-indigo-200 border-l-indigo-500'
                                : 'border-slate-200'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${getStatusBadgeClasses(
                                item.overallClearanceStatus,
                              )}`}
                            >
                              {item.overallClearanceStatus}
                            </span>
                            <span className="font-mono text-xs font-bold text-slate-900">{item.sku}</span>
                            <span className="text-sm font-bold text-slate-900">{item.productName}</span>
                            {item.optionSpec && (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">
                                {item.optionSpec}
                              </span>
                            )}
                            {item.hasRandomExtension && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-bold text-indigo-800">
                                <Sparkles className="h-3 w-3" />
                                무작위 +5년 연장
                              </span>
                            )}
                            <span className="text-[11px] text-slate-400">
                              {item.quarantineType} · 행 #{item.rowNo}
                            </span>
                          </div>

                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => openEditSkuModal(item)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                            >
                              <Pencil className="h-3 w-3" />
                              편집
                            </button>
                          )}
                        </div>

                        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600">
                          {(item.materials || item.colors) && (
                            <span>
                              <strong className="text-slate-700">재질·색상:</strong>{' '}
                              {[item.materials, item.colors].filter(Boolean).join(' / ')}
                            </span>
                          )}

                          {item.manufacturerCode ? (
                            <span className="inline-flex flex-wrap items-center gap-1.5">
                              <strong className="text-slate-700">해외제조업소:</strong>
                              <span className="font-mono font-semibold text-slate-900">
                                {item.manufacturerCode}
                              </span>
                              {item.manufacturerNameEn && (
                                <span className="max-w-[260px] truncate text-slate-500">
                                  {item.manufacturerNameEn}
                                </span>
                              )}
                              <span
                                className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${getStatusBadgeClasses(
                                  item.manufacturerStatus,
                                )}`}
                              >
                                {item.manufacturerStatus === '유효'
                                  ? '정상(유효)'
                                  : isManufacturerRenewalDue(item.manufacturerStatus, item.manufacturerDaysRemaining)
                                    ? `갱신 필요 (${formatDDay(item.manufacturerDaysRemaining)})`
                                    : (item.manufacturerStatus ?? '미지정')}
                                {item.manufacturerExpiresAt && item.manufacturerStatus === '유효'
                                  ? ` (${item.manufacturerExpiresAt})`
                                  : ''}
                              </span>
                            </span>
                          ) : (
                            <span className="text-slate-400">해외제조업소 미지정</span>
                          )}
                        </div>

                        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                          {item.partCertifications.length > 0 ? (
                            item.partCertifications.map((part, idx) => (
                              <div
                                key={`${part.receiptNo}-${idx}`}
                                className={`inline-flex flex-wrap items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] ${getStatusBadgeClasses(
                                  part.status,
                                )}`}
                              >
                                <span className="font-mono font-bold">{part.receiptNo}</span>
                                {part.materialColor && (
                                  <span className="max-w-[240px] truncate opacity-90">
                                    {part.materialColor}
                                  </span>
                                )}
                                <span className="font-semibold">만기 {part.expiresAt ?? '미상'}</span>
                                {(part.isExtendedByRandom || part.randomRcno) && (
                                  <span className="rounded bg-indigo-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                    ✨ 무작위+5년 {part.randomRcno ? `(${part.randomRcno})` : ''}
                                  </span>
                                )}
                                {part.is100kg && (
                                  <span className="rounded bg-teal-700 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                    100kg실적
                                  </span>
                                )}
                              </div>
                            ))
                          ) : item.certReceiptNos.length > 0 ? (
                            item.certReceiptNos.map((rc) => (
                              <span
                                key={rc}
                                className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-700"
                              >
                                실적번호: {rc}
                              </span>
                            ))
                          ) : (
                            <span className="text-[11px] text-slate-400">
                              연결된 수입식품 실적번호 없음
                              {item.legacyExpiryText ? ` (기존메모: ${item.legacyExpiryText.replace(/\n/g, ' / ')})` : ''}
                            </span>
                          )}
                        </div>

                        {item.hasSpecialPhotoNote && item.customsPhotoAndSpecialNotes && (
                          <div className="mt-2.5 rounded-lg border-2 border-amber-300 bg-amber-50/90 px-3 py-2 text-xs text-amber-950">
                            <div className="mb-1 flex items-center gap-1.5 font-bold text-amber-900">
                              <Camera className="h-3.5 w-3.5 shrink-0" />
                              촬영 필수 · 통관 주의사항
                            </div>
                            <p className="whitespace-pre-line font-medium leading-relaxed">
                              {item.customsPhotoAndSpecialNotes}
                            </p>
                          </div>
                        )}
                      </article>
                    )
                  })}

                  {filteredSkuMappings.length > skuVisibleLimit && (
                    <div className="flex justify-center pt-2">
                      <button
                        type="button"
                        onClick={() => setSkuVisibleLimit((n) => n + 100)}
                        className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        더 보기 ({skuVisibleLimit} / {filteredSkuMappings.length}행 표시 중)
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ════════════════════════════════════════════════════════════════
          TAB ④: 입고금지 · 단종 품목 (81)
         ════════════════════════════════════════════════════════════════ */}
      {activeTab === 'prohibited' && (
        <div className="space-y-3">
          <div className="relative max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={prohibitedSearch}
              onChange={(e) => setProhibitedSearch(e.target.value)}
              placeholder="입고금지 SKU, 품명, 금지사유, 재질, 판정 검색..."
              className="h-9 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-xs focus:border-slate-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
            {filteredProhibited.map((item) => (
              <article
                key={item.id}
                className="rounded-xl border border-red-200 bg-white p-3.5 shadow-2xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="font-mono text-xs font-bold text-slate-900">{item.sku}</span>
                    <h3 className="text-sm font-bold text-slate-900">{item.productName}</h3>
                    {item.optionSpec && <p className="text-xs text-slate-500">{item.optionSpec}</p>}
                  </div>
                  <span className="shrink-0 rounded-full border border-red-300 bg-red-50 px-2 py-0.5 text-[10px] font-bold text-red-800">
                    {item.decision || item.statusNote || '입고금지'}
                  </span>
                </div>

                {item.banReason && (
                  <div className="mt-2 rounded-md border border-rose-200 bg-rose-50/70 px-2.5 py-1.5 text-xs font-medium text-rose-900">
                    <span className="font-bold">금지·특이사유:</span> {item.banReason}
                  </div>
                )}

                <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-600">
                  {item.materials && <span>재질: {item.materials}</span>}
                  {item.quarantineFlag && <span>구분: {item.quarantineFlag}</span>}
                  {item.statusNote && <span>상태: {item.statusNote}</span>}
                </div>
              </article>
            ))}
          </div>
        </div>
      )}

      {/* ════════════════════════════════════════════════════════════════
          TAB ⑤: 식물검역 · KC · 전파 이력 (202)
         ════════════════════════════════════════════════════════════════ */}
      {activeTab === 'unipass' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-0 w-full sm:min-w-[240px] flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={unipassSearch}
                onChange={(e) => setUnipassSearch(e.target.value)}
                placeholder="품명, 승인번호, 신청번호, B/L번호, HSK, 기관명 검색..."
                className="h-9 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-xs focus:border-slate-500 focus:outline-none"
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setUnipassOrgFilter('all')}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                  unipassOrgFilter === 'all'
                    ? 'border-teal-700 bg-teal-700 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                전체 ({summary.nonMfdsUnipassTotal})
              </button>
              {unipassOrgs.map(([org, cnt]) => (
                <button
                  key={org}
                  type="button"
                  onClick={() => setUnipassOrgFilter(org)}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                    unipassOrgFilter === org
                      ? 'border-teal-700 bg-teal-700 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {org} ({cnt})
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            {filteredUnipass.slice(0, 100).map((u) => (
              <article
                key={u.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[10px] font-bold text-teal-800">
                      {u.orgNm || '요건기관'}
                    </span>
                    <span className="font-bold text-slate-900">{u.prnm || '품명 미기재'}</span>
                    {u.status && (
                      <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                        {u.status}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-slate-600">
                    <span>신청일: {u.reqRqstDt ?? '-'}</span>
                    <span>
                      승인번호: <strong className="font-mono text-slate-800">{u.apreNo || '-'}</strong>
                    </span>
                    <span>
                      접수번호: <span className="font-mono">{u.acapNo || '-'}</span>
                    </span>
                    {u.blNo && (
                      <span>
                        B/L: <span className="font-mono">{u.blNo}</span>
                      </span>
                    )}
                    {u.hsk && <span>HSK: {u.hsk}</span>}
                  </div>
                  {u.formNm && <p className="text-[10px] text-slate-400">{u.formNm}</p>}
                </div>
              </article>
            ))}
            {filteredUnipass.length > 100 && (
              <p className="text-center text-xs text-slate-500">
                상위 100건 표시 중 (총 {filteredUnipass.length}건 · 검색어로 좁혀 조회하세요)
              </p>
            )}
          </div>
        </div>
      )}

      {/* ════════════════════════════════════════════════════════════════
          MODAL 1: 신규 정밀/무작위 인증 등록 & 수정 (+5년 자동 미리보기)
         ════════════════════════════════════════════════════════════════ */}
      {certModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="수입식품 인증 등록 및 수정"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b pb-3">
              <h3 className="text-base font-bold text-slate-900">
                {certForm.id ? '수입식품 인증 수정 / 무작위 +5년 갱신' : '신규 정밀 · 무작위 인증 등록'}
              </h3>
              <button
                type="button"
                onClick={() => setCertModalOpen(false)}
                aria-label="닫기"
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveCert} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">접수번호 (실적번호) *</span>
                  <input
                    required
                    value={certForm.receiptNo}
                    onChange={(e) => setCertForm((f) => ({ ...f, receiptNo: e.target.value }))}
                    placeholder="예: 202600167361"
                    className="h-9 w-full rounded-md border px-2.5 font-mono"
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">검사 종류</span>
                  <select
                    value={certForm.inspectionType}
                    onChange={(e) => setCertForm((f) => ({ ...f, inspectionType: e.target.value }))}
                    className="h-9 w-full rounded-md border bg-white px-2.5"
                  >
                    <option value="정밀">정밀</option>
                    <option value="무작위표본">무작위표본</option>
                    <option value="서류">서류</option>
                    <option value="현장">현장</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">해외제조업소 코드</span>
                  <input
                    list="quarantine-mfr-codes"
                    value={certForm.manufacturerCode}
                    onChange={(e) => setCertForm((f) => ({ ...f, manufacturerCode: e.target.value }))}
                    placeholder="예: CN000021299"
                    className="h-9 w-full rounded-md border px-2.5 font-mono"
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">재질 · 색상 그룹</span>
                  <input
                    value={certForm.materialColorGroup}
                    onChange={(e) => setCertForm((f) => ({ ...f, materialColorGroup: e.target.value }))}
                    placeholder="예: 흰색 PP · 반투명 PP"
                    className="h-9 w-full rounded-md border px-2.5"
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">최초 정밀 판정일 (approvedAt)</span>
                  <input
                    type="date"
                    value={certForm.approvedAt}
                    onChange={(e) => setCertForm((f) => ({ ...f, approvedAt: e.target.value }))}
                    className="h-9 w-full rounded-md border px-2.5 font-mono"
                  />
                </label>

                <label className="flex items-center gap-2 pt-5 font-semibold text-slate-700">
                  <input
                    type="checkbox"
                    checked={certForm.is100kgQualified}
                    onChange={(e) => setCertForm((f) => ({ ...f, is100kgQualified: e.target.checked }))}
                  />
                  100kg 이상 동일사·동일식약품 실적 인정
                </label>
              </div>

              <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 p-3 space-y-2.5">
                <p className="flex items-center gap-1.5 font-bold text-indigo-900">
                  <Sparkles className="h-3.5 w-3.5" />
                  무작위 표본검사 적합 입력 시 자동으로 +5년 연장됩니다
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="space-y-1">
                    <span className="font-semibold text-indigo-900">무작위 표본검사 접수번호</span>
                    <input
                      value={certForm.randomInspectionRcno}
                      onChange={(e) => setCertForm((f) => ({ ...f, randomInspectionRcno: e.target.value }))}
                      placeholder="예: 202600870763"
                      className="h-9 w-full rounded-md border border-indigo-200 bg-white px-2.5 font-mono"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-semibold text-indigo-900">무작위 적합 판정일</span>
                    <input
                      type="date"
                      value={certForm.randomApprovedAt}
                      onChange={(e) => setCertForm((f) => ({ ...f, randomApprovedAt: e.target.value }))}
                      className="h-9 w-full rounded-md border border-indigo-200 bg-white px-2.5 font-mono"
                    />
                  </label>
                </div>

                <div
                  data-testid="cert-5y-preview"
                  className="rounded-md border border-indigo-200 bg-white px-3 py-2 text-[11px]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      최초 만료(+5년):{' '}
                      <strong className="font-mono">{certPreview.initialExpiresAt ?? '-'}</strong>
                    </span>
                    <span>
                      최종 유효만료일:{' '}
                      <strong className="font-mono text-indigo-800">
                        {certPreview.effectiveExpiresAt ?? '-'}
                      </strong>{' '}
                      ({formatDDay(certPreview.daysRemaining)} · {certPreview.status})
                    </span>
                  </div>
                  {certPreview.isExtendedByRandom && (
                    <p className="mt-1 font-bold text-indigo-700">
                      ✨ 무작위 표본검사 +5년 자동 연장 적용됨!
                    </p>
                  )}
                </div>
              </div>

              <label className="block space-y-1">
                <span className="font-semibold text-slate-700">비고 / 인정범위 메모</span>
                <textarea
                  rows={2}
                  value={certForm.notes}
                  onChange={(e) => setCertForm((f) => ({ ...f, notes: e.target.value }))}
                  className="w-full rounded-md border p-2"
                />
              </label>

              <div className="flex justify-end gap-2 border-t pt-3">
                <button
                  type="button"
                  onClick={() => setCertModalOpen(false)}
                  className="rounded-md border px-3 py-1.5 font-semibold text-slate-600 hover:bg-slate-50"
                >
                  취소
                </button>
                <button
                  type="submit"
                  disabled={certSaving}
                  className="rounded-md bg-slate-900 px-4 py-1.5 font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {certSaving ? '저장 중...' : '저장 및 연결 SKU 재계산'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ════════════════════════════════════════════════════════════════
          MODAL 2: 해외제조업소 등록 & 갱신일 수정 (30일 기준 미리보기)
         ════════════════════════════════════════════════════════════════ */}
      {mfrModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="해외제조업소 등록 및 수정"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b pb-3">
              <h3 className="text-base font-bold text-slate-900">
                {mfrForm.id ? '해외제조업소 유효기한 갱신 · 수정' : '신규 해외제조업소 등록'}
              </h3>
              <button
                type="button"
                onClick={() => setMfrModalOpen(false)}
                aria-label="닫기"
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveMfr} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">업소 코드 *</span>
                  <input
                    required
                    value={mfrForm.manufacturerCode}
                    onChange={(e) => setMfrForm((f) => ({ ...f, manufacturerCode: e.target.value }))}
                    placeholder="예: CN000013686"
                    className="h-9 w-full rounded-md border px-2.5 font-mono"
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">국가</span>
                  <input
                    value={mfrForm.country}
                    onChange={(e) => setMfrForm((f) => ({ ...f, country: e.target.value }))}
                    className="h-9 w-full rounded-md border px-2.5"
                  />
                </label>

                <label className="space-y-1 sm:col-span-2">
                  <span className="font-semibold text-slate-700">영문 제조업소명</span>
                  <input
                    value={mfrForm.manufacturerNameEn}
                    onChange={(e) => setMfrForm((f) => ({ ...f, manufacturerNameEn: e.target.value }))}
                    className="h-9 w-full rounded-md border px-2.5"
                  />
                </label>

                <label className="space-y-1 sm:col-span-2">
                  <span className="font-semibold text-slate-700">주요 취급 품목군</span>
                  <input
                    value={mfrForm.category}
                    onChange={(e) => setMfrForm((f) => ({ ...f, category: e.target.value }))}
                    className="h-9 w-full rounded-md border px-2.5"
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">최근 연장·갱신일</span>
                  <input
                    type="date"
                    value={mfrForm.lastRenewedAt}
                    onChange={(e) => setMfrForm((f) => ({ ...f, lastRenewedAt: e.target.value }))}
                    className="h-9 w-full rounded-md border px-2.5 font-mono"
                  />
                </label>

                <label className="space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-700">유효만료일 (2년 주기)</span>
                    {mfrForm.lastRenewedAt && (
                      <button
                        type="button"
                        onClick={() =>
                          setMfrForm((f) => ({
                            ...f,
                            expiresAt: addYearsYmd(f.lastRenewedAt, 2) ?? f.expiresAt,
                          }))
                        }
                        className="text-[10px] font-bold text-indigo-700 hover:underline"
                      >
                        갱신일 +2년 적용
                      </button>
                    )}
                  </div>
                  <input
                    type="date"
                    value={mfrForm.expiresAt}
                    onChange={(e) => setMfrForm((f) => ({ ...f, expiresAt: e.target.value }))}
                    className="h-9 w-full rounded-md border px-2.5 font-mono"
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">최근 민원번호</span>
                  <input
                    value={mfrForm.latestCivilAppNo}
                    onChange={(e) => setMfrForm((f) => ({ ...f, latestCivilAppNo: e.target.value }))}
                    className="h-9 w-full rounded-md border px-2.5 font-mono"
                  />
                </label>

                <div className="flex items-end">
                  <div className="w-full rounded-md border bg-slate-50 px-2.5 py-2 text-[11px]">
                    예상 상태:{' '}
                    <strong>
                      {formatManufacturerStatusLabel({
                        status: mfrPreview.status,
                        daysRemaining: mfrPreview.daysRemaining,
                      })}
                    </strong>{' '}
                    ({formatDDay(mfrPreview.daysRemaining)})
                  </div>
                </div>
              </div>

              <label className="block space-y-1">
                <span className="font-semibold text-slate-700">메모 (연장 주의사항 등)</span>
                <textarea
                  rows={2}
                  value={mfrForm.notes}
                  onChange={(e) => setMfrForm((f) => ({ ...f, notes: e.target.value }))}
                  className="w-full rounded-md border p-2"
                />
              </label>

              <div className="flex justify-end gap-2 border-t pt-3">
                <button
                  type="button"
                  onClick={() => setMfrModalOpen(false)}
                  className="rounded-md border px-3 py-1.5 font-semibold text-slate-600 hover:bg-slate-50"
                >
                  취소
                </button>
                <button
                  type="submit"
                  disabled={mfrSaving}
                  className="rounded-md bg-slate-900 px-4 py-1.5 font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {mfrSaving ? '저장 중...' : '저장 및 연결 SKU 재계산'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ════════════════════════════════════════════════════════════════
          MODAL 3: SKU 검역 매핑 추가 & 편집
         ════════════════════════════════════════════════════════════════ */}
      {skuModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="SKU 검역 매핑 등록 및 수정"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b pb-3">
              <h3 className="text-base font-bold text-slate-900">
                {skuForm.id ? 'SKU 검역 매핑 수정' : '신규 SKU 검역 매핑 추가'}
              </h3>
              <button
                type="button"
                onClick={() => setSkuModalOpen(false)}
                aria-label="닫기"
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveSku} className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">품목코드 (SKU) *</span>
                  <input
                    required
                    value={skuForm.sku}
                    onChange={(e) => setSkuForm((f) => ({ ...f, sku: e.target.value }))}
                    placeholder="예: 110344-0001"
                    className="h-9 w-full rounded-md border px-2.5 font-mono"
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">검역 구분</span>
                  <select
                    value={skuForm.quarantineType}
                    onChange={(e) => setSkuForm((f) => ({ ...f, quarantineType: e.target.value }))}
                    className="h-9 w-full rounded-md border bg-white px-2.5"
                  >
                    <option value="식품검역(기구·용기)">식품검역(기구·용기)</option>
                    <option value="식물검역">식물검역</option>
                    <option value="KC인증/안전확인">KC인증/안전확인</option>
                  </select>
                </label>

                <label className="space-y-1 sm:col-span-2">
                  <span className="font-semibold text-slate-700">품목명 *</span>
                  <input
                    required
                    value={skuForm.productName}
                    onChange={(e) => setSkuForm((f) => ({ ...f, productName: e.target.value }))}
                    className="h-9 w-full rounded-md border px-2.5"
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">규격/옵션</span>
                  <input
                    value={skuForm.optionSpec}
                    onChange={(e) => setSkuForm((f) => ({ ...f, optionSpec: e.target.value }))}
                    className="h-9 w-full rounded-md border px-2.5"
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">해외제조업소 코드</span>
                  <input
                    list="quarantine-mfr-codes"
                    value={skuForm.manufacturerCode}
                    onChange={(e) => setSkuForm((f) => ({ ...f, manufacturerCode: e.target.value }))}
                    placeholder="예: CN000021299"
                    className="h-9 w-full rounded-md border px-2.5 font-mono"
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">재질</span>
                  <input
                    value={skuForm.materials}
                    onChange={(e) => setSkuForm((f) => ({ ...f, materials: e.target.value }))}
                    className="h-9 w-full rounded-md border px-2.5"
                  />
                </label>

                <label className="space-y-1">
                  <span className="font-semibold text-slate-700">색상</span>
                  <input
                    value={skuForm.colors}
                    onChange={(e) => setSkuForm((f) => ({ ...f, colors: e.target.value }))}
                    className="h-9 w-full rounded-md border px-2.5"
                  />
                </label>

                <label className="space-y-1 sm:col-span-2">
                  <span className="font-semibold text-slate-700">보유 실적번호 (쉼표로 복수 입력)</span>
                  <input
                    value={skuForm.certReceiptNosText}
                    onChange={(e) => setSkuForm((f) => ({ ...f, certReceiptNosText: e.target.value }))}
                    placeholder="예: 202200067353, 202600164940"
                    className="h-9 w-full rounded-md border px-2.5 font-mono"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="font-semibold text-amber-900">📸 촬영 필수 · 통관 주의사항</span>
                <textarea
                  rows={3}
                  value={skuForm.customsPhotoAndSpecialNotes}
                  onChange={(e) =>
                    setSkuForm((f) => ({ ...f, customsPhotoAndSpecialNotes: e.target.value }))
                  }
                  placeholder="예: 사진 상 커버 및 케이크칼 빼고 촬영 필수 (도자기제로만 신고)"
                  className="w-full rounded-md border border-amber-300 bg-amber-50/40 p-2"
                />
              </label>

              <label className="flex items-center gap-2 font-semibold text-slate-700">
                <input
                  type="checkbox"
                  checked={skuForm.isDiscontinued}
                  onChange={(e) => setSkuForm((f) => ({ ...f, isDiscontinued: e.target.checked }))}
                />
                단종 품목으로 표시
              </label>

              <div className="flex justify-end gap-2 border-t pt-3">
                <button
                  type="button"
                  onClick={() => setSkuModalOpen(false)}
                  className="rounded-md border px-3 py-1.5 font-semibold text-slate-600 hover:bg-slate-50"
                >
                  취소
                </button>
                <button
                  type="submit"
                  disabled={skuSaving}
                  className="rounded-md bg-slate-900 px-4 py-1.5 font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {skuSaving ? '저장 중...' : '저장'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <datalist id="quarantine-mfr-codes">
        {data.manufacturers.map((m) => (
          <option key={m.manufacturerCode} value={m.manufacturerCode}>
            {m.manufacturerNameEn}
          </option>
        ))}
      </datalist>
    </div>
  )
}
