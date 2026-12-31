'use client'

import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  Building2,
  Camera,
  CheckCircle2,
  ChevronRight,
  Layers,
  Package,
  Pencil,
  Search,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import {
  formatDDay,
  isManufacturerRenewalDue,
  type QuarantineCertificationView,
  type QuarantineManufacturerView,
  type QuarantineSkuMappingView,
} from '@/lib/purchasing/quarantine-types'
import {
  MATERIAL_GROUP_META,
  type ColorGroupKey,
  type MaterialColorBucket,
  type MaterialGroupKey,
  type MaterialGroupNode,
  type MaterialTreeSkuItem,
  type QuarantineMaterialTree,
} from '@/lib/purchasing/quarantine-material-tree'

type TreeStatusFilter = 'all' | 'valid' | 'attention'

interface MaterialColorExplorerProps {
  tree: QuarantineMaterialTree
  certifications: QuarantineCertificationView[]
  canEdit: boolean
  onEditCert: (cert: QuarantineCertificationView) => void
  onEditSku: (sku: QuarantineSkuMappingView) => void
}

function getCertBadgeClass(status: string): string {
  switch (status) {
    case '유효':
      return 'border-emerald-200 bg-emerald-50 text-emerald-800'
    case '만료임박(90일내)':
      return 'border-orange-300 bg-orange-50 text-orange-900'
    case '갱신예정(180일내)':
      return 'border-amber-300 bg-amber-50 text-amber-900'
    case '만료':
      return 'border-red-300 bg-red-50 text-red-800'
    default:
      return 'border-slate-200 bg-slate-50 text-slate-700'
  }
}

function getMfrDisplayInfo(
  mfr: QuarantineManufacturerView | null,
  fallbackCode: string | null,
  fallbackStatus: string | null,
  fallbackDays: number | null,
) {
  const status = mfr?.status ?? fallbackStatus ?? '미지정'
  const days = mfr?.daysRemaining ?? fallbackDays
  const expiresAt = mfr?.expiresAt ?? null
  const code = mfr?.manufacturerCode ?? fallbackCode

  if (status === '만료') {
    return {
      code,
      name: mfr?.manufacturerNameEn ?? '',
      expiresAt,
      days,
      label: `업소 만료 (${formatDDay(days)})`,
      badgeClass: 'border-red-300 bg-red-50 text-red-800',
    }
  }
  if (isManufacturerRenewalDue(status, days)) {
    return {
      code,
      name: mfr?.manufacturerNameEn ?? '',
      expiresAt,
      days,
      label: `갱신 필요 (${formatDDay(days)})`,
      badgeClass: 'border-red-300 bg-red-50 text-red-800 font-bold',
    }
  }
  if (status.includes('공유코드')) {
    return {
      code,
      name: mfr?.manufacturerNameEn ?? '',
      expiresAt,
      days,
      label: '공유코드(정상)',
      badgeClass: 'border-indigo-200 bg-indigo-50 text-indigo-800',
    }
  }
  if (status === '유효') {
    return {
      code,
      name: mfr?.manufacturerNameEn ?? '',
      expiresAt,
      days,
      label: expiresAt ? `정상 (${expiresAt})` : '정상(유효)',
      badgeClass: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    }
  }
  return {
    code,
    name: mfr?.manufacturerNameEn ?? '',
    expiresAt,
    days,
    label: status,
    badgeClass: 'border-slate-200 bg-slate-50 text-slate-600',
  }
}

