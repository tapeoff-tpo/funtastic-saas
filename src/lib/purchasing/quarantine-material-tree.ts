import type {
  QuarantineCertificationView,
  QuarantineManufacturerView,
  QuarantineOverviewData,
  QuarantinePartCertification,
  QuarantineSkuMappingView,
} from './quarantine-types'

export type MaterialGroupKey =
  | 'stainless_metal'
  | 'glass'
  | 'pp'
  | 'silicone_rubber'
  | 'ceramic'
  | 'other_plastic'
  | 'wood_natural'
  | 'non_food_other'

export type ColorGroupKey =
  | 'white'
  | 'translucent'
  | 'silver_metal'
  | 'black'
  | 'gray'
  | 'beige_cream'
  | 'purple'
  | 'brown_wood'
  | 'yellow_orange'
  | 'green_mint'
  | 'pink_red'
  | 'blue_navy'
  | 'other_mixed'

export interface MaterialGroupMeta {
  key: MaterialGroupKey
  label: string
  shortLabel: string
  description: string
  order: number
  badgeClass: string
  activeBorderClass: string
}

export interface ColorGroupMeta {
  key: ColorGroupKey
  label: string
  shortLabel: string
  swatchCss: string
  borderCss: string
  order: number
}

export const MATERIAL_GROUP_META: Record<MaterialGroupKey, MaterialGroupMeta> = {
  stainless_metal: {
    key: 'stainless_metal',
    label: '스테인리스 · 금속제',
    shortLabel: '스테인리스·금속',
    description: 'SUS304 · SUS316 · 스테인리스제 · 금속제',
    order: 1,
    badgeClass: 'bg-slate-100 text-slate-800 border-slate-300',
    activeBorderClass: 'border-slate-700 bg-slate-900 text-white',
  },
  glass: {
    key: 'glass',
    label: '유리제',
    shortLabel: '유리제',
    description: '무착색·내열강화·가열조리용·착색유리제',
    order: 2,
    badgeClass: 'bg-sky-50 text-sky-900 border-sky-200',
    activeBorderClass: 'border-sky-700 bg-sky-700 text-white',
  },
  pp: {
    key: 'pp',
    label: '합성수지제 — PP (폴리프로필렌)',
    shortLabel: 'PP (폴리프로필렌)',
    description: '주력 PP · 폴리프로필렌 뚜껑/본체/용기',
    order: 3,
    badgeClass: 'bg-indigo-50 text-indigo-900 border-indigo-200',
    activeBorderClass: 'border-indigo-700 bg-indigo-700 text-white',
  },
  silicone_rubber: {
    key: 'silicone_rubber',
    label: '실리콘 · 고무제',
    shortLabel: '실리콘·고무제',
    description: '실리콘고무제 · 식약처 고무제 · 패킹 · TPR',
    order: 4,
    badgeClass: 'bg-teal-50 text-teal-900 border-teal-200',
    activeBorderClass: 'border-teal-700 bg-teal-700 text-white',
  },
  ceramic: {
    key: 'ceramic',
    label: '도자기 · 세라믹제',
    shortLabel: '도자기·세라믹',
    description: '도자기제 · 세라믹 식기/머그/접시',
    order: 5,
    badgeClass: 'bg-amber-50 text-amber-900 border-amber-200',
    activeBorderClass: 'border-amber-700 bg-amber-700 text-white',
  },
  other_plastic: {
    key: 'other_plastic',
    label: '합성수지제 — 기타 플라스틱',
    shortLabel: '기타 플라스틱',
    description: 'PS · PLA · AS · PC · PE · ABS · 트라이탄 등',
    order: 6,
    badgeClass: 'bg-violet-50 text-violet-900 border-violet-200',
    activeBorderClass: 'border-violet-700 bg-violet-700 text-white',
  },
  wood_natural: {
    key: 'wood_natural',
    label: '목재 · 대나무 · 천연소재',
    shortLabel: '목재·천연소재',
    description: '나무제 · 호두/너도밤나무 · 수세미 · 천연식물성',
    order: 7,
    badgeClass: 'bg-emerald-50 text-emerald-900 border-emerald-200',
    activeBorderClass: 'border-emerald-700 bg-emerald-700 text-white',
  },
  non_food_other: {
    key: 'non_food_other',
    label: '비식품 (KC·식물) / 기타',
    shortLabel: 'KC · 기타',
    description: 'KC인증·안전확인 및 비식약처 기타 품목',
    order: 8,
    badgeClass: 'bg-zinc-100 text-zinc-700 border-zinc-300',
    activeBorderClass: 'border-zinc-700 bg-zinc-700 text-white',
  },
}

export const COLOR_GROUP_META: Record<ColorGroupKey, ColorGroupMeta> = {
  white: {
    key: 'white',
    label: '화이트 / 백색',
    shortLabel: '화이트',
    swatchCss: '#FFFFFF',
    borderCss: '#94A3B8',
    order: 1,
  },
  translucent: {
    key: 'translucent',
    label: '반투명 / 투명 / 클리어',
    shortLabel: '반투명·투명',
    swatchCss: 'linear-gradient(135deg, #E0F2FE 0%, #FFFFFF 52%, #BAE6FD 100%)',
    borderCss: '#38BDF8',
    order: 2,
  },
  silver_metal: {
    key: 'silver_metal',
    label: '실버 / 무도장 금속',
    shortLabel: '실버·무도장',
    swatchCss: 'linear-gradient(135deg, #F1F5F9 0%, #94A3B8 55%, #CBD5E1 100%)',
    borderCss: '#64748B',
    order: 3,
  },
  black: {
    key: 'black',
    label: '블랙 / 흑색',
    shortLabel: '블랙',
    swatchCss: '#1E293B',
    borderCss: '#0F172A',
    order: 4,
  },
  gray: {
    key: 'gray',
    label: '그레이 / 회색',
    shortLabel: '그레이',
    swatchCss: '#94A3B8',
    borderCss: '#64748B',
    order: 5,
  },
  beige_cream: {
    key: 'beige_cream',
    label: '베이지 / 아이보리 / 크림',
    shortLabel: '베이지·크림',
    swatchCss: '#F3E5C8',
    borderCss: '#D4B483',
    order: 6,
  },
  purple: {
    key: 'purple',
    label: '퍼플 / 보라',
    shortLabel: '퍼플·보라',
    swatchCss: '#A855F7',
    borderCss: '#7E22CE',
    order: 7,
  },
  brown_wood: {
    key: 'brown_wood',
    label: '브라운 / 우드(천연목색)',
    shortLabel: '브라운·우드',
    swatchCss: '#92400E',
    borderCss: '#78350F',
    order: 8,
  },
  yellow_orange: {
    key: 'yellow_orange',
    label: '옐로우 / 오렌지',
    shortLabel: '옐로우·오렌지',
    swatchCss: '#F59E0B',
    borderCss: '#D97706',
    order: 9,
  },
  green_mint: {
    key: 'green_mint',
    label: '그린 / 민트',
    shortLabel: '그린·민트',
    swatchCss: '#22C55E',
    borderCss: '#15803D',
    order: 10,
  },
  pink_red: {
    key: 'pink_red',
    label: '핑크 / 레드',
    shortLabel: '핑크·레드',
    swatchCss: '#F472B6',
    borderCss: '#DB2777',
    order: 11,
  },
  blue_navy: {
    key: 'blue_navy',
    label: '블루 / 네이비',
    shortLabel: '블루·네이비',
    swatchCss: '#3B82F6',
    borderCss: '#1D4ED8',
    order: 12,
  },
  other_mixed: {
    key: 'other_mixed',
    label: '혼합 / 기타 · 미지정',
    shortLabel: '기타·미지정',
    swatchCss: 'conic-gradient(from 45deg, #CBD5E1, #E2E8F0, #94A3B8, #CBD5E1)',
    borderCss: '#94A3B8',
    order: 99,
  },
}

export interface ExtractedMaterialColorPair {
  materialGroup: MaterialGroupKey
  colorGroup: ColorGroupKey
  rawMaterialTag: string
  rawColorTag: string
  partLabel: string | null
  subPlasticTag: string | null
}

