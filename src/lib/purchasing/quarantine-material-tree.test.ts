import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  buildQuarantineMaterialTree,
  extractPairsFromClauseText,
} from './quarantine-material-tree'
import { parseQuarantineSyncPayload } from './quarantine'
import {
  computeCertificationDates,
  computeDaysRemaining,
  computeManufacturerExpiryStatus,
  hasSpecialCustomsPhotoNote,
  type QuarantineCertificationView,
  type QuarantineManufacturerView,
  type QuarantineSkuMappingView,
} from './quarantine-types'

const MASTER_PAYLOAD_PATH =
  '/Users/tapeoff/Desktop/TPO/outputs/food_quarantine_20261231/quarantine_master_payload.json'
const AS_OF_DATE = '2026-12-31'

describe('computeManufacturerExpiryStatus (strict 30-day renewal rule)', () => {
  it('marks >30 days remaining as 유효, 0..30 days as 갱신필요(30일내), and <0 days as 만료', () => {
    // 138 days remaining (RUIAN YUQI 2027-05-18) -> 유효 (no 180d/90d early alert!)
    expect(computeManufacturerExpiryStatus('2027-05-18', '갱신예정(180일내)', AS_OF_DATE)).toEqual({
      daysRemaining: 138,
      status: '유효',
    })
    // 31 days remaining -> 유효
    expect(computeManufacturerExpiryStatus('2027-01-31', '유효', AS_OF_DATE)).toEqual({
      daysRemaining: 31,
      status: '유효',
    })
    // 30 days remaining -> 갱신필요(30일내)
    expect(computeManufacturerExpiryStatus('2027-01-30', '유효', AS_OF_DATE)).toEqual({
      daysRemaining: 30,
      status: '갱신필요(30일내)',
    })
    // 19 days remaining (HUBEI SPORTMAN 2027-01-19) -> 갱신필요(30일내)
    expect(computeManufacturerExpiryStatus('2027-01-19', '유효', AS_OF_DATE)).toEqual({
      daysRemaining: 19,
      status: '갱신필요(30일내)',
    })
    // 0 days remaining -> 갱신필요(30일내)
    expect(computeManufacturerExpiryStatus('2026-12-31', '유효', AS_OF_DATE)).toEqual({
      daysRemaining: 0,
      status: '갱신필요(30일내)',
    })
    // -1 day -> 만료
    expect(computeManufacturerExpiryStatus('2026-12-30', '유효', AS_OF_DATE)).toEqual({
      daysRemaining: -1,
      status: '만료',
    })
    // Shared code (no expiry) -> preserves fallback status
    expect(computeManufacturerExpiryStatus(null, '공유코드(통관정상)', AS_OF_DATE)).toEqual({
      daysRemaining: null,
      status: '공유코드(통관정상)',
    })
  })
})

describe('extractPairsFromClauseText', () => {
  it('separates composite multi-material and tinted-transparent strings accurately', () => {
    const p1 = extractPairsFromClauseText('PP연두색 · 스테인레스')
    expect(p1).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ materialGroup: 'pp', colorGroup: 'green_mint' }),
        expect.objectContaining({ materialGroup: 'stainless_metal', colorGroup: 'silver_metal' }),
      ]),
    )

    const p2 = extractPairsFromClauseText('반투명 흰색 고무제 · 크림, 베이지 PLA')
    expect(p2).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ materialGroup: 'silicone_rubber', colorGroup: 'translucent' }),
        expect.objectContaining({ materialGroup: 'other_plastic', colorGroup: 'beige_cream', subPlasticTag: 'PLA' }),
      ]),
    )

    const p3 = extractPairsFromClauseText('PP 투명 검정색 뚜껑')
    expect(p3).toEqual([
      expect.objectContaining({
        materialGroup: 'pp',
        colorGroup: 'black',
        partLabel: '뚜껑/덮개',
      }),
    ])

    // Must never misclassify '검은색' as '은색' (silver)!
    const p4 = extractPairsFromClauseText('검정고무제 뚜껑 · 검은색 고무제')
    expect(p4).toEqual([
      expect.objectContaining({
        materialGroup: 'silicone_rubber',
        colorGroup: 'black',
      }),
    ])

    // Must never drop '가열조리용' glass color due to '가열'
    const p5 = extractPairsFromClauseText('녹색투명 착색유리제 가열조리용/')
    expect(p5).toEqual([
      expect.objectContaining({
        materialGroup: 'glass',
        colorGroup: 'green_mint',
      }),
    ])
  })
})

