import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { db } from '@/lib/db'
import {
  products,
  quarantineCertifications,
  quarantineManufacturers,
  quarantineProhibitedItems,
  quarantineSkuMappings,
  quarantineUnipassNonMfds,
} from '@/lib/db/schema'
import {
  computeCertificationDates,
  computeDaysRemaining,
  computeExpiryStatus,
  computeManufacturerExpiryStatus,
  computeOverallClearanceStatus,
  getKstTodayYmd,
  hasSpecialCustomsPhotoNote,
  isAttentionRequiredClearanceStatus,
  normalizeDateYmd,
  type QuarantineCertificationView,
  type QuarantineManufacturerView,
  type QuarantineOverviewData,
  type QuarantinePartCertification,
  type QuarantineProhibitedItemView,
  type QuarantineSkuMappingView,
  type QuarantineSummary,
  type QuarantineUnipassItemView,
  type QuarantineUrgentManufacturerHighlight,
} from './quarantine-types'

export type QuarantineSectionName =
  | 'summary'
  | 'all'
  | 'manufacturers'
  | 'certifications'
  | 'skuMappings'
  | 'prohibitedItems'
  | 'nonMfdsUnipassCerts'

export interface NormalizedManufacturerInput {
  manufacturerCode: string
  manufacturerNameEn: string
  country: string
  category: string
  firstRegisteredAt: string | null
  lastRenewedAt: string | null
  latestCivilAppNo: string | null
  expiresAt: string | null
  daysRemaining: number | null
  status: string
  totalDeclarations: number
  declarations2026: number
  linkedSkuCount: number
  notes: string | null
}

export interface NormalizedCertificationInput {
  receiptNo: string
  approvalNo: string | null
  inspectionType: string
  manufacturerCode: string | null
  manufacturerNameEn: string | null
  productNameEn: string | null
  productNameKo: string | null
  materialColorGroup: string | null
  hskCode: string | null
  netWeightKg: string | null
  is100kgQualified: boolean
  receiptDate: string | null
  approvedAt: string | null
  initialExpiresAt: string | null
  randomInspectionRcno: string | null
  randomApprovedAt: string | null
  allRandomHits: string[]
  effectiveExpiresAt: string | null
  daysRemaining: number | null
  status: string
  isExtendedByRandom: boolean
  customsReuseCount: number
  lastUsedAt: string | null
  linkedSkuCount: number
  linkedSkus: string[]
  notes: string | null
}

export interface NormalizedSkuMappingInput {
  sourceSheet: string
  rowNo: number
  sku: string
  productName: string
  optionSpec: string | null
  quarantineType: string
  rawTargetFlag: string | null
  materials: string | null
  colors: string | null
  manufacturerCode: string | null
  manufacturerNameEn: string | null
  manufacturerExpiresAt: string | null
  manufacturerStatus: string | null
  certReceiptNos: string[]
  partCertifications: QuarantinePartCertification[]
  earliestCertExpiresAt: string | null
  hasRandomExtension: boolean
  legacy100kgText: string | null
  legacyExpiryText: string | null
  customsPhotoAndSpecialNotes: string | null
  isDiscontinued: boolean
  overallClearanceStatus: string
}

export interface NormalizedProhibitedItemInput {
  lineNo: number
  sku: string
  productName: string
  optionSpec: string | null
  quarantineFlag: string | null
  banReason: string | null
  materials: string | null
  decision: string | null
  statusNote: string | null
}

export interface NormalizedUnipassItemInput {
  reqRqstDt: string | null
  prcsDttm: string | null
  orgCd: string | null
  orgNm: string | null
  formNm: string | null
  reqRqstNo: string
  acapNo: string
  apreNo: string
  hsk: string | null
  prnm: string | null
  blNo: string | null
  status: string | null
  factory: string | null
}

export interface ParsedQuarantineSyncPayload {
  ok: true
  dryRun: boolean
  manufacturers?: NormalizedManufacturerInput[]
  certifications?: NormalizedCertificationInput[]
  skuMappings?: NormalizedSkuMappingInput[]
  prohibitedItems?: NormalizedProhibitedItemInput[]
  nonMfdsUnipassCerts?: NormalizedUnipassItemInput[]
  filteredOut: {
    skuMappingHeaders: number
    prohibitedHeaders: number
    invalidManufacturers: number
    invalidCertifications: number
    invalidUnipass: number
  }
}

export type QuarantineParseResult =
  | ParsedQuarantineSyncPayload
  | { ok: false; error: string }

export interface QuarantineSyncResult {
  ok: true
  dryRun: boolean
  filteredOut: ParsedQuarantineSyncPayload['filteredOut']
  counts: {
    manufacturers: number
    certifications: number
    randomExtendedCertifications: number
    skuMappings: number
    uniqueSkus: number
    prohibitedItems: number
    nonMfdsUnipassCerts: number
  }
  summary: QuarantineSummary
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function toCleanString(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v === null || v === undefined ? '' : String(v).trim()
}

function toNullableString(v: unknown): string | null {
  const s = toCleanString(v)
  return s ? s : null
}

function toNonNegativeInt(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.max(0, Math.round(v))
  if (typeof v === 'string' && v.trim()) {
    const parsed = Number.parseInt(v.trim(), 10)
    if (Number.isFinite(parsed)) return Math.max(0, parsed)
  }
  return fallback
}

function toNullableNumericString(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null
  const num = typeof v === 'number' ? v : Number(String(v).trim())
  if (!Number.isFinite(num)) return null
  return String(num)
}

function toStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of v) {
    const s = toCleanString(item)
    if (s && !seen.has(s)) {
      seen.add(s)
      out.push(s)
    }
  }
  return out
}

function isExcelHeaderSku(sku: string): boolean {
  const clean = sku.trim()
  return !clean || clean === '품목코드' || clean.toLowerCase() === 'sku'
}

function normalizePartCertifications(raw: unknown): QuarantinePartCertification[] {
  if (!Array.isArray(raw)) return []
  const out: QuarantinePartCertification[] = []
  for (const entry of raw) {
    const rec = asRecord(entry)
    if (!rec) continue
    const receiptNo = toCleanString(rec.receiptNo)
    if (!receiptNo) continue
    out.push({
      receiptNo,
      materialColor: toCleanString(rec.materialColor),
      approvedAt: normalizeDateYmd(rec.approvedAt),
      randomRcno: toNullableString(rec.randomRcno),
      expiresAt: normalizeDateYmd(rec.expiresAt),
      status: toCleanString(rec.status) || '확인필요',
      is100kg: Boolean(rec.is100kg),
      ...(typeof rec.isExtendedByRandom === 'boolean' ? { isExtendedByRandom: rec.isExtendedByRandom } : {}),
    })
  }
  return out
}