export interface MaterialTreeCertItem {
  cert: QuarantineCertificationView
  manufacturer: QuarantineManufacturerView | null
  rawMaterialTags: string[]
  rawColorTags: string[]
  partLabels: string[]
  subPlasticTags: string[]
  isValid: boolean
}

export interface MaterialTreeSkuItem {
  mapping: QuarantineSkuMappingView
  manufacturer: QuarantineManufacturerView | null
  matchedPartCertifications: QuarantinePartCertification[]
  rawMaterialTags: string[]
  rawColorTags: string[]
  partLabels: string[]
  subPlasticTags: string[]
  hasValidCert: boolean
  needsCertCheck: boolean
}

export interface MaterialColorBucket {
  colorGroup: ColorGroupKey
  label: string
  shortLabel: string
  swatchCss: string
  borderCss: string
  certifications: MaterialTreeCertItem[]
  validCertCount: number
  randomExtendedCertCount: number
  skus: MaterialTreeSkuItem[]
  uniqueSkuCount: number
  validSkuCount: number
  attentionSkuCount: number
  photoNoteSkuCount: number
  rawColorTags: string[]
  subPlasticTags: string[]
}

export interface MaterialGroupNode {
  materialGroup: MaterialGroupKey
  label: string
  shortLabel: string
  description: string
  colors: MaterialColorBucket[]
  colorCount: number
  totalCertCount: number
  validCertCount: number
  randomExtendedCertCount: number
  totalSkuRowsCount: number
  uniqueSkuCount: number
  validSkuCount: number
  attentionSkuCount: number
  photoNoteSkuCount: number
  rawMaterialTags: string[]
  subPlasticTags: string[]
}

export interface QuarantineMaterialTreeStats {
  materialGroupCount: number
  materialColorPairCount: number
  totalCertifications: number
  classifiedCertifications: number
  unclassifiedCertifications: number
  randomExtendedCertifications: number
  totalSkuRows: number
  uniqueSkuCount: number
  foodQuarantineUniqueSkuCount: number
  classifiedFoodSkuCount: number
  unclassifiedFoodSkuCount: number
  specialPhotoNoteRowCount: number
}

export interface QuarantineMaterialTree {
  groups: MaterialGroupNode[]
  stats: QuarantineMaterialTreeStats
}

interface MaterialHit {
  group: MaterialGroupKey
  rawTag: string
  subPlasticTag: string | null
  index: number
}

interface ColorHit {
  group: ColorGroupKey
  rawTag: string
  index: number
}

const RECEIPT_NO_RE = /\b20\d{10}\b/g

function pushUnique(target: string[], value: string | null | undefined) {
  const clean = value?.trim()
  if (clean && !target.includes(clean)) {
    target.push(clean)
  }
}

function isNoiseColorText(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return true
  // Filter non-color remarks accidentally typed into colors column (e.g. '가열x 차객x 납미함유다')
  if (/가열\s*x|납미함유|차객|전자레인지|식기세척기/i.test(trimmed)) return true
  return false
}

export function extractPartLabel(text: string): string | null {
  const labels: string[] = []
  if (/뚜껑\s*패킹|패킹|실링/i.test(text)) pushUnique(labels, '패킹')
  if (/뚜껑|덮개|캡|리드/i.test(text)) pushUnique(labels, '뚜껑/덮개')
  if (/본체|본품|몸체/i.test(text)) pushUnique(labels, '본체')
  if (/컵\s*내부|내부/i.test(text)) pushUnique(labels, '내부')
  if (/스푼|숟가락/i.test(text)) pushUnique(labels, '스푼')
  if (/마그넷\s*바|마그네틱\s*바/i.test(text)) pushUnique(labels, '마그넷 바')
  if (/앞면/i.test(text)) pushUnique(labels, '앞면')
  if (/뒷면/i.test(text)) pushUnique(labels, '뒷면')
  if (/손잡이|핸들/i.test(text)) pushUnique(labels, '손잡이')
  return labels.length > 0 ? labels.join('·') : null
}

function findMaterialHits(text: string): MaterialHit[] {
  const hits: MaterialHit[] = []
  const patterns: Array<{
    re: RegExp
    group: MaterialGroupKey
    rawTag: (match: string) => string
    subPlasticTag?: string
  }> = [
    // Stainless / Metal
    {
      re: /SUS\s*316|SUS\s*304|스테인리스제|스테인레스제|스테인리스|스테인레스|스텐|STAINLESS(?:\s+STEEL)?|알루미늄|철제|금속제/gi,
      group: 'stainless_metal',
      rawTag: (m) => {
        if (/316/i.test(m)) return 'SUS316'
        if (/304/i.test(m)) return 'SUS304'
        if (/금속제/i.test(m)) return '금속제'
        if (/알루미늄/i.test(m)) return '알루미늄'
        if (/철제/i.test(m)) return '철제'
        return '스테인리스제'
      },
    },
    // Glass
    {
      re: /내열강화유리제|내열유리제|내열유리|열탕용\s*유리|가열조리용\s*유리제?|착색유리제|무착색\s*유리제?|유리제|유리|GLASS/gi,
      group: 'glass',
      rawTag: (m) => {
        if (/내열강화/i.test(m)) return '내열강화유리제'
        if (/내열/i.test(m)) return '내열유리제'
        if (/착색/i.test(m) && !/무착색/i.test(m)) return '착색유리제'
        if (/무착색/i.test(m)) return '무착색유리제'
        if (/가열조리용/i.test(m)) return '가열조리용 유리제'
        return '유리제'
      },
    },
    // Ceramic
    {
      re: /도자기제|도자기재|도자기|세라믹제|세라믹|자기제|CERAMICS?/gi,
      group: 'ceramic',
      rawTag: (m) => (/세라믹/i.test(m) ? '세라믹제' : '도자기제'),
    },
    // Silicone / Rubber (MFDS classifies silicone kitchenware as 고무제)
    {
      re: /실리콘고무제|실리콘|SILICONE?|고무제|TPR|RUBBER/gi,
      group: 'silicone_rubber',
      rawTag: (m) => {
        if (/TPR/i.test(m)) return 'TPR(열가소성고무)'
        if (/실리콘|SILICON/i.test(m)) return '실리콘고무제'
        return '고무제'
      },
    },
    // PP (Polypropylene) — dedicated 1st-level group
    {
      re: /폴리프로필렌|(?<![A-Za-z])PP(?![A-Za-z])/gi,
      group: 'pp',
      rawTag: (m) => (/폴리프로필렌/.test(m) ? '폴리프로필렌(PP)' : 'PP'),
    },
    // Other Plastics (PS, PLA, AS, PC, PE, ABS, PET, PCT/Tritan, Acrylic, Nylon)
    {
      re: /폴리락타이드|(?<![A-Za-z])PLA(?![A-Za-z])/gi,
      group: 'other_plastic',
      rawTag: () => 'PLA(폴리락타이드)',
      subPlasticTag: 'PLA',
    },
    {
      re: /폴리스티렌|(?<![A-Za-z])PS(?![A-Za-z])/gi,
      group: 'other_plastic',
      rawTag: () => 'PS(폴리스티렌)',
      subPlasticTag: 'PS',
    },
    {
      re: /아크릴로니트릴스티렌|(?<![A-Za-z])AS(?![A-Za-z])(?=\s*투명|\s*정밀|\s*$|\s*[,/·(])/gi,
      group: 'other_plastic',
      rawTag: () => 'AS(아크릴로니트릴스티렌)',
      subPlasticTag: 'AS',
    },
    {
      re: /폴리\s*카보네이트|(?<![A-Za-z])PC(?![A-Za-z])/gi,
      group: 'other_plastic',
      rawTag: () => 'PC(폴리카보네이트)',
      subPlasticTag: 'PC',
    },
    {
      re: /폴리에틸렌|(?<![A-Za-z])(?:HDPE|LDPE|PE)(?![A-Za-z])/gi,
      group: 'other_plastic',
      rawTag: () => 'PE(폴리에틸렌)',
      subPlasticTag: 'PE',
    },
    {
      re: /(?<![A-Za-z])ABS(?![A-Za-z])/gi,
      group: 'other_plastic',
      rawTag: () => 'ABS',
      subPlasticTag: 'ABS',
    },
    {
      re: /트라이탄|(?<![A-Za-z])(?:PCT|PETG?)(?![A-Za-z])/gi,
      group: 'other_plastic',
      rawTag: (m) => (/트라이탄|PCT/i.test(m) ? 'PCT/트라이탄' : 'PET'),
      subPlasticTag: 'PCT/PET',
    },
    {
      re: /아크릴(?!로니트릴)|나일론|NYLON|합성수지제/gi,
      group: 'other_plastic',
      rawTag: (m) => (/나일론|NYLON/i.test(m) ? '나일론' : /아크릴/.test(m) ? '아크릴' : '합성수지제'),
      subPlasticTag: '기타합성수지',
    },
    // Wood / Bamboo / Natural
    {
      re: /호두나무|너도밤나무|대나무|나무제|원목|목재펄프|목재|우드|천연수세미|수세미|사이잘삼|식물성|CORK|BAMBOO|WOOD/gi,
      group: 'wood_natural',
      rawTag: (m) => {
        if (/호두나무/.test(m)) return '호두나무'
        if (/너도밤나무/.test(m)) return '너도밤나무'
        if (/대나무|BAMBOO/i.test(m)) return '대나무'
        if (/수세미/.test(m)) return '천연수세미'
        if (/사이잘삼/.test(m)) return '사이잘삼'
        if (/CORK/i.test(m)) return '코르크(나무제)'
        if (/우드|원목|WOOD/i.test(m)) return '목재(우드)'
        return '나무제'
      },
    },
  ]

  for (const pat of patterns) {
    pat.re.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = pat.re.exec(text)) !== null) {
      hits.push({
        group: pat.group,
        rawTag: pat.rawTag(match[0]),
        subPlasticTag: pat.subPlasticTag ?? null,
        index: match.index,
      })
    }
  }

  // Fallback for English 'PLASTIC' when no specific plastic token was found
  if (hits.length === 0 && /\bPLASTIC\b/i.test(text)) {
    const idx = text.search(/\bPLASTIC\b/i)
    hits.push({
      group: 'other_plastic',
      rawTag: '합성수지제(PLASTIC)',
      subPlasticTag: '기타합성수지',
      index: idx >= 0 ? idx : 0,
    })
  }

  return hits.sort((a, b) => a.index - b.index)
}