describe('buildQuarantineMaterialTree on real quarantine_master_payload.json', () => {
  it('classifies all 93 certs and 241 food SKUs with 0 unclassified, preserving 7 random +5y certs and 144 photo notes', () => {
    expect(fs.existsSync(MASTER_PAYLOAD_PATH)).toBe(true)
    const raw = JSON.parse(fs.readFileSync(MASTER_PAYLOAD_PATH, 'utf8'))
    const parsed = parseQuarantineSyncPayload(raw, true, AS_OF_DATE)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const nowIso = `${AS_OF_DATE}T00:00:00.000Z`
    const manufacturers: QuarantineManufacturerView[] = (parsed.manufacturers ?? []).map((m, idx) => {
      const c = computeManufacturerExpiryStatus(m.expiresAt, m.status, AS_OF_DATE)
      return {
        id: `mfr-${idx}`,
        ...m,
        daysRemaining: c.daysRemaining,
        status: c.status,
        updatedAt: nowIso,
      }
    })
    const mfrMap = new Map(manufacturers.map((m) => [m.manufacturerCode, m]))

    const certifications: QuarantineCertificationView[] = (parsed.certifications ?? []).map((c, idx) => {
      const d = computeCertificationDates({
        approvedAt: c.approvedAt,
        initialExpiresAt: c.initialExpiresAt,
        randomApprovedAt: c.randomApprovedAt,
        effectiveExpiresAt: c.effectiveExpiresAt,
        todayYmd: AS_OF_DATE,
      })
      return {
        id: `cert-${idx}`,
        ...c,
        netWeightKg: c.netWeightKg !== null ? Number(c.netWeightKg) : null,
        approvedAt: d.approvedAt,
        initialExpiresAt: d.initialExpiresAt,
        randomApprovedAt: d.randomApprovedAt,
        effectiveExpiresAt: d.effectiveExpiresAt,
        daysRemaining: d.daysRemaining,
        status: d.status,
        isExtendedByRandom: d.isExtendedByRandom,
        updatedAt: nowIso,
      }
    })

    const skuMappings: QuarantineSkuMappingView[] = (parsed.skuMappings ?? []).map((s, idx) => {
      const mfr = s.manufacturerCode ? mfrMap.get(s.manufacturerCode) : undefined
      return {
        id: `sku-${idx}`,
        productId: null,
        ...s,
        manufacturerDaysRemaining: mfr?.daysRemaining ?? null,
        manufacturerStatus: mfr?.status ?? s.manufacturerStatus,
        earliestCertDaysRemaining: computeDaysRemaining(s.earliestCertExpiresAt, AS_OF_DATE),
        hasSpecialPhotoNote: hasSpecialCustomsPhotoNote(s.customsPhotoAndSpecialNotes),
        updatedAt: nowIso,
      }
    })

    const tree = buildQuarantineMaterialTree({ manufacturers, certifications, skuMappings })

    expect(tree.stats).toMatchObject({
      materialGroupCount: 8,
      totalCertifications: 93,
      classifiedCertifications: 93,
      unclassifiedCertifications: 0,
      randomExtendedCertifications: 7,
      totalSkuRows: 290,
      uniqueSkuCount: 256,
      foodQuarantineUniqueSkuCount: 241,
      classifiedFoodSkuCount: 241,
      unclassifiedFoodSkuCount: 0,
      specialPhotoNoteRowCount: 144,
    })

    // Verify composite multi-part SKU 100704-0001 (오토 마그네틱 머그: 스테인리스,pp,고무제) appears in all 4 true rooms
    const findSkuInRoom = (mg: string, cg: string, sku: string) =>
      tree.groups
        .find((g) => g.materialGroup === mg)
        ?.colors.find((c) => c.colorGroup === cg)
        ?.skus.some((s) => s.mapping.sku === sku) ?? false

    expect(findSkuInRoom('stainless_metal', 'silver_metal', '100704-0001')).toBe(true)
    expect(findSkuInRoom('pp', 'black', '100704-0001')).toBe(true)
    expect(findSkuInRoom('pp', 'white', '100704-0001')).toBe(true)
    expect(findSkuInRoom('silicone_rubber', 'translucent', '100704-0001')).toBe(true)

    // Verify multi-row SKU 111245-0002 (히카리 쌀 보관통) maps cleanly to PP/white, stainless/silver, rubber/translucent
    expect(findSkuInRoom('pp', 'white', '111245-0002')).toBe(true)
    expect(findSkuInRoom('stainless_metal', 'silver_metal', '111245-0002')).toBe(true)
    expect(findSkuInRoom('silicone_rubber', 'translucent', '111245-0002')).toBe(true)

    // Verify no '실버' ghost bucket exists inside silicone_rubber
    const siliconeGroup = tree.groups.find((g) => g.materialGroup === 'silicone_rubber')
    expect(siliconeGroup?.colors.some((c) => c.colorGroup === 'silver_metal')).toBe(false)

    // Verify glass uncolored SKUs are under translucent (not other_mixed)
    const glassGroup = tree.groups.find((g) => g.materialGroup === 'glass')
    const glassOtherSkus = glassGroup?.colors.find((c) => c.colorGroup === 'other_mixed')?.skus.length ?? 0
    expect(glassOtherSkus).toBe(0)
  })
})