export function parseQuarantineSyncPayload(
  rawBody: unknown,
  defaultDryRun = false,
  todayYmd?: string,
): QuarantineParseResult {
  const body = asRecord(rawBody)
  if (!body) {
    return { ok: false, error: '요청 본문은 JSON 객체여야 합니다.' }
  }

  const dryRun = typeof body.dryRun === 'boolean' ? body.dryRun : defaultDryRun
  const hasAnySection =
    Array.isArray(body.manufacturers)
    || Array.isArray(body.certifications)
    || Array.isArray(body.skuMappings)
    || Array.isArray(body.prohibitedItems)
    || Array.isArray(body.nonMfdsUnipassCerts)

  if (!hasAnySection) {
    return {
      ok: false,
      error:
        'manufacturers, certifications, skuMappings, prohibitedItems, nonMfdsUnipassCerts 중 하나 이상의 배열이 필요합니다.',
    }
  }

  const today = normalizeDateYmd(todayYmd) ?? getKstTodayYmd()
  const filteredOut = {
    skuMappingHeaders: 0,
    prohibitedHeaders: 0,
    invalidManufacturers: 0,
    invalidCertifications: 0,
    invalidUnipass: 0,
  }

  let manufacturers: NormalizedManufacturerInput[] | undefined
  if (Array.isArray(body.manufacturers)) {
    const byCode = new Map<string, NormalizedManufacturerInput>()
    for (const raw of body.manufacturers) {
      const rec = asRecord(raw)
      if (!rec) {
        filteredOut.invalidManufacturers += 1
        continue
      }
      const code = toCleanString(rec.manufacturerCode)
      if (!code) {
        filteredOut.invalidManufacturers += 1
        continue
      }
      const expiresAt = normalizeDateYmd(rec.expiresAt)
      const fallbackStatus = toCleanString(rec.status) || (expiresAt ? '유효' : '공유코드(통관정상)')
      const computed = computeManufacturerExpiryStatus(expiresAt, fallbackStatus, today)
      byCode.set(code, {
        manufacturerCode: code,
        manufacturerNameEn: toCleanString(rec.manufacturerNameEn),
        country: toCleanString(rec.country),
        category: toCleanString(rec.category),
        firstRegisteredAt: normalizeDateYmd(rec.firstRegisteredAt),
        lastRenewedAt: normalizeDateYmd(rec.lastRenewedAt),
        latestCivilAppNo: toNullableString(rec.latestCivilAppNo),
        expiresAt,
        daysRemaining: computed.daysRemaining,
        status: computed.status,
        totalDeclarations: toNonNegativeInt(rec.totalDeclarations, 0),
        declarations2026: toNonNegativeInt(rec.declarations2026, 0),
        linkedSkuCount: toNonNegativeInt(rec.linkedSkuCount, 0),
        notes: toNullableString(rec.notes),
      })
    }
    manufacturers = [...byCode.values()]
  }

  let certifications: NormalizedCertificationInput[] | undefined
  if (Array.isArray(body.certifications)) {
    const byReceipt = new Map<string, NormalizedCertificationInput>()
    for (const raw of body.certifications) {
      const rec = asRecord(raw)
      if (!rec) {
        filteredOut.invalidCertifications += 1
        continue
      }
      const receiptNo = toCleanString(rec.receiptNo)
      if (!receiptNo) {
        filteredOut.invalidCertifications += 1
        continue
      }
      const dates = computeCertificationDates({
        approvedAt: toNullableString(rec.approvedAt),
        initialExpiresAt: toNullableString(rec.initialExpiresAt),
        randomApprovedAt: toNullableString(rec.randomApprovedAt),
        effectiveExpiresAt: toNullableString(rec.effectiveExpiresAt),
        todayYmd: today,
      })
      const randomInspectionRcno = toNullableString(rec.randomInspectionRcno)
      const allRandomHits = toStringArray(rec.allRandomHits)
      if (randomInspectionRcno && !allRandomHits.includes(randomInspectionRcno)) {
        allRandomHits.push(randomInspectionRcno)
      }
      const linkedSkus = toStringArray(rec.linkedSkus)
      const linkedSkuCount = toNonNegativeInt(rec.linkedSkuCount, linkedSkus.length)

      byReceipt.set(receiptNo, {
        receiptNo,
        approvalNo: toNullableString(rec.approvalNo),
        inspectionType: toCleanString(rec.inspectionType) || '정밀',
        manufacturerCode: toNullableString(rec.manufacturerCode),
        manufacturerNameEn: toNullableString(rec.manufacturerNameEn),
        productNameEn: toNullableString(rec.productNameEn),
        productNameKo: toNullableString(rec.productNameKo),
        materialColorGroup: toNullableString(rec.materialColorGroup),
        hskCode: toNullableString(rec.hskCode),
        netWeightKg: toNullableNumericString(rec.netWeightKg),
        is100kgQualified: Boolean(rec.is100kgQualified),
        receiptDate: normalizeDateYmd(rec.receiptDate),
        approvedAt: dates.approvedAt,
        initialExpiresAt: dates.initialExpiresAt,
        randomInspectionRcno,
        randomApprovedAt: dates.randomApprovedAt,
        allRandomHits,
        effectiveExpiresAt: dates.effectiveExpiresAt,
        daysRemaining: dates.daysRemaining,
        status: dates.status,
        isExtendedByRandom: dates.isExtendedByRandom,
        customsReuseCount: toNonNegativeInt(rec.customsReuseCount, 0),
        lastUsedAt: normalizeDateYmd(rec.lastUsedAt),
        linkedSkuCount,
        linkedSkus,
        notes: toNullableString(rec.notes),
      })
    }
    certifications = [...byReceipt.values()]
  }

  let skuMappings: NormalizedSkuMappingInput[] | undefined
  if (Array.isArray(body.skuMappings)) {
    const bySheetRow = new Map<string, NormalizedSkuMappingInput>()
    let fallbackRowNo = 1
    for (const raw of body.skuMappings) {
      const rec = asRecord(raw)
      if (!rec) {
        filteredOut.skuMappingHeaders += 1
        continue
      }
      const sku = toCleanString(rec.sku)
      const productName = toCleanString(rec.productName)
      // Automatically filter out Excel header row (sku === '품목코드' or empty sku)
      if (isExcelHeaderSku(sku) || (sku === '품목코드' && productName === '품목명')) {
        filteredOut.skuMappingHeaders += 1
        continue
      }
      const sourceSheet = toCleanString(rec.sourceSheet) || '제품별 검역 정보'
      const rawRowNo = toNonNegativeInt(rec.rowNo, 0)
      const rowNo = rawRowNo > 0 ? rawRowNo : fallbackRowNo
      fallbackRowNo = Math.max(fallbackRowNo + 1, rowNo + 1)

      const certReceiptNos = toStringArray(rec.certReceiptNos)
      const partCertifications = normalizePartCertifications(rec.partCertifications)
      const earliestCertExpiresAt = normalizeDateYmd(rec.earliestCertExpiresAt)
      const manufacturerExpiresAt = normalizeDateYmd(rec.manufacturerExpiresAt)
      const quarantineType = toCleanString(rec.quarantineType) || '식품검역(기구·용기)'
      const isDiscontinued = Boolean(rec.isDiscontinued)
      const manufacturerStatus = toNullableString(rec.manufacturerStatus)
      const overallClearanceStatus =
        toCleanString(rec.overallClearanceStatus)
        || computeOverallClearanceStatus({
          isDiscontinued,
          quarantineType,
          manufacturerStatus,
          certReceiptNos,
          partCertifications,
          earliestCertExpiresAt,
          todayYmd: today,
        })

      bySheetRow.set(`${sourceSheet}::${rowNo}`, {
        sourceSheet,
        rowNo,
        sku,
        productName,
        optionSpec: toNullableString(rec.optionSpec),
        quarantineType,
        rawTargetFlag: toNullableString(rec.rawTargetFlag),
        materials: toNullableString(rec.materials),
        colors: toNullableString(rec.colors),
        manufacturerCode: toNullableString(rec.manufacturerCode),
        manufacturerNameEn: toNullableString(rec.manufacturerNameEn),
        manufacturerExpiresAt,
        manufacturerStatus,
        certReceiptNos,
        partCertifications,
        earliestCertExpiresAt,
        hasRandomExtension: Boolean(rec.hasRandomExtension),
        legacy100kgText: toNullableString(rec.legacy100kgText),
        legacyExpiryText: toNullableString(rec.legacyExpiryText),
        customsPhotoAndSpecialNotes: toNullableString(rec.customsPhotoAndSpecialNotes),
        isDiscontinued,
        overallClearanceStatus,
      })
    }
    skuMappings = [...bySheetRow.values()]
  }

  let prohibitedItems: NormalizedProhibitedItemInput[] | undefined
  if (Array.isArray(body.prohibitedItems)) {
    const byLineNo = new Map<number, NormalizedProhibitedItemInput>()
    let seqLineNo = 1
    for (const raw of body.prohibitedItems) {
      const rec = asRecord(raw)
      if (!rec) {
        filteredOut.prohibitedHeaders += 1
        continue
      }
      const sku = toCleanString(rec.sku)
      const productName = toCleanString(rec.productName)
      if (isExcelHeaderSku(sku) || (sku === '품목코드' && productName === '품목명')) {
        filteredOut.prohibitedHeaders += 1
        continue
      }
      const explicitLine = toNonNegativeInt(rec.lineNo, 0)
      const lineNo = explicitLine > 0 ? explicitLine : seqLineNo
      seqLineNo = Math.max(seqLineNo + 1, lineNo + 1)

      byLineNo.set(lineNo, {
        lineNo,
        sku,
        productName,
        optionSpec: toNullableString(rec.optionSpec),
        quarantineFlag: toNullableString(rec.quarantineFlag),
        banReason: toNullableString(rec.banReason),
        materials: toNullableString(rec.materials),
        decision: toNullableString(rec.decision),
        statusNote: toNullableString(rec.statusNote),
      })
    }
    prohibitedItems = [...byLineNo.values()]
  }

  let nonMfdsUnipassCerts: NormalizedUnipassItemInput[] | undefined
  if (Array.isArray(body.nonMfdsUnipassCerts)) {
    const byKey = new Map<string, NormalizedUnipassItemInput>()
    for (const raw of body.nonMfdsUnipassCerts) {
      const rec = asRecord(raw)
      if (!rec) {
        filteredOut.invalidUnipass += 1
        continue
      }
      const reqRqstNo = toCleanString(rec.reqRqstNo)
      const acapNo = toCleanString(rec.acapNo)
      const apreNo = toCleanString(rec.apreNo)
      if (!reqRqstNo && !acapNo && !apreNo) {
        filteredOut.invalidUnipass += 1
        continue
      }
      byKey.set(`${reqRqstNo}::${acapNo}::${apreNo}`, {
        reqRqstDt: normalizeDateYmd(rec.reqRqstDt),
        prcsDttm: toNullableString(rec.prcsDttm),
        orgCd: toNullableString(rec.orgCd),
        orgNm: toNullableString(rec.orgNm),
        formNm: toNullableString(rec.formNm),
        reqRqstNo,
        acapNo,
        apreNo,
        hsk: toNullableString(rec.hsk),
        prnm: toNullableString(rec.prnm),
        blNo: toNullableString(rec.blNo),
        status: toNullableString(rec.status),
        factory: toNullableString(rec.factory),
      })
    }
    nonMfdsUnipassCerts = [...byKey.values()]
  }

  return {
    ok: true,
    dryRun,
    manufacturers,
    certifications,
    skuMappings,
    prohibitedItems,
    nonMfdsUnipassCerts,
    filteredOut,
  }
}