function findColorHits(text: string): ColorHit[] {
  if (!text.trim() || isNoiseColorText(text)) return []
  const hits: ColorHit[] = []

  // Ordered priority patterns: compound tinted/patterned tokens FIRST so they aren't split wrongly
  const consumedRanges: Array<[number, number]> = []
  const isConsumed = (start: number, end: number) =>
    consumedRanges.some(([s, e]) => start < e && end > s)

  const orderedPatterns: Array<{
    re: RegExp
    group: ColorGroupKey
    rawTag: (match: string) => string
  }> = [
    // Compound white-base with black pattern (e.g. 흰색바탕+검은그림) -> primary white
    {
      re: /흰색\s*바탕\s*\+?\s*검은\s*그림/gi,
      group: 'white',
      rawTag: () => '흰색바탕+검은그림',
    },
    // Compound beige/cream-base with brown lettering or speckles
    {
      re: /베이지색?\s*\+\s*갈색\s*글씨/gi,
      group: 'beige_cream',
      rawTag: () => '베이지+갈색글씨',
    },
    {
      re: /베이지\s*\+\s*점박이/gi,
      group: 'beige_cream',
      rawTag: () => '베이지+점박이',
    },
    {
      re: /연한\s*회색\s*\+\s*검은\s*점박이/gi,
      group: 'gray',
      rawTag: () => '연한회색+검은점박이',
    },
    // Compound tinted-transparent (must precede generic '투명' and generic '검정/분홍/녹색/퍼플')
    {
      re: /투명\s*검정색?|투명\s*블랙/gi,
      group: 'black',
      rawTag: () => '투명 검정색',
    },
    {
      re: /투명\s*분홍색?|투명\s*핑크/gi,
      group: 'pink_red',
      rawTag: () => '투명분홍색',
    },
    {
      re: /녹색\s*투명|투명\s*녹색/gi,
      group: 'green_mint',
      rawTag: () => '녹색투명',
    },
    {
      re: /투명\s*\+\s*퍼플|투명\s*퍼플/gi,
      group: 'purple',
      rawTag: () => '투명+퍼플',
    },
    // Translucent milky white (distinct from opaque white!)
    {
      re: /반투명\s*흰색|반투명\s*화이트|투명\s*흰색/gi,
      group: 'translucent',
      rawTag: () => '반투명 흰색',
    },
    // Standalone translucent / clear / uncolored
    {
      re: /반투명|무착색|클리어|투명|CLEAR/gi,
      group: 'translucent',
      rawTag: (m) => (/무착색/.test(m) ? '무착색(투명)' : /반투명/.test(m) ? '반투명' : '투명'),
    },
    // White
    {
      re: /흰색|화이트|백색|WHITE/gi,
      group: 'white',
      rawTag: (m) => (/화이트|WHITE/i.test(m) ? '화이트' : '흰색'),
    },
    // Black (must precede '은색' so '검은색' never matches '은색')
    {
      re: /검정색|검은색|검정|검은|블랙|흑색|BLACK/gi,
      group: 'black',
      rawTag: (m) => (/블랙|BLACK/i.test(m) ? '블랙' : '검정색'),
    },
    // Silver / unpainted metal
    {
      re: /실버|(?<![검푸붉노하])은색|무도장|SILVER/gi,
      group: 'silver_metal',
      rawTag: (m) => (/무도장/.test(m) ? '무도장' : '실버'),
    },
    // Gray (specific shades first)
    {
      re: /진회색|연회색|연한\s*회색|다크\s*그레이|라이트\s*그레이|차콜|그레이|회색|GREY|GRAY/gi,
      group: 'gray',
      rawTag: (m) => {
        if (/진회색|다크/.test(m)) return '진회색'
        if (/연회색|연한|라이트/.test(m)) return '연회색'
        if (/차콜/.test(m)) return '차콜'
        return '회색'
      },
    },
    // Purple / Lavender
    {
      re: /연보라색|연보라|보라색|보라|라벤더|퍼플|PURPLE|VIOLET/gi,
      group: 'purple',
      rawTag: (m) => (/연보라/.test(m) ? '연보라' : /퍼플|PURPLE/i.test(m) ? '퍼플' : '보라색'),
    },
    // Beige / Ivory / Cream / Butter
    {
      re: /쿠키앤크림|크림색|크림|아이보리|베이지색|베이지|버터|내추럴|IVORY|BEIGE|CREAM|BUTTER/gi,
      group: 'beige_cream',
      rawTag: (m) => {
        if (/쿠키앤크림/.test(m)) return '쿠키앤크림'
        if (/아이보리|IVORY/i.test(m)) return '아이보리'
        if (/크림|CREAM/i.test(m)) return '크림'
        if (/버터|BUTTER/i.test(m)) return '버터'
        if (/내추럴/.test(m)) return '내추럴'
        return '베이지'
      },
    },
    // Brown / Wood
    {
      re: /브라운|갈색|월넛|다크우드|우드|BROWN|WALNUT/gi,
      group: 'brown_wood',
      rawTag: (m) => (/월넛|WALNUT/i.test(m) ? '월넛' : /갈색/.test(m) ? '갈색' : '브라운'),
    },
    // Yellow / Orange / Gold
    {
      re: /연노란색|연노랑|노란색|노랑|옐로우|오렌지|골드림|골드|황색|YELLOW|ORANGE|GOLD/gi,
      group: 'yellow_orange',
      rawTag: (m) => {
        if (/연노란|연노랑/.test(m)) return '연노란색'
        if (/오렌지|ORANGE/i.test(m)) return '오렌지'
        if (/골드|GOLD/i.test(m)) return '골드'
        return '노란색'
      },
    },
    // Green / Mint
    {
      re: /연두색|연두|녹색|초록색|초록|민트|카키|올리브|그린|GREEN|MINT/gi,
      group: 'green_mint',
      rawTag: (m) => {
        if (/연두/.test(m)) return '연두색'
        if (/민트|MINT/i.test(m)) return '민트'
        if (/녹색/.test(m)) return '녹색'
        return '그린'
      },
    },
    // Pink / Red
    {
      re: /분홍색|분홍|핑크|빨간색|빨강|레드|와인|버건디|코랄|로즈|PINK|RED/gi,
      group: 'pink_red',
      rawTag: (m) => (/분홍|핑크|PINK/i.test(m) ? '핑크' : '레드'),
    },
    // Blue / Navy
    {
      re: /파란색|파랑|네이비|하늘색|스카이|블루|청색|BLUE|NAVY/gi,
      group: 'blue_navy',
      rawTag: (m) => (/네이비|NAVY/i.test(m) ? '네이비' : '파란색'),
    },
  ]

  for (const pat of orderedPatterns) {
    pat.re.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = pat.re.exec(text)) !== null) {
      const start = match.index
      const end = start + match[0].length
      if (isConsumed(start, end)) continue
      consumedRanges.push([start, end])
      hits.push({
        group: pat.group,
        rawTag: pat.rawTag(match[0]),
        index: start,
      })
    }
  }

  return hits.sort((a, b) => a.index - b.index)
}