export function MaterialColorExplorer({
  tree,
  certifications,
  canEdit,
  onEditCert,
  onEditSku,
}: MaterialColorExplorerProps) {
  const [searchQuery, setSearchQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<TreeStatusFilter>('all')
  const [photoOnly, setPhotoOnly] = useState(false)
  const [selectedMaterial, setSelectedMaterial] = useState<MaterialGroupKey | null>(
    tree.groups[0]?.materialGroup ?? null,
  )
  const [selectedColor, setSelectedColor] = useState<ColorGroupKey | 'all'>('all')
  const [selectedSubPlastic, setSelectedSubPlastic] = useState<string>('all')
  const [detailSku, setDetailSku] = useState<{
    item: MaterialTreeSkuItem
    materialLabel: string
    colorLabel: string
    swatchCss: string
    borderCss: string
  } | null>(null)

  const certByReceipt = useMemo(
    () => new Map(certifications.map((c) => [c.receiptNo, c])),
    [certifications],
  )

  // Apply search / status / photo filters across the entire tree so stage 1/2/3 counts stay in sync
  const filteredGroups = useMemo<MaterialGroupNode[]>(() => {
    const q = searchQuery.trim().toLowerCase()

    const out: MaterialGroupNode[] = []
    for (const group of tree.groups) {
      const groupMatchesQuery =
        !q
        || group.label.toLowerCase().includes(q)
        || group.shortLabel.toLowerCase().includes(q)
        || group.description.toLowerCase().includes(q)

      const nextColors: MaterialColorBucket[] = []
      const groupCertSet = new Set<string>()
      const groupValidCertSet = new Set<string>()
      const groupRandomCertSet = new Set<string>()
      const groupSkuSet = new Set<string>()
      const groupValidSkuSet = new Set<string>()
      const groupAttnSkuSet = new Set<string>()
      const groupPhotoSet = new Set<string>()
      const groupRowSet = new Set<string>()

      for (const bucket of group.colors) {
        const bucketMatchesQuery =
          groupMatchesQuery
          || bucket.label.toLowerCase().includes(q)
          || bucket.shortLabel.toLowerCase().includes(q)
          || bucket.rawColorTags.some((t) => t.toLowerCase().includes(q))

        const filteredCerts = bucket.certifications.filter((item) => {
          if (photoOnly) return false
          if (statusFilter === 'valid' && !item.isValid) return false
          if (statusFilter === 'attention' && item.isValid) return false
          if (group.materialGroup === 'other_plastic' && selectedSubPlastic !== 'all') {
            if (!item.subPlasticTags.includes(selectedSubPlastic)) return false
          }
          if (bucketMatchesQuery) return true
          const hay = [
            item.cert.receiptNo,
            item.cert.approvalNo,
            item.cert.manufacturerCode,
            item.cert.manufacturerNameEn,
            item.cert.materialColorGroup,
            item.cert.productNameKo,
            item.cert.productNameEn,
            item.cert.notes,
            ...item.rawMaterialTags,
            ...item.rawColorTags,
            ...item.partLabels,
            ...item.cert.linkedSkus,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
          return hay.includes(q)
        })

        const filteredSkus = bucket.skus.filter((item) => {
          if (photoOnly && !(item.mapping.hasSpecialPhotoNote && !item.mapping.isDiscontinued)) {
            return false
          }
          if (statusFilter === 'valid' && !item.hasValidCert) return false
          if (statusFilter === 'attention' && !item.needsCertCheck) return false
          if (group.materialGroup === 'other_plastic' && selectedSubPlastic !== 'all') {
            if (!item.subPlasticTags.includes(selectedSubPlastic)) return false
          }
          if (bucketMatchesQuery) return true
          const hay = [
            item.mapping.sku,
            item.mapping.productName,
            item.mapping.optionSpec,
            item.mapping.materials,
            item.mapping.colors,
            item.mapping.manufacturerCode,
            item.mapping.manufacturerNameEn,
            item.mapping.customsPhotoAndSpecialNotes,
            ...item.rawMaterialTags,
            ...item.rawColorTags,
            ...item.partLabels,
            ...item.mapping.certReceiptNos,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
          return hay.includes(q)
        })

        if (filteredCerts.length === 0 && filteredSkus.length === 0) continue

        // When photoOnly is active, still display certs that belong to matched SKUs so context is visible
        const displayCerts = photoOnly
          ? bucket.certifications.filter((c) =>
              filteredSkus.some(
                (s) =>
                  s.matchedPartCertifications.some((p) => p.receiptNo === c.cert.receiptNo)
                  || s.mapping.certReceiptNos.includes(c.cert.receiptNo),
              ),
            )
          : filteredCerts

        const bucketUniqueSkus = new Set<string>()
        const bucketValidSkus = new Set<string>()
        const bucketAttnSkus = new Set<string>()
        let bucketPhotoCount = 0

        for (const s of filteredSkus) {
          bucketUniqueSkus.add(s.mapping.sku)
          groupSkuSet.add(s.mapping.sku)
          groupRowSet.add(s.mapping.id)
          if (s.hasValidCert) {
            bucketValidSkus.add(s.mapping.sku)
            groupValidSkuSet.add(s.mapping.sku)
          }
          if (s.needsCertCheck) {
            bucketAttnSkus.add(s.mapping.sku)
            groupAttnSkuSet.add(s.mapping.sku)
          }
          if (s.mapping.hasSpecialPhotoNote && !s.mapping.isDiscontinued) {
            bucketPhotoCount += 1
            groupPhotoSet.add(s.mapping.id)
          }
        }

        for (const c of displayCerts) {
          groupCertSet.add(c.cert.receiptNo)
          if (c.isValid) groupValidCertSet.add(c.cert.receiptNo)
          if (c.cert.isExtendedByRandom) groupRandomCertSet.add(c.cert.receiptNo)
        }

        nextColors.push({
          ...bucket,
          certifications: displayCerts,
          validCertCount: displayCerts.filter((c) => c.isValid).length,
          randomExtendedCertCount: displayCerts.filter((c) => c.cert.isExtendedByRandom).length,
          skus: filteredSkus,
          uniqueSkuCount: bucketUniqueSkus.size,
          validSkuCount: bucketValidSkus.size,
          attentionSkuCount: bucketAttnSkus.size,
          photoNoteSkuCount: bucketPhotoCount,
        })
      }

      if (nextColors.length === 0) continue

      out.push({
        ...group,
        colors: nextColors,
        colorCount: nextColors.length,
        totalCertCount: groupCertSet.size,
        validCertCount: groupValidCertSet.size,
        randomExtendedCertCount: groupRandomCertSet.size,
        totalSkuRowsCount: groupRowSet.size,
        uniqueSkuCount: groupSkuSet.size,
        validSkuCount: groupValidSkuSet.size,
        attentionSkuCount: groupAttnSkuSet.size,
        photoNoteSkuCount: groupPhotoSet.size,
      })
    }

    return out
  }, [tree.groups, searchQuery, statusFilter, photoOnly, selectedSubPlastic])

  // Ensure an active material group is always selected when data exists
  const activeGroup = useMemo(() => {
    if (filteredGroups.length === 0) return null
    const found = filteredGroups.find((g) => g.materialGroup === selectedMaterial)
    return found ?? filteredGroups[0]
  }, [filteredGroups, selectedMaterial])

  const activeColorKey: ColorGroupKey | 'all' = useMemo(() => {
    if (!activeGroup || selectedColor === 'all') return 'all'
    return activeGroup.colors.some((c) => c.colorGroup === selectedColor) ? selectedColor : 'all'
  }, [activeGroup, selectedColor])

  const visibleBuckets = useMemo(() => {
    if (!activeGroup) return []
    if (activeColorKey === 'all') return activeGroup.colors
    return activeGroup.colors.filter((c) => c.colorGroup === activeColorKey)
  }, [activeGroup, activeColorKey])

  // Original sub-plastic tags for 'other_plastic' so chips stay clickable even after narrowing
  const allOtherPlasticTags = useMemo(
    () => tree.groups.find((g) => g.materialGroup === 'other_plastic')?.subPlasticTags ?? [],
    [tree.groups],
  )

  function handleSelectMaterial(key: MaterialGroupKey) {
    setSelectedMaterial(key)
    setSelectedColor('all')
    if (key !== 'other_plastic') {
      setSelectedSubPlastic('all')
    }
  }

  return (
    <div className="min-w-0 overflow-x-hidden space-y-4">
      {/* ─── TOP QUICK FILTER BAR ─── */}
      <div className="flex flex-col gap-2.5 rounded-xl border border-slate-200 bg-white p-3 shadow-2xs sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="relative min-w-0 w-full flex-1 sm:min-w-[240px] sm:max-w-xl">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="재질, 색상, 상품명, SKU, 해외제조업소(CN...), 실적번호 즉시 검색..."
            aria-label="재질·색상·제품 즉시 검색"
            className="h-10 w-full rounded-lg border border-slate-300 bg-slate-50/50 pl-9 pr-3 text-xs focus:border-slate-500 focus:bg-white focus:outline-none sm:h-9"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="인증 상태 필터"
            className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-xs"
          >
            {(
              [
                ['all', '전체'],
                ['valid', '유효 인증만'],
                ['attention', '만료·확인필요'],
              ] as Array<[TreeStatusFilter, string]>
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`min-h-[36px] rounded-md px-2.5 py-1 font-semibold transition-colors sm:min-h-[32px] ${
                  statusFilter === key
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setPhotoOnly((v) => !v)}
            className={`inline-flex min-h-[38px] items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors sm:min-h-[34px] ${
              photoOnly
                ? 'border-amber-600 bg-amber-600 text-white'
                : 'border-amber-200 bg-amber-50/80 text-amber-900 hover:bg-amber-100'
            }`}
          >
            <Camera className="h-3.5 w-3.5 shrink-0" />
            촬영주의 ({tree.stats.specialPhotoNoteRowCount})
          </button>
        </div>
      </div>

      {/* ─── STAGE 1: 1단계 재질 선택 카드 바 ─── */}
      <section aria-label="1단계 재질 선택" className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex flex-wrap items-center gap-1.5 text-xs font-bold tracking-wide text-slate-600">
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[10px] font-extrabold text-white">
              1
            </span>
            <span>재질별 선택</span>
            <span className="font-normal text-slate-400">
              · {filteredGroups.length}개 재질 · {tree.stats.uniqueSkuCount} SKU · 인증 {tree.stats.totalCertifications}건
            </span>
          </h2>
        </div>

        {filteredGroups.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-10 text-center text-sm text-slate-500">
            검색·필터 조건에 일치하는 재질 또는 인증 제품이 없습니다.
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
            {filteredGroups.map((group) => {
              const isSelected = activeGroup?.materialGroup === group.materialGroup
              const meta = MATERIAL_GROUP_META[group.materialGroup]
              return (
                <button
                  key={group.materialGroup}
                  type="button"
                  aria-pressed={isSelected}
                  data-testid={`material-card-${group.materialGroup}`}
                  onClick={() => handleSelectMaterial(group.materialGroup)}
                  className={`group flex min-h-[84px] min-w-0 flex-col justify-between rounded-xl border p-2.5 text-left transition-all sm:p-3 ${
                    isSelected
                      ? `${meta.activeBorderClass} shadow-sm ring-2 ring-slate-900/10`
                      : 'border-slate-200 bg-white text-slate-900 hover:border-slate-400 hover:bg-slate-50/70'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-start justify-between gap-1">
                      <span className="text-xs font-extrabold leading-snug break-keep">
                        {group.label}
                      </span>
                      {group.randomExtendedCertCount > 0 && (
                        <span
                          className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                            isSelected
                              ? 'bg-white/20 text-white'
                              : 'bg-indigo-100 text-indigo-800'
                          }`}
                        >
                          +5년 {group.randomExtendedCertCount}
                        </span>
                      )}
                    </div>
                    <p
                      className={`mt-1 line-clamp-1 text-[10px] ${
                        isSelected ? 'text-white/80' : 'text-slate-500'
                      }`}
                    >
                      {group.rawMaterialTags.slice(0, 4).join(' · ') || group.description}
                    </p>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-1 text-[10px] font-semibold sm:text-[11px]">
                    <span
                      className={`rounded-md px-1.5 py-0.5 ${
                        isSelected ? 'bg-white/15 text-white' : 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      색상 {group.colorCount}
                    </span>
                    <span
                      className={`rounded-md px-1.5 py-0.5 ${
                        isSelected
                          ? 'bg-white/15 text-white'
                          : group.validCertCount > 0
                            ? 'bg-emerald-50 text-emerald-800'
                            : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      유효 {group.validCertCount}
                    </span>
                    <span
                      className={`rounded-md px-1.5 py-0.5 ${
                        isSelected ? 'bg-white/25 text-white font-bold' : 'bg-sky-50 text-sky-900 font-bold'
                      }`}
                    >
                      제품 {group.uniqueSkuCount}종
                    </span>
                  </div>
                </button>
              )
            })}
          </div>
        )}
      </section>

      {/* ─── STAGE 2: 2단계 선택한 재질의 보유 색상 스와치 바 ─── */}
      {activeGroup && (
        <section
          aria-label="2단계 색상별 선택"
          className="min-w-0 rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2.5 sm:p-3.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[10px] font-extrabold text-white">
                2
              </span>
              <h3 className="text-sm font-bold text-slate-900">
                {activeGroup.label} — 보유 색상별 필터
              </h3>
              <span className="text-xs text-slate-500">
                색상 {activeGroup.colorCount}종 · 인증 {activeGroup.totalCertCount}건 (유효 {activeGroup.validCertCount}건) · 제품 {activeGroup.uniqueSkuCount}종
              </span>
            </div>

            {/* Sub-plastic filter chips when 'other_plastic' is active */}
            {activeGroup.materialGroup === 'other_plastic' && allOtherPlasticTags.length > 1 && (
              <div className="flex flex-wrap items-center gap-1 text-[11px]">
                <span className="font-semibold text-slate-500">세부 수지:</span>
                <button
                  type="button"
                  onClick={() => setSelectedSubPlastic('all')}
                  className={`min-h-[32px] rounded-md border px-2 py-0.5 font-semibold ${
                    selectedSubPlastic === 'all'
                      ? 'border-violet-700 bg-violet-700 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  전체
                </button>
                {allOtherPlasticTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setSelectedSubPlastic(tag)}
                    className={`min-h-[32px] rounded-md border px-2 py-0.5 font-semibold ${
                      selectedSubPlastic === tag
                        ? 'border-violet-700 bg-violet-700 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {tag}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:flex-wrap md:overflow-visible md:pb-0">
            <button
              type="button"
              aria-pressed={activeColorKey === 'all'}
              onClick={() => setSelectedColor('all')}
              className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors ${
                activeColorKey === 'all'
                  ? 'border-slate-900 bg-slate-900 text-white shadow-2xs'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Layers className="h-3.5 w-3.5 shrink-0" />
              전체 색상 보기
              <span className="opacity-80">
                ({activeGroup.colorCount}색상 · 제품 {activeGroup.uniqueSkuCount}종)
              </span>
            </button>

            {activeGroup.colors.map((bucket) => {
              const isSelected = activeColorKey === bucket.colorGroup
              return (
                <button
                  key={bucket.colorGroup}
                  type="button"
                  aria-pressed={isSelected}
                  data-testid={`color-chip-${bucket.colorGroup}`}
                  onClick={() => setSelectedColor(bucket.colorGroup)}
                  className={`inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-semibold transition-all ${
                    isSelected
                      ? 'border-slate-900 bg-slate-900 text-white shadow-2xs'
                      : 'border-slate-200 bg-white text-slate-800 hover:border-slate-400 hover:bg-slate-50'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className="h-3.5 w-3.5 shrink-0 rounded-full border"
                    style={{
                      background: bucket.swatchCss,
                      borderColor: isSelected ? '#FFFFFF' : bucket.borderCss,
                    }}
                  />
                  <span>{bucket.label}</span>
                  <span
                    className={`text-[11px] font-medium ${
                      isSelected ? 'text-slate-200' : 'text-slate-500'
                    }`}
                  >
                    (인증 {bucket.certifications.length}건 · 제품 {bucket.uniqueSkuCount}종)
                  </span>
                </button>
              )
            })}
          </div>
        </section>
      )}

      {/* ─── STAGE 3: 3단계 해당 재질 × 색상 인증 원장 & 인증받은 제품(SKU) ─── */}
      {activeGroup && visibleBuckets.length > 0 && (
        <section aria-label="3단계 인증 원장 및 인증받은 제품" className="min-w-0 space-y-4">
          <div className="flex items-center gap-1.5 text-xs font-bold tracking-wide text-slate-600">
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[10px] font-extrabold text-white">
              3
            </span>
            <span className="min-w-0 truncate">
              {activeGroup.shortLabel}
              {activeColorKey !== 'all'
                ? ` → ${visibleBuckets[0]?.label}`
                : ` · 전체 ${visibleBuckets.length}개 색상`}
              {' '}인증 원장 및 인증 제품
            </span>
          </div>

          {visibleBuckets.map((bucket) => (
            <div
              key={`${activeGroup.materialGroup}-${bucket.colorGroup}`}
              data-testid={`color-section-${bucket.colorGroup}`}
              className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xs"
            >
              {/* Color Room Header */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/90 px-3.5 py-2.5 sm:px-4">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="h-4 w-4 shrink-0 rounded-full border shadow-2xs"
                    style={{ background: bucket.swatchCss, borderColor: bucket.borderCss }}
                  />
                  <h4 className="text-sm font-extrabold text-slate-900">
                    {activeGroup.shortLabel} · {bucket.label}
                  </h4>
                  {bucket.rawColorTags.length > 0 && (
                    <span className="max-w-full truncate rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600">
                      원문: {bucket.rawColorTags.slice(0, 5).join(', ')}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
                  <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-emerald-800">
                    유효 인증 {bucket.validCertCount} / {bucket.certifications.length}건
                  </span>
                  {bucket.randomExtendedCertCount > 0 && (
                    <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-indigo-800">
                      ✨ 무작위 +5년 {bucket.randomExtendedCertCount}건
                    </span>
                  )}
                  <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-sky-900">
                    연결 제품 {bucket.uniqueSkuCount} SKU ({bucket.skus.length}행)
                  </span>
                  {bucket.photoNoteSkuCount > 0 && (
                    <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-amber-900">
                      📸 촬영주의 {bucket.photoNoteSkuCount}건
                    </span>
                  )}
                </div>
              </div>

              <div className="divide-y divide-slate-100 p-3 space-y-4 sm:p-4">
                {/* Part 3A: 보유 식약처 인증 원장 */}
                <div className="min-w-0 space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                    <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
                    보유 식약처 인증 원장 ({bucket.certifications.length}건)
                  </div>

                  {bucket.certifications.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-amber-300 bg-amber-50/60 px-3 py-2 text-xs text-amber-900">
                      이 재질·색상에 직접 등록된 식약처 인증서가 없습니다. 아래 제품의 통관 상태 및 실적번호를 확인해 주세요.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
                      {bucket.certifications.map((item) => {
                        const { cert, manufacturer } = item
                        const mfrInfo = getMfrDisplayInfo(
                          manufacturer,
                          cert.manufacturerCode,
                          manufacturer?.status ?? null,
                          manufacturer?.daysRemaining ?? null,
                        )
                        const displayName = [cert.productNameKo, cert.productNameEn]
                          .map((s) => s?.trim())
                          .filter((s) => s && s !== ',')
                          .join(' / ')

                        return (
                          <article
                            key={`${bucket.colorGroup}-${cert.id}`}
                            className={`min-w-0 rounded-lg border p-3 text-xs ${
                              cert.isExtendedByRandom
                                ? 'border-indigo-200 bg-indigo-50/30'
                                : cert.status === '만료'
                                  ? 'border-slate-200 bg-slate-50/60 opacity-90'
                                  : 'border-slate-200 bg-white'
                            }`}
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                <span
                                  className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${getCertBadgeClass(
                                    cert.status,
                                  )}`}
                                >
                                  {cert.status}
                                </span>
                                <span className="font-mono text-xs font-extrabold text-slate-900 break-all">
                                  {cert.receiptNo}
                                </span>
                                {cert.approvalNo && (
                                  <span className="font-mono text-[10px] text-slate-500 break-all">
                                    ({cert.approvalNo})
                                  </span>
                                )}
                                {cert.isExtendedByRandom && (
                                  <span className="inline-flex items-center gap-0.5 rounded-full bg-indigo-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                    <Sparkles className="h-2.5 w-2.5" />
                                    무작위 +5년 연장
                                  </span>
                                )}
                                {cert.is100kgQualified && (
                                  <span className="rounded-full bg-teal-700 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                    100kg 실적
                                  </span>
                                )}
                              </div>

                              {canEdit && (
                                <button
                                  type="button"
                                  onClick={() => onEditCert(cert)}
                                  className="inline-flex min-h-[30px] shrink-0 items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-50"
                                >
                                  <Pencil className="h-2.5 w-2.5" />
                                  수정
                                </button>
                              )}
                            </div>

                            {/* Product name & original material/part tags */}
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                              {displayName && (
                                <span className="font-semibold text-slate-800 break-words">
                                  {displayName}
                                </span>
                              )}
                              {item.rawMaterialTags.map((tag) => (
                                <span
                                  key={tag}
                                  className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700"
                                >
                                  {tag}
                                </span>
                              ))}
                              {item.partLabels.map((part) => (
                                <span
                                  key={part}
                                  className="rounded bg-sky-100/80 px-1.5 py-0.5 text-[10px] font-semibold text-sky-900"
                                >
                                  부위: {part}
                                </span>
                              ))}
                            </div>

                            {/* Manufacturer line */}
                            {mfrInfo.code && (
                              <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                                <Building2 className="h-3 w-3 shrink-0 text-slate-400" />
                                <span className="font-mono font-bold text-slate-800">{mfrInfo.code}</span>
                                {mfrInfo.name && (
                                  <span className="max-w-full truncate text-slate-500 sm:max-w-[230px]">
                                    {mfrInfo.name}
                                  </span>
                                )}
                                <span
                                  className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${mfrInfo.badgeClass}`}
                                >
                                  {mfrInfo.label}
                                </span>
                              </div>
                            )}

                            {/* Expiry dates & reuse count */}
                            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200/80 bg-slate-50/80 px-2.5 py-1.5 text-[11px]">
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                                <span className="text-slate-600">
                                  최초정밀{' '}
                                  <strong className="font-mono text-slate-800">
                                    {cert.approvedAt ?? '-'}
                                  </strong>
                                  {' → '}
                                  <span className="font-mono">{cert.initialExpiresAt ?? '-'}</span>
                                </span>
                                <span
                                  className={
                                    cert.isExtendedByRandom
                                      ? 'font-bold text-indigo-800'
                                      : 'font-semibold text-slate-900'
                                  }
                                >
                                  최종만기{' '}
                                  <strong className="font-mono">{cert.effectiveExpiresAt ?? '-'}</strong>{' '}
                                  ({formatDDay(cert.daysRemaining)})
                                </span>
                              </div>
                              <span className="text-[10px] font-semibold text-slate-500">
                                재사용 {cert.customsReuseCount}회
                              </span>
                            </div>
                          </article>
                        )
                      })}
                    </div>
                  )}
                </div>

                {/* Part 3B: 인증받은 우리 제품(SKU) 리스트 */}
                <div className="min-w-0 space-y-2 pt-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                      <Package className="h-4 w-4 shrink-0 text-sky-600" />
                      인증받은 우리 제품 ({bucket.uniqueSkuCount} SKU · {bucket.skus.length}행)
                    </div>
                    <span className="text-[10px] text-slate-400">제품 터치 시 상세 보기</span>
                  </div>

                  {bucket.skus.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50/60 px-3 py-2 text-xs text-slate-500">
                      현재 이 재질·색상에 직접 매핑된 활성 SKU가 없습니다 (신상품 소싱 시 위 인증 실적 재사용 검토 가능).
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {bucket.skus.map((item) => {
                        const { mapping, manufacturer, matchedPartCertifications } = item
                        const mfrInfo = getMfrDisplayInfo(
                          manufacturer,
                          mapping.manufacturerCode,
                          mapping.manufacturerStatus,
                          mapping.manufacturerDaysRemaining,
                        )

                        return (
                          <article
                            key={`${bucket.colorGroup}-${mapping.id}-${mapping.rowNo}`}
                            className={`min-w-0 rounded-lg border px-3 py-2.5 text-xs transition-colors ${
                              mapping.isDiscontinued
                                ? 'border-slate-200 bg-slate-50/80 text-slate-500'
                                : item.needsCertCheck
                                  ? 'border-l-4 border-amber-200 border-l-amber-500 bg-white'
                                  : 'border-slate-200 bg-white hover:border-slate-300'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setDetailSku({
                                    item,
                                    materialLabel: activeGroup.label,
                                    colorLabel: bucket.label,
                                    swatchCss: bucket.swatchCss,
                                    borderCss: bucket.borderCss,
                                  })
                                }
                                className="min-w-0 flex-1 text-left"
                              >
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {item.hasValidCert ? (
                                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                                      <CheckCircle2 className="h-3 w-3 shrink-0" />
                                      {mapping.overallClearanceStatus}
                                    </span>
                                  ) : item.needsCertCheck ? (
                                    <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                                      <AlertTriangle className="h-3 w-3 shrink-0" />
                                      ⚠️ 실적만료 / 번호확인 필요 ({mapping.overallClearanceStatus})
                                    </span>
                                  ) : (
                                    <span className="rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-700">
                                      {mapping.overallClearanceStatus}
                                    </span>
                                  )}

                                  <span className="font-mono text-xs font-extrabold text-slate-900">
                                    {mapping.sku}
                                  </span>
                                  <span className="text-xs font-bold text-slate-900 break-words">
                                    {mapping.productName}
                                  </span>
                                  {mapping.optionSpec && (
                                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                                      {mapping.optionSpec}
                                    </span>
                                  )}

                                  {/* Part / Original material-color tags */}
                                  {item.partLabels.map((part) => (
                                    <span
                                      key={part}
                                      className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-900"
                                    >
                                      부위: {part}
                                    </span>
                                  ))}
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                                    {item.rawMaterialTags.join('·')} / {item.rawColorTags.join('·')}
                                  </span>
                                </div>
                              </button>

                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  aria-label={`${mapping.sku} 상세 보기`}
                                  onClick={() =>
                                    setDetailSku({
                                      item,
                                      materialLabel: activeGroup.label,
                                      colorLabel: bucket.label,
                                      swatchCss: bucket.swatchCss,
                                      borderCss: bucket.borderCss,
                                    })
                                  }
                                  className="inline-flex min-h-[32px] items-center gap-0.5 rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                                >
                                  상세
                                  <ChevronRight className="h-3 w-3" />
                                </button>
                                {canEdit && (
                                  <button
                                    type="button"
                                    onClick={() => onEditSku(mapping)}
                                    className="inline-flex min-h-[32px] items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[10px] font-semibold text-slate-600 hover:bg-slate-50"
                                  >
                                    <Pencil className="h-2.5 w-2.5" />
                                    편집
                                  </button>
                                )}
                              </div>
                            </div>

                            {/* Linked Manufacturer & Matched Cert Chips */}
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                              {mfrInfo.code && (
                                <span className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] text-slate-700">
                                  <Building2 className="h-3 w-3 shrink-0 text-slate-400" />
                                  <span className="font-mono font-semibold">{mfrInfo.code}</span>
                                  <span className={`rounded px-1 font-semibold ${mfrInfo.badgeClass}`}>
                                    {mfrInfo.label}
                                  </span>
                                </span>
                              )}

                              {matchedPartCertifications.length > 0 ? (
                                matchedPartCertifications.map((part, idx) => (
                                  <span
                                    key={`${part.receiptNo}-${idx}`}
                                    className={`inline-flex flex-wrap items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-semibold ${getCertBadgeClass(
                                      part.status,
                                    )}`}
                                  >
                                    <span className="font-mono font-bold">{part.receiptNo}</span>
                                    <span>만기 {part.expiresAt ?? '미상'}</span>
                                    {(part.isExtendedByRandom || part.randomRcno) && (
                                      <span className="rounded bg-indigo-600 px-1 text-[9px] font-bold text-white">
                                        +5년
                                      </span>
                                    )}
                                  </span>
                                ))
                              ) : mapping.certReceiptNos.length > 0 ? (
                                mapping.certReceiptNos.map((rc) => (
                                  <span
                                    key={rc}
                                    className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10px] text-slate-700"
                                  >
                                    {rc}
                                  </span>
                                ))
                              ) : (
                                <span className="text-[10px] font-medium text-amber-700">
                                  연결 실적번호 미기재
                                </span>
                              )}
                            </div>

                            {/* Lossless Special Customs Photo Notes Callout (144 rows preserved!) */}
                            {mapping.hasSpecialPhotoNote && mapping.customsPhotoAndSpecialNotes && (
                              <div className="mt-2 rounded-md border border-amber-300 bg-amber-50/90 px-2.5 py-1.5 text-[11px] text-amber-950">
                                <span className="mr-1.5 inline-flex items-center gap-1 font-bold text-amber-900">
                                  <Camera className="h-3 w-3 shrink-0" />
                                  촬영·통관 특이사항:
                                </span>
                                <span className="whitespace-pre-line break-words font-medium">
                                  {mapping.customsPhotoAndSpecialNotes}
                                </span>
                              </div>
                            )}
                          </article>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </section>
      )}

      {/* ─── MOBILE FULLSCREEN / DESKTOP SLIDE-OVER PRODUCT DETAIL SHEET ─── */}
      {detailSku && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="인증 제품 상세 정보"
          data-testid="sku-detail-sheet"
          className="fixed inset-0 z-50 flex justify-end bg-black/40"
        >
          <div className="fixed inset-0 z-50 flex flex-col bg-white lg:static lg:h-full lg:w-[500px] lg:border-l lg:border-slate-200 lg:shadow-2xl">
            {/* Sticky Top Bar with [← 목록으로] */}
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-3">
              <button
                type="button"
                onClick={() => setDetailSku(null)}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-100"
              >
                <ArrowLeft className="h-4 w-4" />
                목록으로
              </button>

              <div className="flex items-center gap-2">
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = detailSku.item.mapping
                      setDetailSku(null)
                      onEditSku(target)
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    SKU 편집
                  </button>
                )}
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
              {/* Material x Color Context Pill */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-slate-800">
                  <span
                    aria-hidden="true"
                    className="h-3 w-3 rounded-full border"
                    style={{ background: detailSku.swatchCss, borderColor: detailSku.borderCss }}
                  />
                  {detailSku.materialLabel} → {detailSku.colorLabel}
                </span>
                <span
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-bold ${
                    detailSku.item.hasValidCert
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'border-amber-300 bg-amber-50 text-amber-900'
                  }`}
                >
                  {detailSku.item.mapping.overallClearanceStatus}
                </span>
              </div>

              {/* Product Title & Specs */}
              <div className="space-y-1">
                <p className="font-mono text-xs font-bold text-slate-500">
                  {detailSku.item.mapping.sku} · {detailSku.item.mapping.quarantineType}
                </p>
                <h3 className="text-base font-extrabold text-slate-900">
                  {detailSku.item.mapping.productName}
                </h3>
                {detailSku.item.mapping.optionSpec && (
                  <p className="text-xs text-slate-600">
                    옵션/규격: <strong>{detailSku.item.mapping.optionSpec}</strong>
                  </p>
                )}
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {detailSku.item.partLabels.map((part) => (
                    <span
                      key={part}
                      className="rounded border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-900"
                    >
                      적용 부위: {part}
                    </span>
                  ))}
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                    원문 재질·색상: {detailSku.item.rawMaterialTags.join('·')} / {detailSku.item.rawColorTags.join('·')}
                  </span>
                </div>
              </div>

              {/* Manufacturer Info */}
              {(() => {
                const mfrInfo = getMfrDisplayInfo(
                  detailSku.item.manufacturer,
                  detailSku.item.mapping.manufacturerCode,
                  detailSku.item.mapping.manufacturerStatus,
                  detailSku.item.mapping.manufacturerDaysRemaining,
                )
                return (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-bold text-slate-800">
                        <Building2 className="h-4 w-4 text-slate-500" />
                        해외제조업소
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${mfrInfo.badgeClass}`}
                      >
                        {mfrInfo.label}
                      </span>
                    </div>
                    {mfrInfo.code ? (
                      <>
                        <p className="font-mono font-bold text-slate-900">{mfrInfo.code}</p>
                        {mfrInfo.name && <p className="text-slate-700 break-words">{mfrInfo.name}</p>}
                        {mfrInfo.expiresAt && (
                          <p className="text-[11px] text-slate-500">
                            유효만료일: <span className="font-mono font-semibold text-slate-800">{mfrInfo.expiresAt}</span> ({formatDDay(mfrInfo.days)})
                          </p>
                        )}
                      </>
                    ) : (
                      <p className="text-slate-500">지정된 해외제조업소 없음</p>
                    )}
                  </div>
                )
              })()}

              {/* Full Certification Ledgers */}
              <div className="space-y-2">
                <h4 className="flex items-center gap-1.5 font-bold text-slate-800">
                  <ShieldCheck className="h-4 w-4 text-emerald-600" />
                  연결된 식약처 인증 원장 ({detailSku.item.mapping.partCertifications.length}건)
                </h4>
                {detailSku.item.mapping.partCertifications.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-amber-300 bg-amber-50/70 p-3 text-amber-900">
                    등록된 실적 접수번호가 없습니다. 신규 정밀검사 또는 실적번호 확인이 필요합니다.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {detailSku.item.mapping.partCertifications.map((part, idx) => {
                      const fullCert = certByReceipt.get(part.receiptNo)
                      return (
                        <div
                          key={`${part.receiptNo}-${idx}`}
                          className={`rounded-lg border p-3 space-y-1.5 ${
                            part.isExtendedByRandom || part.randomRcno
                              ? 'border-indigo-200 bg-indigo-50/40'
                              : 'border-slate-200 bg-white'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${getCertBadgeClass(
                                  part.status,
                                )}`}
                              >
                                {part.status}
                              </span>
                              <span className="font-mono font-extrabold text-slate-900">
                                {part.receiptNo}
                              </span>
                              {(part.isExtendedByRandom || part.randomRcno) && (
                                <span className="rounded-full bg-indigo-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                  ✨ 무작위 +5년
                                </span>
                              )}
                              {part.is100kg && (
                                <span className="rounded-full bg-teal-700 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                  100kg 실적
                                </span>
                              )}
                            </div>
                            {canEdit && fullCert && (
                              <button
                                type="button"
                                onClick={() => {
                                  setDetailSku(null)
                                  onEditCert(fullCert)
                                }}
                                className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-50"
                              >
                                인증 수정
                              </button>
                            )}
                          </div>
                          {part.materialColor && (
                            <p className="text-[11px] font-medium text-slate-700">
                              원문 재질·색상: {part.materialColor}
                            </p>
                          )}
                          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-600">
                            <span>최초판정: <strong className="font-mono">{part.approvedAt ?? '-'}</strong></span>
                            <span>
                              최종만기: <strong className="font-mono text-slate-900">{part.expiresAt ?? '미상'}</strong>
                            </span>
                            {part.randomRcno && (
                              <span className="text-indigo-800 font-semibold">
                                무작위접수: <span className="font-mono">{part.randomRcno}</span>
                              </span>
                            )}
                          </div>
                          {fullCert?.notes && (
                            <p className="rounded bg-slate-100/80 px-2 py-1 text-[11px] text-slate-700">
                              {fullCert.notes}
                            </p>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* Full Photo / Customs Special Notes */}
              {detailSku.item.mapping.hasSpecialPhotoNote && detailSku.item.mapping.customsPhotoAndSpecialNotes && (
                <div className="rounded-xl border-2 border-amber-300 bg-amber-50 p-3.5 space-y-1.5 text-amber-950">
                  <div className="flex items-center gap-1.5 font-bold text-amber-900">
                    <Camera className="h-4 w-4 shrink-0" />
                    📸 촬영 필수 · 통관 특이사항
                  </div>
                  <p className="whitespace-pre-line leading-relaxed font-medium">
                    {detailSku.item.mapping.customsPhotoAndSpecialNotes}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