async function resolveProductIdsBySku(
  workspaceUserId: string,
  skus: string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(skus.map((s) => s.trim()).filter(Boolean))]
  const map = new Map<string, string>()
  if (unique.length === 0) return map
  try {
    const chunkSize = 200
    for (let i = 0; i < unique.length; i += chunkSize) {
      const chunk = unique.slice(i, i + chunkSize)
      const rows = await db
        .select({ id: products.id, internalSku: products.internalSku })
        .from(products)
        .where(and(eq(products.userId, workspaceUserId), inArray(products.internalSku, chunk)))
      for (const row of rows) {
        map.set(row.internalSku, row.id)
      }
    }
  } catch {
    // Allow isolated test schemas where products table might be empty/minimal
  }
  return map
}

function buildLiveViewsAndSummary(input: {
  mfrRows: Array<typeof quarantineManufacturers.$inferSelect>
  certRows: Array<typeof quarantineCertifications.$inferSelect>
  skuRows: Array<typeof quarantineSkuMappings.$inferSelect>
  prohibitedRows: Array<typeof quarantineProhibitedItems.$inferSelect>
  unipassRows: Array<typeof quarantineUnipassNonMfds.$inferSelect>
  todayYmd?: string
}): QuarantineOverviewData {
  const today = normalizeDateYmd(input.todayYmd) ?? getKstTodayYmd()

  // 1) Live manufacturers (dynamic KST D-Day + strict 30-day renewal threshold)
  const manufacturers: QuarantineManufacturerView[] = input.mfrRows.map((row) => {
    const { daysRemaining, status } = computeManufacturerExpiryStatus(row.expiresAt, row.status, today)
    return {
      id: row.id,
      manufacturerCode: row.manufacturerCode,
      manufacturerNameEn: row.manufacturerNameEn,
      country: row.country,
      category: row.category,
      firstRegisteredAt: row.firstRegisteredAt,
      lastRenewedAt: row.lastRenewedAt,
      latestCivilAppNo: row.latestCivilAppNo,
      expiresAt: row.expiresAt,
      daysRemaining,
      status,
      totalDeclarations: row.totalDeclarations,
      declarations2026: row.declarations2026,
      linkedSkuCount: row.linkedSkuCount,
      notes: row.notes,
      updatedAt: row.updatedAt.toISOString(),
    }
  })
  const mfrByCode = new Map(manufacturers.map((m) => [m.manufacturerCode, m]))

  // 2) Live certifications (+5y dynamic KST D-Day + status)
  const certifications: QuarantineCertificationView[] = input.certRows.map((row) => {
    const dates = computeCertificationDates({
      approvedAt: row.approvedAt,
      initialExpiresAt: row.initialExpiresAt,
      randomApprovedAt: row.randomApprovedAt,
      effectiveExpiresAt: row.effectiveExpiresAt,
      todayYmd: today,
    })
    return {
      id: row.id,
      receiptNo: row.receiptNo,
      approvalNo: row.approvalNo,
      inspectionType: row.inspectionType,
      manufacturerCode: row.manufacturerCode,
      manufacturerNameEn: row.manufacturerNameEn,
      productNameEn: row.productNameEn,
      productNameKo: row.productNameKo,
      materialColorGroup: row.materialColorGroup,
      hskCode: row.hskCode,
      netWeightKg: row.netWeightKg !== null && row.netWeightKg !== undefined ? Number(row.netWeightKg) : null,
      is100kgQualified: row.is100kgQualified,
      receiptDate: row.receiptDate,
      approvedAt: dates.approvedAt,
      initialExpiresAt: dates.initialExpiresAt,
      randomInspectionRcno: row.randomInspectionRcno,
      randomApprovedAt: dates.randomApprovedAt,
      allRandomHits: Array.isArray(row.allRandomHits) ? row.allRandomHits : [],
      effectiveExpiresAt: dates.effectiveExpiresAt,
      daysRemaining: dates.daysRemaining,
      status: dates.status,
      isExtendedByRandom: dates.isExtendedByRandom,
      customsReuseCount: row.customsReuseCount,
      lastUsedAt: row.lastUsedAt,
      linkedSkuCount: row.linkedSkuCount,
      linkedSkus: Array.isArray(row.linkedSkus) ? row.linkedSkus : [],
      notes: row.notes,
      updatedAt: row.updatedAt.toISOString(),
    }
  })
  const certByReceipt = new Map(certifications.map((c) => [c.receiptNo, c]))

  // 3) Live SKU mappings enriched with latest manufacturer & certification status
  const skuMappings: QuarantineSkuMappingView[] = input.skuRows.map((row) => {
    const liveMfr = row.manufacturerCode ? mfrByCode.get(row.manufacturerCode) : undefined
    const manufacturerExpiresAt = liveMfr ? liveMfr.expiresAt : row.manufacturerExpiresAt
    const mfrComputed = liveMfr
      ? { daysRemaining: liveMfr.daysRemaining, status: liveMfr.status }
      : computeManufacturerExpiryStatus(manufacturerExpiresAt, row.manufacturerStatus ?? '미지정', today)

    const certReceiptNos = Array.isArray(row.certReceiptNos) ? row.certReceiptNos : []
    const storedParts = Array.isArray(row.partCertifications) ? row.partCertifications : []
    const partCertifications: QuarantinePartCertification[] = storedParts.map((part) => {
      const liveCert = certByReceipt.get(part.receiptNo)
      if (liveCert) {
        return {
          receiptNo: part.receiptNo,
          materialColor: part.materialColor || liveCert.materialColorGroup || '',
          approvedAt: liveCert.approvedAt ?? part.approvedAt,
          randomRcno: liveCert.randomInspectionRcno ?? part.randomRcno,
          expiresAt: liveCert.effectiveExpiresAt ?? part.expiresAt,
          status: liveCert.status,
          is100kg: liveCert.is100kgQualified || part.is100kg,
          isExtendedByRandom: liveCert.isExtendedByRandom,
        }
      }
      const partComputed = computeExpiryStatus(part.expiresAt, part.status, today)
      return {
        ...part,
        status: partComputed.status,
        isExtendedByRandom: Boolean(part.isExtendedByRandom || part.randomRcno),
      }
    })

    // Ensure any receiptNo in certReceiptNos that has a live cert and wasn't in partCertifications is visible
    const partRcSet = new Set(partCertifications.map((p) => p.receiptNo))
    for (const rc of certReceiptNos) {
      if (!partRcSet.has(rc)) {
        const liveCert = certByReceipt.get(rc)
        if (liveCert) {
          partCertifications.push({
            receiptNo: liveCert.receiptNo,
            materialColor: liveCert.materialColorGroup ?? '',
            approvedAt: liveCert.approvedAt,
            randomRcno: liveCert.randomInspectionRcno,
            expiresAt: liveCert.effectiveExpiresAt,
            status: liveCert.status,
            is100kg: liveCert.is100kgQualified,
            isExtendedByRandom: liveCert.isExtendedByRandom,
          })
          partRcSet.add(rc)
        }
      }
    }

    const partExpiries = partCertifications
      .map((p) => normalizeDateYmd(p.expiresAt))
      .filter((d): d is string => Boolean(d))
      .sort()
    const earliestCertExpiresAt = partExpiries[0] ?? row.earliestCertExpiresAt
    const earliestCertDaysRemaining = computeDaysRemaining(earliestCertExpiresAt, today)
    const hasRandomExtension =
      partCertifications.some((p) => Boolean(p.isExtendedByRandom || p.randomRcno))
      || certReceiptNos.some((rc) => certByReceipt.get(rc)?.isExtendedByRandom)
      || row.hasRandomExtension

    const overallClearanceStatus = computeOverallClearanceStatus({
      isDiscontinued: row.isDiscontinued,
      quarantineType: row.quarantineType,
      manufacturerStatus: mfrComputed.status,
      certReceiptNos,
      partCertifications,
      earliestCertExpiresAt,
      todayYmd: today,
    })

    return {
      id: row.id,
      productId: row.productId,
      sourceSheet: row.sourceSheet,
      rowNo: row.rowNo,
      sku: row.sku,
      productName: row.productName,
      optionSpec: row.optionSpec,
      quarantineType: row.quarantineType,
      rawTargetFlag: row.rawTargetFlag,
      materials: row.materials,
      colors: row.colors,
      manufacturerCode: row.manufacturerCode,
      manufacturerNameEn: liveMfr?.manufacturerNameEn || row.manufacturerNameEn,
      manufacturerExpiresAt,
      manufacturerDaysRemaining: mfrComputed.daysRemaining,
      manufacturerStatus: mfrComputed.status,
      certReceiptNos,
      partCertifications,
      earliestCertExpiresAt,
      earliestCertDaysRemaining,
      hasRandomExtension,
      legacy100kgText: row.legacy100kgText,
      legacyExpiryText: row.legacyExpiryText,
      customsPhotoAndSpecialNotes: row.customsPhotoAndSpecialNotes,
      hasSpecialPhotoNote: hasSpecialCustomsPhotoNote(row.customsPhotoAndSpecialNotes),
      isDiscontinued: row.isDiscontinued,
      overallClearanceStatus,
      updatedAt: row.updatedAt.toISOString(),
    }
  })

  // Update live linkedSkuCount per manufacturer if skuMappings are loaded
  const mfrLiveSkuSets = new Map<string, Set<string>>()
  for (const s of skuMappings) {
    if (s.manufacturerCode) {
      const set = mfrLiveSkuSets.get(s.manufacturerCode) ?? new Set<string>()
      set.add(s.sku)
      mfrLiveSkuSets.set(s.manufacturerCode, set)
    }
  }
  for (const m of manufacturers) {
    const liveCount = mfrLiveSkuSets.get(m.manufacturerCode)?.size ?? 0
    if (liveCount > 0 && m.linkedSkuCount === 0) {
      m.linkedSkuCount = liveCount
    }
  }

  // 4) Prohibited items
  const prohibitedItems: QuarantineProhibitedItemView[] = input.prohibitedRows.map((row) => ({
    id: row.id,
    lineNo: row.lineNo,
    sku: row.sku,
    productName: row.productName,
    optionSpec: row.optionSpec,
    quarantineFlag: row.quarantineFlag,
    banReason: row.banReason,
    materials: row.materials,
    decision: row.decision,
    statusNote: row.statusNote,
    updatedAt: row.updatedAt.toISOString(),
  }))

  // 5) UNI-PASS non-MFDS
  const nonMfdsUnipassCerts: QuarantineUnipassItemView[] = input.unipassRows.map((row) => ({
    id: row.id,
    reqRqstDt: row.reqRqstDt,
    prcsDttm: row.prcsDttm,
    orgCd: row.orgCd,
    orgNm: row.orgNm,
    formNm: row.formNm,
    reqRqstNo: row.reqRqstNo,
    acapNo: row.acapNo,
    apreNo: row.apreNo,
    hsk: row.hsk,
    prnm: row.prnm,
    blNo: row.blNo,
    status: row.status,
    factory: row.factory,
    updatedAt: row.updatedAt.toISOString(),
  }))

  // Summary metrics (manufacturer renewal threshold is strictly <= 30 days)
  const manufacturersExpiredCount = manufacturers.filter((m) => m.status === '만료').length
  const manufacturersExpiringSoonCount = manufacturers.filter((m) => m.status === '갱신필요(30일내)').length
  const manufacturersRenewalWindowCount = 0

  const urgentManufacturers: QuarantineUrgentManufacturerHighlight[] = manufacturers
    .filter((m) => m.status === '갱신필요(30일내)' || m.status === '만료')
    .sort((a, b) => {
      // Prioritize 30-day renewal-needed manufacturers first, then expired with linked SKUs
      const rank = (m: QuarantineManufacturerView) => {
        if (m.status === '갱신필요(30일내)') return 0
        if (m.status === '만료' && m.linkedSkuCount > 0) return 1
        return 2
      }
      const diff = rank(a) - rank(b)
      if (diff !== 0) return diff
      return (a.daysRemaining ?? 99999) - (b.daysRemaining ?? 99999)
    })
    .map((m) => ({
      manufacturerCode: m.manufacturerCode,
      manufacturerNameEn: m.manufacturerNameEn,
      expiresAt: m.expiresAt,
      daysRemaining: m.daysRemaining,
      status: m.status,
      linkedSkuCount: m.linkedSkuCount,
      notes: m.notes,
    }))

  const certificationsExpiredCount = certifications.filter((c) => c.status === '만료').length
  const certificationsExpiringSoonCount = certifications.filter((c) => c.status === '만료임박(90일내)').length
  const certificationsRenewalWindowCount = certifications.filter((c) => c.status === '갱신예정(180일내)').length
  const randomExtendedCertCount = certifications.filter((c) => c.isExtendedByRandom).length

  const skuFrequency = new Map<string, number>()
  for (const s of skuMappings) {
    skuFrequency.set(s.sku, (skuFrequency.get(s.sku) ?? 0) + 1)
  }
  const uniqueSkuCount = skuFrequency.size
  const multiPartSkuCount = [...skuFrequency.values()].filter((cnt) => cnt > 1).length

  const skuValidCount = skuMappings.filter((s) => s.overallClearanceStatus === '통관가능(유효)').length
  const skuExpiringSoonCount = skuMappings.filter((s) => s.overallClearanceStatus === '만료임박(90일내갱신)').length
  const skuCertExpiredCount = skuMappings.filter((s) => s.overallClearanceStatus === '실적만료(신규정밀필요)').length
  const skuMissingCertCount = skuMappings.filter((s) => s.overallClearanceStatus === '실적번호미기재(확인필요)').length
  const skuManufacturerExpiredCount = skuMappings.filter((s) => s.overallClearanceStatus === '제조업소만료(수입불가)').length
  const skuAttentionRequiredCount = skuMappings.filter((s) => isAttentionRequiredClearanceStatus(s.overallClearanceStatus)).length
  const skuPlantCount = skuMappings.filter((s) => s.overallClearanceStatus === '식물검역').length
  const skuKcCount = skuMappings.filter((s) => s.overallClearanceStatus === 'KC인증/안전확인').length
  const skuDiscontinuedCount = skuMappings.filter((s) => s.overallClearanceStatus === '단종').length
  const skuRandomExtendedCount = skuMappings.filter((s) => s.hasRandomExtension).length
  const skuSpecialPhotoNoteCount = skuMappings.filter((s) => s.hasSpecialPhotoNote && !s.isDiscontinued).length

  const summary: QuarantineSummary = {
    asOfDateKst: today,
    manufacturersTotal: manufacturers.length,
    manufacturersExpiredCount,
    manufacturersExpiringSoonCount,
    manufacturersRenewalWindowCount,
    manufacturersAlertCount: manufacturersExpiredCount + manufacturersExpiringSoonCount,
    urgentManufacturers,
    certificationsTotal: certifications.length,
    certificationsExpiredCount,
    certificationsExpiringSoonCount,
    certificationsRenewalWindowCount,
    certificationsAlertCount: certificationsExpiredCount + certificationsExpiringSoonCount,
    randomExtendedCertCount,
    skuMappingsTotal: skuMappings.length,
    uniqueSkuCount,
    multiPartSkuCount,
    skuValidCount,
    skuExpiringSoonCount,
    skuCertExpiredCount,
    skuMissingCertCount,
    skuManufacturerExpiredCount,
    skuAttentionRequiredCount,
    skuPlantCount,
    skuKcCount,
    skuDiscontinuedCount,
    skuRandomExtendedCount,
    skuSpecialPhotoNoteCount,
    prohibitedItemsTotal: prohibitedItems.length,
    nonMfdsUnipassTotal: nonMfdsUnipassCerts.length,
  }

  return {
    summary,
    manufacturers,
    certifications,
    skuMappings,
    prohibitedItems,
    nonMfdsUnipassCerts,
  }
}