function defaultColorForMaterial(
  materialGroup: MaterialGroupKey,
  rawMaterialTag: string,
): { colorGroup: ColorGroupKey; rawColorTag: string } {
  if (materialGroup === 'stainless_metal') {
    return { colorGroup: 'silver_metal', rawColorTag: '무도장·실버' }
  }
  if (materialGroup === 'wood_natural') {
    return { colorGroup: 'brown_wood', rawColorTag: '천연목색' }
  }
  if (materialGroup === 'glass' && !/(?<!무)착색/.test(rawMaterialTag)) {
    return { colorGroup: 'translucent', rawColorTag: '무착색·투명' }
  }
  return { colorGroup: 'other_mixed', rawColorTag: '색상 미지정' }
}

function pruneRedundantOtherMixed(pairs: ExtractedMaterialColorPair[]): ExtractedMaterialColorPair[] {
  const hasSpecificColorByMat = new Set<MaterialGroupKey>()
  for (const p of pairs) {
    if (p.colorGroup !== 'other_mixed') {
      hasSpecificColorByMat.add(p.materialGroup)
    }
  }
  return pairs.filter((p) => p.colorGroup !== 'other_mixed' || !hasSpecificColorByMat.has(p.materialGroup))
}

/**
 * Splits a multi-part material/color description into clauses and extracts clean
 * (materialGroup, colorGroup) pairs while preserving original tags and part labels.
 */
export function extractPairsFromClauseText(rawText: string): ExtractedMaterialColorPair[] {
  if (!rawText || !rawText.trim()) return []

  // Normalize delimiters while keeping compound tokens like '흰색바탕+검은그림' intact
  const cleaned = rawText
    .replace(/실적\s*(?:접수|승인)?\s*번호\s*:?/g, ' | ')
    .replace(/최초\s*정밀\s*재질\s*:?/g, ' | ')
    .replace(/부위별\s*재질/g, ' | ')
    .replace(/정밀\s*검역\s*필요\s*재질/g, ' | ')
    .replace(/[-•]\.\s*/g, ' | ')
    .replace(/(?:^|\s)[1-9]\.\s*/g, ' | ')
    .replace(/[·\n;]/g, ' | ')
    .replace(/\b20\d{10}\b/g, ' | ')
    .replace(/\s{2,}/g, ' | ')

  // Further split on comma or slash ONLY when both sides carry material/color cues
  const rawClauses = cleaned
    .split('|')
    .flatMap((seg) => {
      const trimmed = seg.trim()
      if (!trimmed) return []
      // Keep "크림, 베이지 PLA" together if left side has only color and right side has material
      const commaParts = trimmed.split(/[,/]/).map((s) => s.trim()).filter(Boolean)
      if (commaParts.length <= 1) return [trimmed]
      const merged: string[] = []
      for (const part of commaParts) {
        const partMats = findMaterialHits(part)
        const partCols = findColorHits(part)
        if (merged.length > 0) {
          const prev = merged[merged.length - 1]
          const prevMats = findMaterialHits(prev)
          const prevCols = findColorHits(prev)
          // Merge "크림" + "베이지 PLA" -> keep both colors attached to PLA
          if (prevMats.length === 0 && prevCols.length > 0 && partMats.length > 0) {
            merged[merged.length - 1] = `${prev}, ${part}`
            continue
          }
          // Merge "도자기제" + "연한회색+검은점박이"
          if (prevMats.length > 0 && prevCols.length === 0 && partMats.length === 0 && partCols.length > 0) {
            merged[merged.length - 1] = `${prev} ${part}`
            continue
          }
          // Merge "반투명 PP" + "흰색" -> wait, in "반투명 PP/흰색" it means 반투명 PP & 흰색 PP
          if (prevMats.length > 0 && partMats.length === 0 && partCols.length > 0) {
            // Inherit previous material for this color clause!
            merged.push(`${part} ${prevMats[0].rawTag}`)
            continue
          }
        }
        merged.push(part)
      }
      return merged
    })
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '*' && s !== '*.' && s !== ',')

  const pairs: ExtractedMaterialColorPair[] = []
  const seen = new Set<string>()

  const addPair = (pair: ExtractedMaterialColorPair) => {
    const key = `${pair.materialGroup}::${pair.colorGroup}::${pair.subPlasticTag ?? ''}`
    if (!seen.has(key)) {
      seen.add(key)
      pairs.push(pair)
    }
  }

  for (const clause of rawClauses) {
    const mats = findMaterialHits(clause)
    const cols = findColorHits(clause)
    const partLabel = extractPartLabel(clause)

    if (mats.length === 0) continue

    if (mats.length === 1) {
      const m = mats[0]
      if (cols.length === 0) {
        const def = defaultColorForMaterial(m.group, m.rawTag)
        addPair({
          materialGroup: m.group,
          colorGroup: def.colorGroup,
          rawMaterialTag: m.rawTag,
          rawColorTag: def.rawColorTag,
          partLabel,
          subPlasticTag: m.subPlasticTag,
        })
      } else {
        for (const c of cols) {
          addPair({
            materialGroup: m.group,
            colorGroup: c.group,
            rawMaterialTag: m.rawTag,
            rawColorTag: c.rawTag,
            partLabel,
            subPlasticTag: m.subPlasticTag,
          })
        }
      }
    } else {
      // Multiple materials in one clause: bind each color to its nearest material token
      const matToCols = new Map<number, ColorHit[]>()
      for (const c of cols) {
        let bestIdx = 0
        let bestDist = Infinity
        mats.forEach((m, idx) => {
          const dist = Math.abs(m.index - c.index)
          if (dist < bestDist) {
            bestDist = dist
            bestIdx = idx
          }
        })
        const list = matToCols.get(bestIdx) ?? []
        list.push(c)
        matToCols.set(bestIdx, list)
      }

      mats.forEach((m, idx) => {
        const boundCols = matToCols.get(idx) ?? []
        if (boundCols.length === 0) {
          const def = defaultColorForMaterial(m.group, m.rawTag)
          addPair({
            materialGroup: m.group,
            colorGroup: def.colorGroup,
            rawMaterialTag: m.rawTag,
            rawColorTag: def.rawColorTag,
            partLabel,
            subPlasticTag: m.subPlasticTag,
          })
        } else {
          for (const c of boundCols) {
            addPair({
              materialGroup: m.group,
              colorGroup: c.group,
              rawMaterialTag: m.rawTag,
              rawColorTag: c.rawTag,
              partLabel,
              subPlasticTag: m.subPlasticTag,
            })
          }
        }
      })
    }
  }

  return pruneRedundantOtherMixed(pairs)
}

