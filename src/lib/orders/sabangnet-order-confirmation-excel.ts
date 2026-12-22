import type ExcelJS from 'exceljs'
import { z } from 'zod'
import { formatExcelDateCell } from './import-date'
import type { ParseError, ParseResult, ParsedOrderRow } from './excel-import'

const ADDRESS_NOT_INCLUDED_PLACEHOLDER = '사방넷 주문서확정관리 (주소 미포함)'

const SABANGNET_MALL_ALIASES: Array<{ marketplaceId: string; aliases: string[] }> = [
  { marketplaceId: 'funtastic-b2b', aliases: ['펀타스틱b2b', '펀타스틱 b2b', 'funtasticb2b', 'funtastic-b2b'] },
  { marketplaceId: 'manual-NUQyoT', aliases: ['펀타스틱 퍼스트몰', '펀타스틱퍼스트몰'] },
  { marketplaceId: 'domeggook', aliases: ['도매꾹', 'domeggook'] },
  { marketplaceId: 'cjonestyle', aliases: ['cj온스타일', 'cjonestyle', 'cj onstyle'] },
  { marketplaceId: 'toss-shopping', aliases: ['토스쇼핑', 'toss-shopping', 'tossshopping'] },
  { marketplaceId: 'ownerclan', aliases: ['오너클랜', 'ownerclan'] },
  { marketplaceId: 'onchannel', aliases: ['온채널', 'onchannel'] },
  { marketplaceId: 'coupang', aliases: ['쿠팡', 'coupang', '쿠팡 로켓배송(신)', '쿠팡로켓배송'] },
  { marketplaceId: 'ably', aliases: ['에이블리', 'ably', 'a-bly'] },
  { marketplaceId: 'ssgmall', aliases: ['ssg.com', 'ssg', 'ssgmall', '신세계몰'] },
  { marketplaceId: 'ohouse', aliases: ['오늘의집', 'ohouse'] },
  { marketplaceId: 'banana-b2b', aliases: ['바나나b2b', '바나나 b2b', 'banana-b2b', 'bananab2b'] },
  { marketplaceId: 'kakao-gift', aliases: ['카카오톡선물하기', '카카오선물하기', '카카오선물', 'kakao-gift'] },
  { marketplaceId: 'kakao-store', aliases: ['카카오톡스토어', '카카오쇼핑하기', '카카오스토어', 'kakao-store'] },
  { marketplaceId: 'naver', aliases: ['스마트스토어', '네이버', '네이버 스마트스토어', 'naver'] },
  { marketplaceId: 'gs-shop', aliases: ['gs shop', 'gs샵', 'gsshop', 'gs-shop'] },
  { marketplaceId: 'hyundai-hmall', aliases: ['현대홈쇼핑', '현대홈쇼핑(3)', '현대h몰', 'hmall', 'hyundai-hmall'] },
  { marketplaceId: 'domesin', aliases: ['도매의신', 'domesin'] },
  { marketplaceId: '10x10', aliases: ['텐바이텐', '10x10'] },
  { marketplaceId: 'tobizon', aliases: ['투비즈온', '토비즈온', 'tobizon'] },
  { marketplaceId: 'specialoffer', aliases: ['스페셜오퍼', 'specialoffer'] },
  { marketplaceId: 'domechango', aliases: ['도매창고', '도매창고(수)', 'domechango'] },
  { marketplaceId: 'elevenst', aliases: ['11번가', 'elevenst'] },
  { marketplaceId: 'always', aliases: ['올웨이즈', 'always'] },
  { marketplaceId: 'zigzag', aliases: ['지그재그', '카카오스타일', '카카오스타일 (지그재그, 포스티)', 'zigzag'] },
  { marketplaceId: 'gmarket', aliases: ['g마켓', '지마켓', 'esm지마켓', 'gmarket'] },
  { marketplaceId: 'auction', aliases: ['옥션', 'esm옥션', 'auction'] },
  { marketplaceId: 'nsmall', aliases: ['ns홈쇼핑', 'ns홈쇼핑(신)', 'nsmall'] },
  { marketplaceId: 'cafe24', aliases: ['cafe24', '집정리(cafe24)', '일오삼공', 'cafe24(신) 유튜브쇼핑'] },
]