export async function getQuarantineOverview(
  workspaceUserId: string,
  options?: { todayYmd?: string },
): Promise<QuarantineOverviewData> {
  const [mfrRows, certRows, skuRows, prohibitedRows, unipassRows] = await Promise.all([
    db
      .select()
      .from(quarantineManufacturers)
      .where(eq(quarantineManufacturers.userId, workspaceUserId))
      .orderBy(asc(quarantineManufacturers.expiresAt), asc(quarantineManufacturers.manufacturerCode)),
    db
      .select()
      .from(quarantineCertifications)
      .where(eq(quarantineCertifications.userId, workspaceUserId))
      .orderBy(asc(quarantineCertifications.effectiveExpiresAt), asc(quarantineCertifications.receiptNo)),
    db
      .select()
      .from(quarantineSkuMappings)
      .where(eq(quarantineSkuMappings.userId, workspaceUserId))
      .orderBy(asc(quarantineSkuMappings.rowNo), asc(quarantineSkuMappings.sku)),
    db
      .select()
      .from(quarantineProhibitedItems)
      .where(eq(quarantineProhibitedItems.userId, workspaceUserId))
      .orderBy(asc(quarantineProhibitedItems.lineNo)),
    db
      .select()
      .from(quarantineUnipassNonMfds)
      .where(eq(quarantineUnipassNonMfds.userId, workspaceUserId))
      .orderBy(desc(quarantineUnipassNonMfds.reqRqstDt), asc(quarantineUnipassNonMfds.reqRqstNo)),
  ])

  return buildLiveViewsAndSummary({
    mfrRows,
    certRows,
    skuRows,
    prohibitedRows,
    unipassRows,
    todayYmd: options?.todayYmd,
  })
}