function extractCertNotesPrimaryText(cert: QuarantineCertificationView): string {
  const notes = cert.notes?.trim()
  if (!notes) return ''

  // If '*부위별 재질' block exists, extract from that marker onward (it enumerates every part & color cleanly)
  const partSectionIdx = notes.indexOf('부위별 재질')
  if (partSectionIdx >= 0) {
    const partBlock = notes.slice(partSectionIdx)
    if (extractPairsFromClauseText(partBlock).length > 0) {
      return partBlock
    }
  }

  // Split by newlines or sentence-ending periods (NOT double-spaces so '*부위별 재질  뚜껑 - ...' stays intact)
  const segments = notes
    .split(/(?:\n|\.\s+)/)
    .map((s) => s.trim())
    .filter(Boolean)

  // If the notes explicitly mention newly requested items ("검역신청", "정밀", "재정밀"),
  // prefer those lines over lines that only list OTHER receipt numbers as prior references.
  const explicitRequestLines = segments.filter((seg) => {
    const hasAction = /검역\s*신청|정밀\s*검역|정밀\s*신고|재정밀|부위별\s*재질|최초\s*검역|최초\s*정밀/.test(seg)
    if (!hasAction) return false
    const rcMatches: string[] = Array.from(seg.match(RECEIPT_NO_RE) ?? [])
    const onlyOtherRef = rcMatches.length > 0 && !rcMatches.includes(cert.receiptNo) && !/신규|재정밀|검역신청|정밀검역/.test(seg)
    return !onlyOtherRef
  })

  if (explicitRequestLines.length > 0) {
    const pairsFromRequest = extractPairsFromClauseText(explicitRequestLines.join(' | '))
    if (pairsFromRequest.length > 0) {
      return explicitRequestLines.join(' | ')
    }
  }

  return notes
}

export function extractPairsFromCertification(
  cert: QuarantineCertificationView,
  certByReceipt: Map<string, QuarantineCertificationView>,
  visited: Set<string> = new Set(),
): ExtractedMaterialColorPair[] {
  if (visited.has(cert.receiptNo)) return []
  visited.add(cert.receiptNo)

  const matColorGroup = cert.materialColorGroup?.trim() ?? ''

  // 1) Primary source: materialColorGroup
  let pairs = extractPairsFromClauseText(matColorGroup)

  // If materialColorGroup has color-only (e.g. '흰색바탕+검은그림') and notes/productName supply material (e.g. 도자기제)
  if (pairs.length === 0 && matColorGroup) {
    const colOnly = findColorHits(matColorGroup)
    if (colOnly.length > 0) {
      const noteText = extractCertNotesPrimaryText(cert)
      const fallbackMatHits = findMaterialHits(`${noteText} ${cert.productNameKo ?? ''} ${cert.productNameEn ?? ''}`)
      if (fallbackMatHits.length > 0) {
        const m = fallbackMatHits[0]
        const partLabel = extractPartLabel(matColorGroup)
        pairs = colOnly.map((c) => ({
          materialGroup: m.group,
          colorGroup: c.group,
          rawMaterialTag: m.rawTag,
          rawColorTag: c.rawTag,
          partLabel,
          subPlasticTag: m.subPlasticTag,
        }))
      }
    }
  }

  // 2) Secondary source: cert.notes (critical for rows where materialColorGroup is '뚜껑', '*.', '100kg', receipt refs, etc.)
  if (pairs.length === 0 && cert.notes) {
    const notesText = extractCertNotesPrimaryText(cert)
    pairs = extractPairsFromClauseText(notesText)
  }

  // 3) Tertiary source: 1-hop cross-referenced receipt numbers in materialColorGroup or notes
  if (pairs.length === 0) {
    const refText = `${matColorGroup} ${cert.notes ?? ''}`
    const refMatches = refText.match(RECEIPT_NO_RE) ?? []
    for (const refRc of refMatches) {
      if (refRc === cert.receiptNo) continue
      const targetCert = certByReceipt.get(refRc)
      if (!targetCert) continue
      const refPairs = extractPairsFromCertification(targetCert, certByReceipt, new Set(visited))
      if (refPairs.length > 0 && refPairs.some((p) => p.materialGroup !== 'non_food_other')) {
        pairs = refPairs
        break
      }
    }
  }

  // 4) Fallback: productNameKo / productNameEn (e.g. 'STAINLESS STEEL KITCHENWARE', 'GLASS CONTAINER', 'TUMBLER (BUTTER)')
  if (pairs.length === 0) {
    const nameText = `${cert.productNameKo ?? ''} ${cert.productNameEn ?? ''}`
    pairs = extractPairsFromClauseText(nameText)
  }

  // 5) Last resort: if still empty, check manufacturer category or mark non_food_other
  if (pairs.length === 0) {
    pairs = [
      {
        materialGroup: 'non_food_other',
        colorGroup: 'other_mixed',
        rawMaterialTag: matColorGroup || cert.productNameEn || '미분류',
        rawColorTag: '색상 미지정',
        partLabel: null,
        subPlasticTag: null,
      },
    ]
  } else {
    // Enrich color if cert had only generic default 'other_mixed' but productNameEn has a color cue (e.g. 'TUMBLER (BUTTER)')
    const nameCols = findColorHits(`${cert.productNameKo ?? ''} ${cert.productNameEn ?? ''}`)
    if (nameCols.length > 0) {
      pairs = pairs.map((p) =>
        p.colorGroup === 'other_mixed'
          ? { ...p, colorGroup: nameCols[0].group, rawColorTag: nameCols[0].rawTag }
          : p,
      )
    }
  }

  // Deduplicate by (materialGroup, colorGroup)
  const deduped: ExtractedMaterialColorPair[] = []
  const seen = new Set<string>()
  for (const p of pairs) {
    const key = `${p.materialGroup}::${p.colorGroup}`
    if (!seen.has(key)) {
      seen.add(key)
      deduped.push(p)
    }
  }
  return pruneRedundantOtherMixed(deduped)
}

interface SkuPlacement {
  materialGroup: MaterialGroupKey
  colorGroup: ColorGroupKey
  rawMaterialTag: string
  rawColorTag: string
  partLabel: string | null
  subPlasticTag: string | null
  matchedPartCertifications: QuarantinePartCertification[]
}

function isPartCertValid(part: QuarantinePartCertification): boolean {
  return part.status !== '만료' && part.status !== '확인필요'
}