function normalizeMallKey(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9가-힣]+/g, '')
}

const NORMALIZED_MALL_MAP = new Map<string, string>()
for (const entry of SABANGNET_MALL_ALIASES) {
  for (const alias of entry.aliases) {
    NORMALIZED_MALL_MAP.set(normalizeMallKey(alias), entry.marketplaceId)
  }
}

export function resolveSabangnetMarketplaceId(mallName: string): string | null {
  const key = normalizeMallKey(mallName)
  if (!key) return null

  const exact = NORMALIZED_MALL_MAP.get(key)
  if (exact) return exact

  // Strip trailing parenthetical suffixes like "(3)", "(신)", "(수)"
  const stripped = normalizeMallKey(mallName.replace(/\([^)]*\)/g, ''))
  if (stripped && NORMALIZED_MALL_MAP.has(stripped)) {
    return NORMALIZED_MALL_MAP.get(stripped)!
  }

  return null
}

function readCellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return formatExcelDateCell(value)
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('').trim()
    }
    if ('text' in value && typeof value.text === 'string') return value.text.trim()
    if ('result' in value && value.result !== undefined) return String(value.result).trim()
  }
  return String(value).trim()
}

function parseIntegerStrict(raw: string): number {
  const cleaned = raw.replaceAll(',', '').trim()
  if (!cleaned || !/^-?\d+$/.test(cleaned)) return Number.NaN
  return Number(cleaned)
}

function parseNonNegativeAmount(raw: string): number {
  const cleaned = raw.replaceAll(',', '').trim()
  if (!cleaned) return 0
  const parsed = Number(cleaned)
  return Number.isFinite(parsed) ? parsed : Number.NaN
}

function cleanSabangnetProductCode(raw: string): string | undefined {
  const trimmed = raw.trim().replace(/-+$/, '').trim()
  if (!trimmed || /^[●*]+$/.test(trimmed)) return undefined
  return trimmed
}

const confirmationRowSchema = z.object({
  orderNumber: z.string().min(1, '쇼핑몰 주문번호가 비어있습니다'),
  marketplaceId: z.string().min(1, '쇼핑몰 매핑 정보를 확인할 수 없습니다'),
  marketplaceName: z.string().min(1),
  buyerName: z.string().min(1, '주문자명이 비어있습니다'),
  recipientName: z.string().min(1, '수령자명이 비어있습니다'),
  recipientAddress: z.string().min(1),
  orderedAt: z.string().min(1, '수집일시가 비어있습니다'),
  productName: z.string().min(1, '상품명이 비어있습니다'),
  quantity: z.number().int().positive('수량은 1 이상의 정수여야 합니다'),
  totalAmount: z.number().nonnegative('금액은 0 이상이어야 합니다'),
  optionText: z.string().optional(),
  marketplaceItemId: z.string().min(1, '쇼핑몰상품코드가 비어있습니다'),
  marketplaceAccount: z.string().optional(),
  sabangnetOrderNumber: z.string().optional(),
  sabangnetProductCode: z.string().optional(),
  sabangnetProductName: z.string().optional(),
  importFormat: z.literal('sabangnet-order-confirmation'),
})

function findConfirmationWorksheet(workbook: ExcelJS.Workbook): ExcelJS.Worksheet | null {
  for (const worksheet of workbook.worksheets) {
    if (worksheet.rowCount < 4) continue
    const r1c1 = readCellText(worksheet.getRow(1).getCell(1).value)
    const r2c2 = readCellText(worksheet.getRow(2).getCell(2).value)
    const r2c4 = readCellText(worksheet.getRow(2).getCell(4).value)
    const r2c6 = readCellText(worksheet.getRow(2).getCell(6).value)
    const r2c9 = readCellText(worksheet.getRow(2).getCell(9).value)
    const r3c6 = readCellText(worksheet.getRow(3).getCell(6).value)
    const r3c7 = readCellText(worksheet.getRow(3).getCell(7).value)

    const hasTitle = r1c1.includes('주문서확정관리')
    const hasGroupHeaders =
      r2c2.includes('쇼핑몰')
      && r2c4.includes('쇼핑몰 주문번호')
      && r2c4.includes('사방넷 주문번호')
      && r2c6.includes('쇼핑몰 수집 데이터')
      && r2c9.includes('사방넷 확정 데이터')
    const hasSubHeaders =
      r3c6.includes('쇼핑몰상품코드')
      && r3c7.includes('상품명')

    if ((hasTitle && hasSubHeaders) || (hasGroupHeaders && hasSubHeaders)) {
      return worksheet
    }
  }
  return null
}