export async function getQuarantineSummaryForBanner(
  workspaceUserId: string,
  options?: { todayYmd?: string },
): Promise<QuarantineSummary> {
  const overview = await getQuarantineOverview(workspaceUserId, options)
  return overview.summary
}

export async function syncQuarantineMasterData(input: {
  workspaceUserId: string
  parsed: ParsedQuarantineSyncPayload
  todayYmd?: string
}): Promise<QuarantineSyncResult> {
  const { workspaceUserId, parsed } = input
  const now = new Date()

  if (!parsed.dryRun) {
    // 1) Upsert manufacturers
    if (parsed.manufacturers && parsed.manufacturers.length > 0) {
      for (const m of parsed.manufacturers) {
        await db
          .insert(quarantineManufacturers)
          .values({
            userId: workspaceUserId,
            manufacturerCode: m.manufacturerCode,
            manufacturerNameEn: m.manufacturerNameEn,
            country: m.country,
            category: m.category,
            firstRegisteredAt: m.firstRegisteredAt,
            lastRenewedAt: m.lastRenewedAt,
            latestCivilAppNo: m.latestCivilAppNo,
            expiresAt: m.expiresAt,
            daysRemaining: m.daysRemaining,
            status: m.status,
            totalDeclarations: m.totalDeclarations,
            declarations2026: m.declarations2026,
            linkedSkuCount: m.linkedSkuCount,
            notes: m.notes,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [quarantineManufacturers.userId, quarantineManufacturers.manufacturerCode],
            set: {
              manufacturerNameEn: m.manufacturerNameEn,
              country: m.country,
              category: m.category,
              firstRegisteredAt: m.firstRegisteredAt,
              lastRenewedAt: m.lastRenewedAt,
              latestCivilAppNo: m.latestCivilAppNo,
              expiresAt: m.expiresAt,
              daysRemaining: m.daysRemaining,
              status: m.status,
              totalDeclarations: m.totalDeclarations,
              declarations2026: m.declarations2026,
              linkedSkuCount: m.linkedSkuCount,
              notes: m.notes,
              updatedAt: now,
            },
          })
      }
    }

    // 2) Upsert certifications
    if (parsed.certifications && parsed.certifications.length > 0) {
      for (const c of parsed.certifications) {
        await db
          .insert(quarantineCertifications)
          .values({
            userId: workspaceUserId,
            receiptNo: c.receiptNo,
            approvalNo: c.approvalNo,
            inspectionType: c.inspectionType,
            manufacturerCode: c.manufacturerCode,
            manufacturerNameEn: c.manufacturerNameEn,
            productNameEn: c.productNameEn,
            productNameKo: c.productNameKo,
            materialColorGroup: c.materialColorGroup,
            hskCode: c.hskCode,
            netWeightKg: c.netWeightKg,
            is100kgQualified: c.is100kgQualified,
            receiptDate: c.receiptDate,
            approvedAt: c.approvedAt,
            initialExpiresAt: c.initialExpiresAt,
            randomInspectionRcno: c.randomInspectionRcno,
            randomApprovedAt: c.randomApprovedAt,
            allRandomHits: c.allRandomHits,
            effectiveExpiresAt: c.effectiveExpiresAt,
            daysRemaining: c.daysRemaining,
            status: c.status,
            isExtendedByRandom: c.isExtendedByRandom,
            customsReuseCount: c.customsReuseCount,
            lastUsedAt: c.lastUsedAt,
            linkedSkuCount: c.linkedSkuCount,
            linkedSkus: c.linkedSkus,
            notes: c.notes,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [quarantineCertifications.userId, quarantineCertifications.receiptNo],
            set: {
              approvalNo: c.approvalNo,
              inspectionType: c.inspectionType,
              manufacturerCode: c.manufacturerCode,
              manufacturerNameEn: c.manufacturerNameEn,
              productNameEn: c.productNameEn,
              productNameKo: c.productNameKo,
              materialColorGroup: c.materialColorGroup,
              hskCode: c.hskCode,
              netWeightKg: c.netWeightKg,
              is100kgQualified: c.is100kgQualified,
              receiptDate: c.receiptDate,
              approvedAt: c.approvedAt,
              initialExpiresAt: c.initialExpiresAt,
              randomInspectionRcno: c.randomInspectionRcno,
              randomApprovedAt: c.randomApprovedAt,
              allRandomHits: c.allRandomHits,
              effectiveExpiresAt: c.effectiveExpiresAt,
              daysRemaining: c.daysRemaining,
              status: c.status,
              isExtendedByRandom: c.isExtendedByRandom,
              customsReuseCount: c.customsReuseCount,
              lastUsedAt: c.lastUsedAt,
              linkedSkuCount: c.linkedSkuCount,
              linkedSkus: c.linkedSkus,
              notes: c.notes,
              updatedAt: now,
            },
          })
      }
    }

    // 3) Upsert SKU mappings (unique by user_id + source_sheet + row_no)
    if (parsed.skuMappings && parsed.skuMappings.length > 0) {
      const productIdMap = await resolveProductIdsBySku(
        workspaceUserId,
        parsed.skuMappings.map((s) => s.sku),
      )
      for (const s of parsed.skuMappings) {
        const productId = productIdMap.get(s.sku) ?? null
        await db
          .insert(quarantineSkuMappings)
          .values({
            userId: workspaceUserId,
            productId,
            sourceSheet: s.sourceSheet,
            rowNo: s.rowNo,
            sku: s.sku,
            productName: s.productName,
            optionSpec: s.optionSpec,
            quarantineType: s.quarantineType,
            rawTargetFlag: s.rawTargetFlag,
            materials: s.materials,
            colors: s.colors,
            manufacturerCode: s.manufacturerCode,
            manufacturerNameEn: s.manufacturerNameEn,
            manufacturerExpiresAt: s.manufacturerExpiresAt,
            manufacturerStatus: s.manufacturerStatus,
            certReceiptNos: s.certReceiptNos,
            partCertifications: s.partCertifications,
            earliestCertExpiresAt: s.earliestCertExpiresAt,
            hasRandomExtension: s.hasRandomExtension,
            legacy100kgText: s.legacy100kgText,
            legacyExpiryText: s.legacyExpiryText,
            customsPhotoAndSpecialNotes: s.customsPhotoAndSpecialNotes,
            isDiscontinued: s.isDiscontinued,
            overallClearanceStatus: s.overallClearanceStatus,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [
              quarantineSkuMappings.userId,
              quarantineSkuMappings.sourceSheet,
              quarantineSkuMappings.rowNo,
            ],
            set: {
              productId,
              sku: s.sku,
              productName: s.productName,
              optionSpec: s.optionSpec,
              quarantineType: s.quarantineType,
              rawTargetFlag: s.rawTargetFlag,
              materials: s.materials,
              colors: s.colors,
              manufacturerCode: s.manufacturerCode,
              manufacturerNameEn: s.manufacturerNameEn,
              manufacturerExpiresAt: s.manufacturerExpiresAt,
              manufacturerStatus: s.manufacturerStatus,
              certReceiptNos: s.certReceiptNos,
              partCertifications: s.partCertifications,
              earliestCertExpiresAt: s.earliestCertExpiresAt,
              hasRandomExtension: s.hasRandomExtension,
              legacy100kgText: s.legacy100kgText,
              legacyExpiryText: s.legacyExpiryText,
              customsPhotoAndSpecialNotes: s.customsPhotoAndSpecialNotes,
              isDiscontinued: s.isDiscontinued,
              overallClearanceStatus: s.overallClearanceStatus,
              updatedAt: now,
            },
          })
      }
    }

    // 4) Upsert prohibited items (unique by user_id + line_no)
    if (parsed.prohibitedItems && parsed.prohibitedItems.length > 0) {
      for (const p of parsed.prohibitedItems) {
        await db
          .insert(quarantineProhibitedItems)
          .values({
            userId: workspaceUserId,
            lineNo: p.lineNo,
            sku: p.sku,
            productName: p.productName,
            optionSpec: p.optionSpec,
            quarantineFlag: p.quarantineFlag,
            banReason: p.banReason,
            materials: p.materials,
            decision: p.decision,
            statusNote: p.statusNote,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [quarantineProhibitedItems.userId, quarantineProhibitedItems.lineNo],
            set: {
              sku: p.sku,
              productName: p.productName,
              optionSpec: p.optionSpec,
              quarantineFlag: p.quarantineFlag,
              banReason: p.banReason,
              materials: p.materials,
              decision: p.decision,
              statusNote: p.statusNote,
              updatedAt: now,
            },
          })
      }
    }

    // 5) Upsert UNI-PASS non-MFDS certs
    if (parsed.nonMfdsUnipassCerts && parsed.nonMfdsUnipassCerts.length > 0) {
      for (const u of parsed.nonMfdsUnipassCerts) {
        await db
          .insert(quarantineUnipassNonMfds)
          .values({
            userId: workspaceUserId,
            reqRqstDt: u.reqRqstDt,
            prcsDttm: u.prcsDttm,
            orgCd: u.orgCd,
            orgNm: u.orgNm,
            formNm: u.formNm,
            reqRqstNo: u.reqRqstNo,
            acapNo: u.acapNo,
            apreNo: u.apreNo,
            hsk: u.hsk,
            prnm: u.prnm,
            blNo: u.blNo,
            status: u.status,
            factory: u.factory,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [
              quarantineUnipassNonMfds.userId,
              quarantineUnipassNonMfds.reqRqstNo,
              quarantineUnipassNonMfds.acapNo,
              quarantineUnipassNonMfds.apreNo,
            ],
            set: {
              reqRqstDt: u.reqRqstDt,
              prcsDttm: u.prcsDttm,
              orgCd: u.orgCd,
              orgNm: u.orgNm,
              formNm: u.formNm,
              hsk: u.hsk,
              prnm: u.prnm,
              blNo: u.blNo,
              status: u.status,
              factory: u.factory,
              updatedAt: now,
            },
          })
      }
    }
  }

  const uniqueSkusInPayload = new Set((parsed.skuMappings ?? []).map((s) => s.sku)).size
  const overview = await getQuarantineOverview(workspaceUserId, { todayYmd: input.todayYmd })

  return {
    ok: true,
    dryRun: parsed.dryRun,
    filteredOut: parsed.filteredOut,
    counts: {
      manufacturers: parsed.manufacturers?.length ?? 0,
      certifications: parsed.certifications?.length ?? 0,
      randomExtendedCertifications: (parsed.certifications ?? []).filter((c) => c.isExtendedByRandom).length,
      skuMappings: parsed.skuMappings?.length ?? 0,
      uniqueSkus: uniqueSkusInPayload,
      prohibitedItems: parsed.prohibitedItems?.length ?? 0,
      nonMfdsUnipassCerts: parsed.nonMfdsUnipassCerts?.length ?? 0,
    },
    summary: overview.summary,
  }
}