export function extractPlacementsFromSku(
  mapping: QuarantineSkuMappingView,
  certPairsByReceipt: Map<string, ExtractedMaterialColorPair[]>,
): SkuPlacement[] {
  // 1) KC / Non-food items stay cleanly separated in non_food_other
  if (mapping.quarantineType === 'KC인증/안전확인') {
    const optCols = findColorHits(`${mapping.colors ?? ''} ${mapping.optionSpec ?? ''}`)
    const col = optCols[0] ?? { group: 'other_mixed' as ColorGroupKey, rawTag: '색상 미지정' }
    return [
      {
        materialGroup: 'non_food_other',
        colorGroup: col.group,
        rawMaterialTag: mapping.materials?.trim() ? `KC · ${mapping.materials.trim()}` : 'KC인증/안전확인',
        rawColorTag: col.rawTag,
        partLabel: null,
        subPlasticTag: null,
        matchedPartCertifications: mapping.partCertifications,
      },
    ]
  }

  // 2) Plant quarantine items (wood, loofah, sisal) -> wood_natural
  if (mapping.quarantineType === '식물검역') {
    const matHits = findMaterialHits(`${mapping.materials ?? ''} ${mapping.productName}`)
    const rawMat = matHits[0]?.rawTag ?? (mapping.materials?.trim() || '식물성·천연소재')
    const colHits = findColorHits(`${mapping.colors ?? ''} ${mapping.optionSpec ?? ''}`)
    const col = colHits[0] ?? { group: 'brown_wood' as ColorGroupKey, rawTag: '천연목색' }
    return [
      {
        materialGroup: 'wood_natural',
        colorGroup: col.group,
        rawMaterialTag: `${rawMat} (식물검역)`,
        rawColorTag: col.rawTag,
        partLabel: null,
        subPlasticTag: null,
        matchedPartCertifications: mapping.partCertifications,
      },
    ]
  }

  // 3) Food quarantine (기구·용기)
  const rawMatStr = mapping.materials?.trim() ?? ''
  const rawColStr = mapping.colors?.trim() ?? ''
  const explicitMatHits = findMaterialHits(rawMatStr)
  const embeddedMatCols = findColorHits(rawMatStr)
  const explicitCols = findColorHits(rawColStr)
  const explicitPartLabel = extractPartLabel(rawMatStr)

  // Collect all parsed pairs from this SKU's partCertifications (plus cert-level parsed pairs)
  const partEntries: Array<{
    part: QuarantinePartCertification
    pairs: ExtractedMaterialColorPair[]
  }> = mapping.partCertifications.map((part) => {
    const fromCert = certPairsByReceipt.get(part.receiptNo) ?? []
    const fromPartText = extractPairsFromClauseText(part.materialColor)
    // Prefer cert-level parsed pairs (which already include notes/cross-refs), merged with part-level text
    const merged: ExtractedMaterialColorPair[] = []
    const seen = new Set<string>()
    for (const p of [...fromPartText, ...fromCert]) {
      const k = `${p.materialGroup}::${p.colorGroup}`
      if (!seen.has(k)) {
        seen.add(k)
        merged.push(p)
      }
    }
    return { part, pairs: merged }
  })

  const placements: SkuPlacement[] = []
  const seenPlacement = new Set<string>()

  const pushPlacement = (p: SkuPlacement) => {
    const key = `${p.materialGroup}::${p.colorGroup}`
    if (!seenPlacement.has(key)) {
      seenPlacement.add(key)
      placements.push(p)
    }
  }

  // Case A: Explicit materials listed on this SKU row (most rows: 1 material per row, or composite like '스테인리스,pp,고무제')
  if (explicitMatHits.length > 0) {
    // Deduplicate explicit material hits by (group, subPlasticTag)
    const uniqueMats: MaterialHit[] = []
    const seenMat = new Set<string>()
    for (const m of explicitMatHits) {
      const k = `${m.group}::${m.subPlasticTag ?? ''}`
      if (!seenMat.has(k)) {
        seenMat.add(k)
        uniqueMats.push(m)
      }
    }

    const rowColors = explicitCols.length > 0 ? explicitCols : embeddedMatCols

    for (const mat of uniqueMats) {
      // Find partCertifications relevant to this materialGroup
      const matchingParts = partEntries.filter((entry) =>
        entry.pairs.some((p) => p.materialGroup === mat.group),
      )

      if (rowColors.length > 0) {
        // Use explicit row color(s) — prevents cross-leaking unrelated colors from multi-color certs like 202200067353
        for (const col of rowColors) {
          const exactParts = matchingParts
            .filter((e) => e.pairs.some((p) => p.materialGroup === mat.group && p.colorGroup === col.group))
            .map((e) => e.part)
          const sameMatParts = matchingParts.map((e) => e.part)
          const matched = exactParts.length > 0 ? exactParts : sameMatParts
          const partLabel =
            explicitPartLabel
            ?? matchingParts
              .flatMap((e) => e.pairs)
              .find((p) => p.materialGroup === mat.group && p.partLabel)?.partLabel
            ?? null

          pushPlacement({
            materialGroup: mat.group,
            colorGroup: col.group,
            rawMaterialTag: mat.rawTag,
            rawColorTag: col.rawTag,
            partLabel,
            subPlasticTag: mat.subPlasticTag,
            matchedPartCertifications: matched,
          })
        }
      } else {
        // No explicit color on row -> infer from matching partCertifications for THIS materialGroup first!
        const certPairsForMat = matchingParts.flatMap((e) =>
          e.pairs
            .filter((p) => p.materialGroup === mat.group)
            .map((p) => ({ pair: p, part: e.part })),
        )

        // Check if optionSpec / productName specifies an explicit color (e.g. '화이트(소)', '브라운', '퍼플', 'M_스톤 그레이')
        const optionCols = findColorHits(`${mapping.optionSpec ?? ''} ${mapping.productName}`)

        // Filter out placeholder 'other_mixed' cert pairs when specific colors or optionSpec colors exist
        const specificCertPairsForMat = certPairsForMat.filter((x) => x.pair.colorGroup !== 'other_mixed')
        const effectiveCertPairs =
          specificCertPairsForMat.length > 0
            ? specificCertPairsForMat
            : optionCols.length > 0
              ? []
              : certPairsForMat

        if (effectiveCertPairs.length > 0) {
          // If optionSpec narrows a multi-color cert (e.g. 202200067353 has white/gray/translucent, optionSpec is '화이트(소)'), narrow to option color!
          const distinctCertColors = [...new Set(effectiveCertPairs.map((x) => x.pair.colorGroup))]
          if (distinctCertColors.length > 1 && optionCols.length > 0) {
            const optionColorSet = new Set(optionCols.map((c) => c.group))
            const narrowed = effectiveCertPairs.filter((x) => optionColorSet.has(x.pair.colorGroup))
            if (narrowed.length > 0) {
              const byColor = new Map<ColorGroupKey, typeof narrowed>()
              for (const item of narrowed) {
                const list = byColor.get(item.pair.colorGroup) ?? []
                list.push(item)
                byColor.set(item.pair.colorGroup, list)
              }
              for (const [cg, items] of byColor.entries()) {
                pushPlacement({
                  materialGroup: mat.group,
                  colorGroup: cg,
                  rawMaterialTag: mat.rawTag,
                  rawColorTag: items[0].pair.rawColorTag,
                  partLabel: explicitPartLabel ?? items.find((i) => i.pair.partLabel)?.pair.partLabel ?? null,
                  subPlasticTag: mat.subPlasticTag ?? items[0].pair.subPlasticTag,
                  matchedPartCertifications: [...new Set(items.map((i) => i.part))],
                })
              }
              continue
            }
          }

          // Otherwise group effectiveCertPairs by colorGroup
          const byColor = new Map<ColorGroupKey, typeof effectiveCertPairs>()
          for (const item of effectiveCertPairs) {
            const list = byColor.get(item.pair.colorGroup) ?? []
            list.push(item)
            byColor.set(item.pair.colorGroup, list)
          }
          // Avoid blowing up a single uncolored PP row into 3 colors solely because of 202200067353
          const isBroadPpCertOnly =
            mat.group === 'pp'
            && byColor.size >= 3
            && matchingParts.every((e) => e.part.receiptNo === '202200067353')
          if (isBroadPpCertOnly) {
            pushPlacement({
              materialGroup: 'pp',
              colorGroup: 'white',
              rawMaterialTag: mat.rawTag,
              rawColorTag: '흰색·반투명·회색 PP',
              partLabel: explicitPartLabel ?? null,
              subPlasticTag: null,
              matchedPartCertifications: matchingParts.map((e) => e.part),
            })
          } else {
            for (const [cg, items] of byColor.entries()) {
              pushPlacement({
                materialGroup: mat.group,
                colorGroup: cg,
                rawMaterialTag: mat.rawTag,
                rawColorTag: items[0].pair.rawColorTag,
                partLabel: explicitPartLabel ?? items.find((i) => i.pair.partLabel)?.pair.partLabel ?? null,
                subPlasticTag: mat.subPlasticTag ?? items[0].pair.subPlasticTag,
                matchedPartCertifications: [...new Set(items.map((i) => i.part))],
              })
            }
          }
        } else if (optionCols.length > 0) {
          for (const col of optionCols) {
            pushPlacement({
              materialGroup: mat.group,
              colorGroup: col.group,
              rawMaterialTag: mat.rawTag,
              rawColorTag: col.rawTag,
              partLabel: explicitPartLabel,
              subPlasticTag: mat.subPlasticTag,
              matchedPartCertifications: matchingParts.map((e) => e.part),
            })
          }
        } else {
          // Check if partCertifications had a color-only text like '흰색바탕+검은그림'
          const partOnlyCols = mapping.partCertifications.flatMap((p) => findColorHits(p.materialColor))
          if (partOnlyCols.length > 0) {
            pushPlacement({
              materialGroup: mat.group,
              colorGroup: partOnlyCols[0].group,
              rawMaterialTag: mat.rawTag,
              rawColorTag: partOnlyCols[0].rawTag,
              partLabel: explicitPartLabel,
              subPlasticTag: mat.subPlasticTag,
              matchedPartCertifications: mapping.partCertifications,
            })
          } else {
            const def = defaultColorForMaterial(mat.group, mat.rawTag)
            pushPlacement({
              materialGroup: mat.group,
              colorGroup: def.colorGroup,
              rawMaterialTag: mat.rawTag,
              rawColorTag: def.rawColorTag,
              partLabel: explicitPartLabel,
              subPlasticTag: mat.subPlasticTag,
              matchedPartCertifications: matchingParts.map((e) => e.part),
            })
          }
        }
      }
    }
  } else {
    // Case B: SKU row has empty `materials` -> derive from partCertifications, then productName
    const allPartPairs = partEntries.flatMap((e) => e.pairs.map((pair) => ({ pair, part: e.part })))
    if (allPartPairs.length > 0) {
      const grouped = new Map<string, typeof allPartPairs>()
      for (const item of allPartPairs) {
        const k = `${item.pair.materialGroup}::${item.pair.colorGroup}`
        const list = grouped.get(k) ?? []
        list.push(item)
        grouped.set(k, list)
      }
      for (const items of grouped.values()) {
        const first = items[0].pair
        pushPlacement({
          materialGroup: first.materialGroup,
          colorGroup: first.colorGroup,
          rawMaterialTag: first.rawMaterialTag,
          rawColorTag: first.rawColorTag,
          partLabel: first.partLabel,
          subPlasticTag: first.subPlasticTag,
          matchedPartCertifications: [...new Set(items.map((i) => i.part))],
        })
      }
    } else {
      const namePairs = extractPairsFromClauseText(`${mapping.productName} ${mapping.optionSpec ?? ''}`)
      if (namePairs.length > 0) {
        for (const p of namePairs) {
          pushPlacement({
            ...p,
            matchedPartCertifications: mapping.partCertifications,
          })
        }
      } else {
        pushPlacement({
          materialGroup: 'non_food_other',
          colorGroup: 'other_mixed',
          rawMaterialTag: '재질 미기재',
          rawColorTag: '색상 미지정',
          partLabel: null,
          subPlasticTag: null,
          matchedPartCertifications: mapping.partCertifications,
        })
      }
    }
  }

  return placements
}