export function isSabangnetOrderConfirmationWorkbook(workbook: ExcelJS.Workbook): boolean {
  return findConfirmationWorksheet(workbook) !== null
}

export function parseSabangnetOrderConfirmationWorkbook(
  workbook: ExcelJS.Workbook,
): ParseResult {
  const worksheet = findConfirmationWorksheet(workbook)
  if (!worksheet) {
    return {
      rows: [],
      errors: [{ row: 0, message: '사방넷 주문서확정관리 양식을 인식하지 못했습니다' }],
    }
  }

  const rows: ParsedOrderRow[] = []
  const errors: ParseError[] = []

  for (let rowNumber = 4; rowNumber <= worksheet.rowCount; rowNumber += 2) {
    const upper = worksheet.getRow(rowNumber)
    const lower = rowNumber + 1 <= worksheet.rowCount ? worksheet.getRow(rowNumber + 1) : null

    const noText = readCellText(upper.getCell(1).value)
    const mallName = readCellText(upper.getCell(2).value)
    const orderNumber = readCellText(upper.getCell(4).value)
    const productName = readCellText(upper.getCell(7).value)

    if (!noText && !mallName && !orderNumber && !productName) {
      continue
    }

    if (!lower) {
      errors.push({ row: rowNumber, message: '주문서확정관리 2행 쌍 구조가 불완전합니다' })
      continue
    }

    const marketplaceId = resolveSabangnetMarketplaceId(mallName)
    if (!marketplaceId) {
      errors.push({
        row: rowNumber,
        message: `지원되지 않는 쇼핑몰명: ${mallName || '(비어있음)'}`,
      })
      continue
    }

    const mallAccount = readCellText(lower.getCell(2).value) || undefined
    const orderedAt = readCellText(upper.getCell(3).value)
    const sabangnetOrderNumber = readCellText(lower.getCell(4).value) || undefined
    const rawBuyerName = readCellText(upper.getCell(5).value)
    const rawRecipientName = readCellText(lower.getCell(5).value)
    const buyerName = rawBuyerName || rawRecipientName || '사방넷'
    const recipientName = rawRecipientName || buyerName
    const marketplaceItemId = readCellText(upper.getCell(6).value)
    const optionText = readCellText(lower.getCell(7).value) || undefined
    const quantity = parseIntegerStrict(readCellText(upper.getCell(8).value))
    const totalAmount = parseNonNegativeAmount(readCellText(lower.getCell(8).value))
    const sabangnetProductCode = cleanSabangnetProductCode(readCellText(upper.getCell(9).value))
    const sabangnetProductName = readCellText(upper.getCell(10).value) || undefined

    const candidate = {
      orderNumber,
      marketplaceId,
      marketplaceName: mallName,
      buyerName,
      recipientName,
      recipientAddress: ADDRESS_NOT_INCLUDED_PLACEHOLDER,
      orderedAt,
      productName,
      optionText,
      quantity,
      totalAmount,
      marketplaceItemId,
      marketplaceAccount: mallAccount,
      sabangnetOrderNumber,
      sabangnetProductCode,
      sabangnetProductName,
      importFormat: 'sabangnet-order-confirmation' as const,
    }

    const parsed = confirmationRowSchema.safeParse(candidate)
    if (!parsed.success) {
      errors.push({
        row: rowNumber,
        message: parsed.error.issues.map((issue) => issue.message).join(', '),
      })
      continue
    }

    rows.push(parsed.data)
  }

  return {
    rows,
    errors,
    detectedFormat: 'sabangnet-order-confirmation',
  }
}