/**
 * Recalculates and persists `quarantine_sku_mappings` rows impacted by a certification or manufacturer update.
 */
async function cascadeRecalculateLinkedSkuMappings(
  workspaceUserId: string,
  filter: { receiptNo?: string; manufacturerCode?: string },
  todayYmd?: string,
): Promise<number> {
  const overview = await getQuarantineOverview(workspaceUserId, { todayYmd })
  const targetRows = overview.skuMappings.filter((row) => {
    if (filter.receiptNo) {
      if (
        row.certReceiptNos.includes(filter.receiptNo)
        || row.partCertifications.some((p) => p.receiptNo === filter.receiptNo)
      ) {
        return true
      }
    }
    if (filter.manufacturerCode && row.manufacturerCode === filter.manufacturerCode) {
      return true
    }
    return false
  })

  if (targetRows.length === 0) return 0
  const now = new Date()
  for (const row of targetRows) {
    await db
      .update(quarantineSkuMappings)
      .set({
        manufacturerNameEn: row.manufacturerNameEn,
        manufacturerExpiresAt: row.manufacturerExpiresAt,
        manufacturerStatus: row.manufacturerStatus,
        partCertifications: row.partCertifications,
        earliestCertExpiresAt: row.earliestCertExpiresAt,
        hasRandomExtension: row.hasRandomExtension,
        overallClearanceStatus: row.overallClearanceStatus,
        updatedAt: now,
      })
      .where(and(eq(quarantineSkuMappings.userId, workspaceUserId), eq(quarantineSkuMappings.id, row.id)))
  }
  return targetRows.length
}

export interface UpsertCertificationMutationInput {
  id?: string
  receiptNo: string
  approvalNo?: string | null
  inspectionType?: string
  manufacturerCode?: string | null
  manufacturerNameEn?: string | null
  productNameEn?: string | null
  productNameKo?: string | null
  materialColorGroup?: string | null
  hskCode?: string | null
  netWeightKg?: number | string | null
  is100kgQualified?: boolean
  receiptDate?: string | null
  approvedAt?: string | null
  randomInspectionRcno?: string | null
  randomApprovedAt?: string | null
  allRandomHits?: string[]
  customsReuseCount?: number
  lastUsedAt?: string | null
  linkedSkus?: string[]
  notes?: string | null
}

export async function saveQuarantineCertification(
  workspaceUserId: string,
  input: UpsertCertificationMutationInput,
  options?: { todayYmd?: string },
): Promise<{
  certification: QuarantineCertificationView
  recalculatedSkuRows: number
}> {
  const receiptNo = input.receiptNo.trim()
  if (!receiptNo) {
    throw new Error('접수번호(실적번호)는 필수입니다.')
  }

  const today = normalizeDateYmd(options?.todayYmd) ?? getKstTodayYmd()
  const existing = input.id
    ? (
        await db
          .select()
          .from(quarantineCertifications)
          .where(and(eq(quarantineCertifications.userId, workspaceUserId), eq(quarantineCertifications.id, input.id)))
          .limit(1)
      )[0]
    : (
        await db
          .select()
          .from(quarantineCertifications)
          .where(and(eq(quarantineCertifications.userId, workspaceUserId), eq(quarantineCertifications.receiptNo, receiptNo)))
          .limit(1)
      )[0]

  const approvedAt = input.approvedAt !== undefined ? normalizeDateYmd(input.approvedAt) : (existing?.approvedAt ?? null)
  const randomApprovedAt =
    input.randomApprovedAt !== undefined ? normalizeDateYmd(input.randomApprovedAt) : (existing?.randomApprovedAt ?? null)
  const randomInspectionRcno =
    input.randomInspectionRcno !== undefined
      ? toNullableString(input.randomInspectionRcno)
      : (existing?.randomInspectionRcno ?? null)

  const dates = computeCertificationDates({
    approvedAt,
    initialExpiresAt: existing?.initialExpiresAt ?? null,
    randomApprovedAt,
    effectiveExpiresAt: existing?.effectiveExpiresAt ?? null,
    todayYmd: today,
  })

  const hits = new Set<string>(
    input.allRandomHits !== undefined
      ? toStringArray(input.allRandomHits)
      : (existing?.allRandomHits ?? []),
  )
  if (randomInspectionRcno) hits.add(randomInspectionRcno)

  const linkedSkus =
    input.linkedSkus !== undefined ? toStringArray(input.linkedSkus) : (existing?.linkedSkus ?? [])
  const now = new Date()

  const values = {
    receiptNo,
    approvalNo: input.approvalNo !== undefined ? toNullableString(input.approvalNo) : (existing?.approvalNo ?? null),
    inspectionType: toCleanString(input.inspectionType) || existing?.inspectionType || '정밀',
    manufacturerCode:
      input.manufacturerCode !== undefined
        ? toNullableString(input.manufacturerCode)
        : (existing?.manufacturerCode ?? null),
    manufacturerNameEn:
      input.manufacturerNameEn !== undefined
        ? toNullableString(input.manufacturerNameEn)
        : (existing?.manufacturerNameEn ?? null),
    productNameEn:
      input.productNameEn !== undefined ? toNullableString(input.productNameEn) : (existing?.productNameEn ?? null),
    productNameKo:
      input.productNameKo !== undefined ? toNullableString(input.productNameKo) : (existing?.productNameKo ?? null),
    materialColorGroup:
      input.materialColorGroup !== undefined
        ? toNullableString(input.materialColorGroup)
        : (existing?.materialColorGroup ?? null),
    hskCode: input.hskCode !== undefined ? toNullableString(input.hskCode) : (existing?.hskCode ?? null),
    netWeightKg:
      input.netWeightKg !== undefined ? toNullableNumericString(input.netWeightKg) : (existing?.netWeightKg ?? null),
    is100kgQualified:
      input.is100kgQualified !== undefined ? Boolean(input.is100kgQualified) : (existing?.is100kgQualified ?? false),
    receiptDate:
      input.receiptDate !== undefined ? normalizeDateYmd(input.receiptDate) : (existing?.receiptDate ?? null),
    approvedAt: dates.approvedAt,
    initialExpiresAt: dates.initialExpiresAt,
    randomInspectionRcno,
    randomApprovedAt: dates.randomApprovedAt,
    allRandomHits: [...hits],
    effectiveExpiresAt: dates.effectiveExpiresAt,
    daysRemaining: dates.daysRemaining,
    status: dates.status,
    isExtendedByRandom: dates.isExtendedByRandom,
    customsReuseCount:
      input.customsReuseCount !== undefined
        ? toNonNegativeInt(input.customsReuseCount, 0)
        : (existing?.customsReuseCount ?? 0),
    lastUsedAt: input.lastUsedAt !== undefined ? normalizeDateYmd(input.lastUsedAt) : (existing?.lastUsedAt ?? null),
    linkedSkus,
    linkedSkuCount: linkedSkus.length,
    notes: input.notes !== undefined ? toNullableString(input.notes) : (existing?.notes ?? null),
    updatedAt: now,
  }

  let savedRow: typeof quarantineCertifications.$inferSelect
  if (existing) {
    const [updated] = await db
      .update(quarantineCertifications)
      .set(values)
      .where(and(eq(quarantineCertifications.userId, workspaceUserId), eq(quarantineCertifications.id, existing.id)))
      .returning()
    savedRow = updated
  } else {
    const [inserted] = await db
      .insert(quarantineCertifications)
      .values({ userId: workspaceUserId, ...values })
      .returning()
    savedRow = inserted
  }

  const recalculatedSkuRows = await cascadeRecalculateLinkedSkuMappings(
    workspaceUserId,
    { receiptNo: savedRow.receiptNo },
    today,
  )

  return {
    certification: {
      id: savedRow.id,
      receiptNo: savedRow.receiptNo,
      approvalNo: savedRow.approvalNo,
      inspectionType: savedRow.inspectionType,
      manufacturerCode: savedRow.manufacturerCode,
      manufacturerNameEn: savedRow.manufacturerNameEn,
      productNameEn: savedRow.productNameEn,
      productNameKo: savedRow.productNameKo,
      materialColorGroup: savedRow.materialColorGroup,
      hskCode: savedRow.hskCode,
      netWeightKg: savedRow.netWeightKg !== null ? Number(savedRow.netWeightKg) : null,
      is100kgQualified: savedRow.is100kgQualified,
      receiptDate: savedRow.receiptDate,
      approvedAt: savedRow.approvedAt,
      initialExpiresAt: savedRow.initialExpiresAt,
      randomInspectionRcno: savedRow.randomInspectionRcno,
      randomApprovedAt: savedRow.randomApprovedAt,
      allRandomHits: savedRow.allRandomHits ?? [],
      effectiveExpiresAt: savedRow.effectiveExpiresAt,
      daysRemaining: dates.daysRemaining,
      status: dates.status,
      isExtendedByRandom: dates.isExtendedByRandom,
      customsReuseCount: savedRow.customsReuseCount,
      lastUsedAt: savedRow.lastUsedAt,
      linkedSkuCount: savedRow.linkedSkuCount,
      linkedSkus: savedRow.linkedSkus ?? [],
      notes: savedRow.notes,
      updatedAt: savedRow.updatedAt.toISOString(),
    },
    recalculatedSkuRows,
  }
}