export function buildQuarantineMaterialTree(data: Pick<
  QuarantineOverviewData,
  'manufacturers' | 'certifications' | 'skuMappings'
>): QuarantineMaterialTree {
  const mfrByCode = new Map(data.manufacturers.map((m) => [m.manufacturerCode, m]))
  const certByReceipt = new Map(data.certifications.map((c) => [c.receiptNo, c]))

  // Step 1: Parse all certifications into (materialGroup, colorGroup) pairs
  const certPairsByReceipt = new Map<string, ExtractedMaterialColorPair[]>()
  let classifiedCertifications = 0
  let unclassifiedCertifications = 0

  for (const cert of data.certifications) {
    const pairs = extractPairsFromCertification(cert, certByReceipt)
    certPairsByReceipt.set(cert.receiptNo, pairs)
    const isUnclassified = pairs.every((p) => p.materialGroup === 'non_food_other')
    if (isUnclassified) {
      unclassifiedCertifications += 1
    } else {
      classifiedCertifications += 1
    }
  }

  // Mutable accumulator: materialGroup -> colorGroup -> { certsByReceipt, skuItemsByRowKey }
  type BucketAcc = {
    certs: Map<string, MaterialTreeCertItem>
    skus: Map<string, MaterialTreeSkuItem>
    rawColorTags: string[]
    subPlasticTags: string[]
  }
  const treeMap = new Map<MaterialGroupKey, Map<ColorGroupKey, BucketAcc>>()
  const matRawTags = new Map<MaterialGroupKey, string[]>()
  const matSubPlasticTags = new Map<MaterialGroupKey, string[]>()

  const getBucket = (mg: MaterialGroupKey, cg: ColorGroupKey): BucketAcc => {
    let colorMap = treeMap.get(mg)
    if (!colorMap) {
      colorMap = new Map()
      treeMap.set(mg, colorMap)
    }
    let bucket = colorMap.get(cg)
    if (!bucket) {
      bucket = {
        certs: new Map(),
        skus: new Map(),
        rawColorTags: [],
        subPlasticTags: [],
      }
      colorMap.set(cg, bucket)
    }
    return bucket
  }

  const recordMatTags = (mg: MaterialGroupKey, rawMat: string, subPlastic: string | null) => {
    const tags = matRawTags.get(mg) ?? []
    pushUnique(tags, rawMat)
    matRawTags.set(mg, tags)
    if (subPlastic) {
      const subs = matSubPlasticTags.get(mg) ?? []
      pushUnique(subs, subPlastic)
      matSubPlasticTags.set(mg, subs)
    }
  }

  // Step 2: Populate certifications into buckets
  for (const cert of data.certifications) {
    const pairs = certPairsByReceipt.get(cert.receiptNo) ?? []
    const mfr = cert.manufacturerCode ? (mfrByCode.get(cert.manufacturerCode) ?? null) : null
    const isValid = cert.status !== '만료' && cert.status !== '확인필요'

    for (const pair of pairs) {
      const bucket = getBucket(pair.materialGroup, pair.colorGroup)
      recordMatTags(pair.materialGroup, pair.rawMaterialTag, pair.subPlasticTag)
      pushUnique(bucket.rawColorTags, pair.rawColorTag)
      if (pair.subPlasticTag) pushUnique(bucket.subPlasticTags, pair.subPlasticTag)

      const existing = bucket.certs.get(cert.receiptNo)
      if (existing) {
        pushUnique(existing.rawMaterialTags, pair.rawMaterialTag)
        pushUnique(existing.rawColorTags, pair.rawColorTag)
        pushUnique(existing.partLabels, pair.partLabel)
        pushUnique(existing.subPlasticTags, pair.subPlasticTag)
      } else {
        bucket.certs.set(cert.receiptNo, {
          cert,
          manufacturer: mfr,
          rawMaterialTags: pair.rawMaterialTag ? [pair.rawMaterialTag] : [],
          rawColorTags: pair.rawColorTag ? [pair.rawColorTag] : [],
          partLabels: pair.partLabel ? [pair.partLabel] : [],
          subPlasticTags: pair.subPlasticTag ? [pair.subPlasticTag] : [],
          isValid,
        })
      }
    }
  }

  // Step 3: Populate SKU mappings into buckets
  const allUniqueSkus = new Set<string>()
  const foodUniqueSkus = new Set<string>()
  const classifiedFoodSkus = new Set<string>()
  let specialPhotoNoteRowCount = 0

  for (const mapping of data.skuMappings) {
    allUniqueSkus.add(mapping.sku)
    if (mapping.hasSpecialPhotoNote && !mapping.isDiscontinued) {
      specialPhotoNoteRowCount += 1
    }
    const isFood = mapping.quarantineType === '식품검역(기구·용기)'
    if (isFood) foodUniqueSkus.add(mapping.sku)

    const placements = extractPlacementsFromSku(mapping, certPairsByReceipt)
    const mfr = mapping.manufacturerCode ? (mfrByCode.get(mapping.manufacturerCode) ?? null) : null
    const mfrExpired = mapping.manufacturerStatus === '만료'

    for (const pl of placements) {
      if (isFood && pl.materialGroup !== 'non_food_other') {
        classifiedFoodSkus.add(mapping.sku)
      }
      const bucket = getBucket(pl.materialGroup, pl.colorGroup)
      recordMatTags(pl.materialGroup, pl.rawMaterialTag, pl.subPlasticTag)
      pushUnique(bucket.rawColorTags, pl.rawColorTag)
      if (pl.subPlasticTag) pushUnique(bucket.subPlasticTags, pl.subPlasticTag)

      const hasValidPartCert =
        pl.matchedPartCertifications.length > 0
          ? pl.matchedPartCertifications.some(isPartCertValid)
          : mapping.overallClearanceStatus === '통관가능(유효)'
      const hasValidCert = !mapping.isDiscontinued && !mfrExpired && hasValidPartCert
      const needsCertCheck = isFood && !mapping.isDiscontinued && !hasValidCert

      const rowKey = `${mapping.id}::${mapping.rowNo}`
      const existing = bucket.skus.get(rowKey)
      if (existing) {
        pushUnique(existing.rawMaterialTags, pl.rawMaterialTag)
        pushUnique(existing.rawColorTags, pl.rawColorTag)
        pushUnique(existing.partLabels, pl.partLabel)
        pushUnique(existing.subPlasticTags, pl.subPlasticTag)
      } else {
        bucket.skus.set(rowKey, {
          mapping,
          manufacturer: mfr,
          matchedPartCertifications: pl.matchedPartCertifications,
          rawMaterialTags: pl.rawMaterialTag ? [pl.rawMaterialTag] : [],
          rawColorTags: pl.rawColorTag ? [pl.rawColorTag] : [],
          partLabels: pl.partLabel ? [pl.partLabel] : [],
          subPlasticTags: pl.subPlasticTag ? [pl.subPlasticTag] : [],
          hasValidCert,
          needsCertCheck,
        })
      }
    }
  }

  // Step 4: Assemble sorted MaterialGroupNode[] -> MaterialColorBucket[]
  let materialColorPairCount = 0
  const groups: MaterialGroupNode[] = []

  const materialKeys = [...treeMap.keys()].sort(
    (a, b) => MATERIAL_GROUP_META[a].order - MATERIAL_GROUP_META[b].order,
  )

  for (const mg of materialKeys) {
    const meta = MATERIAL_GROUP_META[mg]
    const colorMap = treeMap.get(mg)!
    const colorBuckets: MaterialColorBucket[] = []

    const groupCertReceipts = new Set<string>()
    const groupValidCertReceipts = new Set<string>()
    const groupRandomCertReceipts = new Set<string>()
    const groupUniqueSkus = new Set<string>()
    const groupValidSkus = new Set<string>()
    const groupAttentionSkus = new Set<string>()
    const groupPhotoNoteRows = new Set<string>()
    const groupSkuRowIds = new Set<string>()

    for (const [cg, acc] of colorMap.entries()) {
      const colorMeta = COLOR_GROUP_META[cg]
      const certs = [...acc.certs.values()].sort((a, b) => {
        // Valid first, then random extended, then latest expiry
        if (a.isValid !== b.isValid) return a.isValid ? -1 : 1
        if (a.cert.isExtendedByRandom !== b.cert.isExtendedByRandom) {
          return a.cert.isExtendedByRandom ? -1 : 1
        }
        return (b.cert.effectiveExpiresAt ?? '').localeCompare(a.cert.effectiveExpiresAt ?? '')
      })

      const skus = [...acc.skus.values()].sort((a, b) => {
        // Active valid first, then needs check, then discontinued
        if (a.mapping.isDiscontinued !== b.mapping.isDiscontinued) {
          return a.mapping.isDiscontinued ? 1 : -1
        }
        if (a.hasValidCert !== b.hasValidCert) return a.hasValidCert ? -1 : 1
        return a.mapping.sku.localeCompare(b.mapping.sku)
      })

      const bucketUniqueSkus = new Set<string>()
      const bucketValidSkus = new Set<string>()
      const bucketAttentionSkus = new Set<string>()
      let bucketPhotoNoteCount = 0

      for (const s of skus) {
        bucketUniqueSkus.add(s.mapping.sku)
        groupUniqueSkus.add(s.mapping.sku)
        groupSkuRowIds.add(s.mapping.id)
        if (s.hasValidCert) {
          bucketValidSkus.add(s.mapping.sku)
          groupValidSkus.add(s.mapping.sku)
        }
        if (s.needsCertCheck) {
          bucketAttentionSkus.add(s.mapping.sku)
          groupAttentionSkus.add(s.mapping.sku)
        }
        if (s.mapping.hasSpecialPhotoNote && !s.mapping.isDiscontinued) {
          bucketPhotoNoteCount += 1
          groupPhotoNoteRows.add(s.mapping.id)
        }
      }

      for (const c of certs) {
        groupCertReceipts.add(c.cert.receiptNo)
        if (c.isValid) groupValidCertReceipts.add(c.cert.receiptNo)
        if (c.cert.isExtendedByRandom) groupRandomCertReceipts.add(c.cert.receiptNo)
      }

      colorBuckets.push({
        colorGroup: cg,
        label: colorMeta.label,
        shortLabel: colorMeta.shortLabel,
        swatchCss: colorMeta.swatchCss,
        borderCss: colorMeta.borderCss,
        certifications: certs,
        validCertCount: certs.filter((c) => c.isValid).length,
        randomExtendedCertCount: certs.filter((c) => c.cert.isExtendedByRandom).length,
        skus,
        uniqueSkuCount: bucketUniqueSkus.size,
        validSkuCount: bucketValidSkus.size,
        attentionSkuCount: bucketAttentionSkus.size,
        photoNoteSkuCount: bucketPhotoNoteCount,
        rawColorTags: acc.rawColorTags,
        subPlasticTags: acc.subPlasticTags,
      })
    }

    // Sort colors inside each material: most linked SKUs first, then valid cert count, then standard order
    colorBuckets.sort((a, b) => {
      if (a.colorGroup === 'other_mixed' && b.colorGroup !== 'other_mixed') return 1
      if (b.colorGroup === 'other_mixed' && a.colorGroup !== 'other_mixed') return -1
      if (b.uniqueSkuCount !== a.uniqueSkuCount) return b.uniqueSkuCount - a.uniqueSkuCount
      if (b.validCertCount !== a.validCertCount) return b.validCertCount - a.validCertCount
      return COLOR_GROUP_META[a.colorGroup].order - COLOR_GROUP_META[b.colorGroup].order
    })

    materialColorPairCount += colorBuckets.length

    groups.push({
      materialGroup: mg,
      label: meta.label,
      shortLabel: meta.shortLabel,
      description: meta.description,
      colors: colorBuckets,
      colorCount: colorBuckets.length,
      totalCertCount: groupCertReceipts.size,
      validCertCount: groupValidCertReceipts.size,
      randomExtendedCertCount: groupRandomCertReceipts.size,
      totalSkuRowsCount: groupSkuRowIds.size,
      uniqueSkuCount: groupUniqueSkus.size,
      validSkuCount: groupValidSkus.size,
      attentionSkuCount: groupAttentionSkus.size,
      photoNoteSkuCount: groupPhotoNoteRows.size,
      rawMaterialTags: matRawTags.get(mg) ?? [],
      subPlasticTags: matSubPlasticTags.get(mg) ?? [],
    })
  }

  return {
    groups,
    stats: {
      materialGroupCount: groups.length,
      materialColorPairCount,
      totalCertifications: data.certifications.length,
      classifiedCertifications,
      unclassifiedCertifications,
      randomExtendedCertifications: data.certifications.filter((c) => c.isExtendedByRandom).length,
      totalSkuRows: data.skuMappings.length,
      uniqueSkuCount: allUniqueSkus.size,
      foodQuarantineUniqueSkuCount: foodUniqueSkus.size,
      classifiedFoodSkuCount: classifiedFoodSkus.size,
      unclassifiedFoodSkuCount: foodUniqueSkus.size - classifiedFoodSkus.size,
      specialPhotoNoteRowCount,
    },
  }
}