export interface UpsertManufacturerMutationInput {
  id?: string
  manufacturerCode: string
  manufacturerNameEn?: string
  country?: string
  category?: string
  firstRegisteredAt?: string | null
  lastRenewedAt?: string | null
  latestCivilAppNo?: string | null
  expiresAt?: string | null
  status?: string | null
  totalDeclarations?: number
  declarations2026?: number
  notes?: string | null
}

export async function saveQuarantineManufacturer(
  workspaceUserId: string,
  input: UpsertManufacturerMutationInput,
  options?: { todayYmd?: string },
): Promise<{
  manufacturer: QuarantineManufacturerView
  recalculatedSkuRows: number
}> {
  const manufacturerCode = input.manufacturerCode.trim()
  if (!manufacturerCode) {
    throw new Error('해외제조업소 코드(예: CN000013686)는 필수입니다.')
  }
  const today = normalizeDateYmd(options?.todayYmd) ?? getKstTodayYmd()

  const existing = input.id
    ? (
        await db
          .select()
          .from(quarantineManufacturers)
          .where(and(eq(quarantineManufacturers.userId, workspaceUserId), eq(quarantineManufacturers.id, input.id)))
          .limit(1)
      )[0]
    : (
        await db
          .select()
          .from(quarantineManufacturers)
          .where(
            and(
              eq(quarantineManufacturers.userId, workspaceUserId),
              eq(quarantineManufacturers.manufacturerCode, manufacturerCode),
            ),
          )
          .limit(1)
      )[0]

  const expiresAt = input.expiresAt !== undefined ? normalizeDateYmd(input.expiresAt) : (existing?.expiresAt ?? null)
  const fallbackStatus =
    (input.status !== undefined ? toNullableString(input.status) : existing?.status)
    ?? (expiresAt ? '유효' : '공유코드(통관정상)')
  const computed = computeManufacturerExpiryStatus(expiresAt, fallbackStatus, today)
  const now = new Date()

  const values = {
    manufacturerCode,
    manufacturerNameEn:
      input.manufacturerNameEn !== undefined
        ? toCleanString(input.manufacturerNameEn)
        : (existing?.manufacturerNameEn ?? ''),
    country: input.country !== undefined ? toCleanString(input.country) : (existing?.country ?? '중국 (CN)'),
    category: input.category !== undefined ? toCleanString(input.category) : (existing?.category ?? ''),
    firstRegisteredAt:
      input.firstRegisteredAt !== undefined
        ? normalizeDateYmd(input.firstRegisteredAt)
        : (existing?.firstRegisteredAt ?? null),
    lastRenewedAt:
      input.lastRenewedAt !== undefined ? normalizeDateYmd(input.lastRenewedAt) : (existing?.lastRenewedAt ?? null),
    latestCivilAppNo:
      input.latestCivilAppNo !== undefined
        ? toNullableString(input.latestCivilAppNo)
        : (existing?.latestCivilAppNo ?? null),
    expiresAt,
    daysRemaining: computed.daysRemaining,
    status: computed.status,
    totalDeclarations:
      input.totalDeclarations !== undefined
        ? toNonNegativeInt(input.totalDeclarations, 0)
        : (existing?.totalDeclarations ?? 0),
    declarations2026:
      input.declarations2026 !== undefined
        ? toNonNegativeInt(input.declarations2026, 0)
        : (existing?.declarations2026 ?? 0),
    linkedSkuCount: existing?.linkedSkuCount ?? 0,
    notes: input.notes !== undefined ? toNullableString(input.notes) : (existing?.notes ?? null),
    updatedAt: now,
  }

  let savedRow: typeof quarantineManufacturers.$inferSelect
  if (existing) {
    const [updated] = await db
      .update(quarantineManufacturers)
      .set(values)
      .where(and(eq(quarantineManufacturers.userId, workspaceUserId), eq(quarantineManufacturers.id, existing.id)))
      .returning()
    savedRow = updated
  } else {
    const [inserted] = await db
      .insert(quarantineManufacturers)
      .values({ userId: workspaceUserId, ...values })
      .returning()
    savedRow = inserted
  }

  const recalculatedSkuRows = await cascadeRecalculateLinkedSkuMappings(
    workspaceUserId,
    { manufacturerCode: savedRow.manufacturerCode },
    today,
  )

  return {
    manufacturer: {
      id: savedRow.id,
      manufacturerCode: savedRow.manufacturerCode,
      manufacturerNameEn: savedRow.manufacturerNameEn,
      country: savedRow.country,
      category: savedRow.category,
      firstRegisteredAt: savedRow.firstRegisteredAt,
      lastRenewedAt: savedRow.lastRenewedAt,
      latestCivilAppNo: savedRow.latestCivilAppNo,
      expiresAt: savedRow.expiresAt,
      daysRemaining: computed.daysRemaining,
      status: computed.status,
      totalDeclarations: savedRow.totalDeclarations,
      declarations2026: savedRow.declarations2026,
      linkedSkuCount: savedRow.linkedSkuCount,
      notes: savedRow.notes,
      updatedAt: savedRow.updatedAt.toISOString(),
    },
    recalculatedSkuRows,
  }
}

export interface UpsertSkuMappingMutationInput {
  id?: string
  sourceSheet?: string
  rowNo?: number
  sku: string
  productName: string
  optionSpec?: string | null
  quarantineType?: string
  materials?: string | null
  colors?: string | null
  manufacturerCode?: string | null
  certReceiptNos?: string[]
  customsPhotoAndSpecialNotes?: string | null
  isDiscontinued?: boolean
}

export async function saveQuarantineSkuMapping(
  workspaceUserId: string,
  input: UpsertSkuMappingMutationInput,
  options?: { todayYmd?: string },
): Promise<QuarantineSkuMappingView> {
  const sku = input.sku.trim()
  if (!sku || isExcelHeaderSku(sku)) {
    throw new Error('유효한 품목코드(SKU)를 입력해 주세요.')
  }
  const productName = input.productName.trim()
  if (!productName) {
    throw new Error('품목명은 필수입니다.')
  }

  const today = normalizeDateYmd(options?.todayYmd) ?? getKstTodayYmd()
  const existing = input.id
    ? (
        await db
          .select()
          .from(quarantineSkuMappings)
          .where(and(eq(quarantineSkuMappings.userId, workspaceUserId), eq(quarantineSkuMappings.id, input.id)))
          .limit(1)
      )[0]
    : undefined

  const sourceSheet = toCleanString(input.sourceSheet) || existing?.sourceSheet || '제품별 검역 정보'
  let rowNo = input.rowNo && input.rowNo > 0 ? input.rowNo : existing?.rowNo
  if (!rowNo) {
    const [maxRow] = await db
      .select({ maxNo: sql<number>`COALESCE(MAX(${quarantineSkuMappings.rowNo}), 0)` })
      .from(quarantineSkuMappings)
      .where(and(eq(quarantineSkuMappings.userId, workspaceUserId), eq(quarantineSkuMappings.sourceSheet, sourceSheet)))
    rowNo = Number(maxRow?.maxNo ?? 0) + 1
  }

  const manufacturerCode =
    input.manufacturerCode !== undefined
      ? toNullableString(input.manufacturerCode)
      : (existing?.manufacturerCode ?? null)
  const certReceiptNos =
    input.certReceiptNos !== undefined
      ? toStringArray(input.certReceiptNos)
      : (existing?.certReceiptNos ?? [])
  const quarantineType = toCleanString(input.quarantineType) || existing?.quarantineType || '식품검역(기구·용기)'
  const isDiscontinued =
    input.isDiscontinued !== undefined ? Boolean(input.isDiscontinued) : (existing?.isDiscontinued ?? false)

  // Look up live manufacturer & certifications to compute partCertifications and clearance status
  const [mfrRow, certRows, productMap] = await Promise.all([
    manufacturerCode
      ? db
          .select()
          .from(quarantineManufacturers)
          .where(
            and(
              eq(quarantineManufacturers.userId, workspaceUserId),
              eq(quarantineManufacturers.manufacturerCode, manufacturerCode),
            ),
          )
          .limit(1)
          .then((rows) => rows[0] ?? null)
      : Promise.resolve(null),
    certReceiptNos.length > 0
      ? db
          .select()
          .from(quarantineCertifications)
          .where(
            and(
              eq(quarantineCertifications.userId, workspaceUserId),
              inArray(quarantineCertifications.receiptNo, certReceiptNos),
            ),
          )
      : Promise.resolve([]),
    resolveProductIdsBySku(workspaceUserId, [sku]),
  ])

  const certByReceipt = new Map(certRows.map((c) => [c.receiptNo, c]))
  const existingPartByReceipt = new Map((existing?.partCertifications ?? []).map((p) => [p.receiptNo, p]))
  const partCertifications: QuarantinePartCertification[] = certReceiptNos.map((rc) => {
    const live = certByReceipt.get(rc)
    const prev = existingPartByReceipt.get(rc)
    if (live) {
      const dates = computeCertificationDates({
        approvedAt: live.approvedAt,
        initialExpiresAt: live.initialExpiresAt,
        randomApprovedAt: live.randomApprovedAt,
        effectiveExpiresAt: live.effectiveExpiresAt,
        todayYmd: today,
      })
      return {
        receiptNo: rc,
        materialColor: prev?.materialColor || live.materialColorGroup || '',
        approvedAt: dates.approvedAt,
        randomRcno: live.randomInspectionRcno,
        expiresAt: dates.effectiveExpiresAt,
        status: dates.status,
        is100kg: live.is100kgQualified,
        isExtendedByRandom: dates.isExtendedByRandom,
      }
    }
    return (
      prev ?? {
        receiptNo: rc,
        materialColor: '',
        approvedAt: null,
        randomRcno: null,
        expiresAt: null,
        status: '확인필요',
        is100kg: false,
        isExtendedByRandom: false,
      }
    )
  })

  const mfrComputed = mfrRow
    ? computeManufacturerExpiryStatus(mfrRow.expiresAt, mfrRow.status, today)
    : { daysRemaining: null, status: manufacturerCode ? '미등록업소' : '미지정' }

  const partExpiries = partCertifications
    .map((p) => normalizeDateYmd(p.expiresAt))
    .filter((d): d is string => Boolean(d))
    .sort()
  const earliestCertExpiresAt = partExpiries[0] ?? null
  const hasRandomExtension = partCertifications.some((p) => Boolean(p.isExtendedByRandom || p.randomRcno))

  const overallClearanceStatus = computeOverallClearanceStatus({
    isDiscontinued,
    quarantineType,
    manufacturerStatus: mfrComputed.status,
    certReceiptNos,
    partCertifications,
    earliestCertExpiresAt,
    todayYmd: today,
  })

  const now = new Date()
  const values = {
    productId: productMap.get(sku) ?? existing?.productId ?? null,
    sourceSheet,
    rowNo,
    sku,
    productName,
    optionSpec: input.optionSpec !== undefined ? toNullableString(input.optionSpec) : (existing?.optionSpec ?? null),
    quarantineType,
    materials: input.materials !== undefined ? toNullableString(input.materials) : (existing?.materials ?? null),
    colors: input.colors !== undefined ? toNullableString(input.colors) : (existing?.colors ?? null),
    manufacturerCode,
    manufacturerNameEn: mfrRow?.manufacturerNameEn ?? existing?.manufacturerNameEn ?? null,
    manufacturerExpiresAt: mfrRow?.expiresAt ?? null,
    manufacturerStatus: mfrComputed.status,
    certReceiptNos,
    partCertifications,
    earliestCertExpiresAt,
    hasRandomExtension,
    customsPhotoAndSpecialNotes:
      input.customsPhotoAndSpecialNotes !== undefined
        ? toNullableString(input.customsPhotoAndSpecialNotes)
        : (existing?.customsPhotoAndSpecialNotes ?? null),
    isDiscontinued,
    overallClearanceStatus,
    updatedAt: now,
  }

  let savedRow: typeof quarantineSkuMappings.$inferSelect
  if (existing) {
    const [updated] = await db
      .update(quarantineSkuMappings)
      .set(values)
      .where(and(eq(quarantineSkuMappings.userId, workspaceUserId), eq(quarantineSkuMappings.id, existing.id)))
      .returning()
    savedRow = updated
  } else {
    const [inserted] = await db
      .insert(quarantineSkuMappings)
      .values({ userId: workspaceUserId, ...values })
      .returning()
    savedRow = inserted
  }

  return {
    id: savedRow.id,
    productId: savedRow.productId,
    sourceSheet: savedRow.sourceSheet,
    rowNo: savedRow.rowNo,
    sku: savedRow.sku,
    productName: savedRow.productName,
    optionSpec: savedRow.optionSpec,
    quarantineType: savedRow.quarantineType,
    rawTargetFlag: savedRow.rawTargetFlag,
    materials: savedRow.materials,
    colors: savedRow.colors,
    manufacturerCode: savedRow.manufacturerCode,
    manufacturerNameEn: savedRow.manufacturerNameEn,
    manufacturerExpiresAt: savedRow.manufacturerExpiresAt,
    manufacturerDaysRemaining: mfrComputed.daysRemaining,
    manufacturerStatus: savedRow.manufacturerStatus,
    certReceiptNos: savedRow.certReceiptNos ?? [],
    partCertifications: savedRow.partCertifications ?? [],
    earliestCertExpiresAt: savedRow.earliestCertExpiresAt,
    earliestCertDaysRemaining: computeDaysRemaining(savedRow.earliestCertExpiresAt, today),
    hasRandomExtension: savedRow.hasRandomExtension,
    legacy100kgText: savedRow.legacy100kgText,
    legacyExpiryText: savedRow.legacyExpiryText,
    customsPhotoAndSpecialNotes: savedRow.customsPhotoAndSpecialNotes,
    hasSpecialPhotoNote: hasSpecialCustomsPhotoNote(savedRow.customsPhotoAndSpecialNotes),
    isDiscontinued: savedRow.isDiscontinued,
    overallClearanceStatus: savedRow.overallClearanceStatus,
    updatedAt: savedRow.updatedAt.toISOString(),
  }
}
