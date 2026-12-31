/**
 * Korea Customs Service (관세청) UNI-PASS Cargo Clearance Progress API utility.
 * Supports optional automatic lookup when `UNIPASS_API_KEY` or `UNIPASS_CARGO_API_KEY`
 * is configured on the server; returns a non-error guidance notice when unset so
 * Orca bot push integration remains the primary path without failures.
 */

import { XMLParser } from 'fast-xml-parser'
import type { TradeCustomsStatus } from './trade-shipments'
import { maskPhoneNumbersInText } from './phone-mask'

export const UNIPASS_NOT_CONFIGURED_MESSAGE =
  '유니패스 API 키 미설정 — 오카 봇 자동 푸시 연동 중'

const UNIPASS_ENDPOINT =
  'https://unipass.customs.go.kr:38010/ext/rest/cargCsclPrgsInfoQry/retrieveCargCsclPrgsInfo'

export interface UnipassLookupResult {
  ok: boolean
  configured: boolean
  synced: boolean
  message: string
  customsStatus?: TradeCustomsStatus
  customsClearedAt?: string | null
  cargoMtNo?: string | null
  customsProgressSummary?: string | null
  rawSummary?: Record<string, unknown> | null
}

export function getConfiguredUnipassApiKey(): string | null {
  const key =
    process.env.UNIPASS_API_KEY?.trim()
    || process.env.UNIPASS_CARGO_API_KEY?.trim()
    || ''
  return key || null
}

export function isUnipassConfigured(): boolean {
  return Boolean(getConfiguredUnipassApiKey())
}

export function mapUnipassStatusText(statusText?: string | null): TradeCustomsStatus {
  const normalized = (statusText ?? '').replace(/\s+/g, '').trim()
  if (!normalized) return 'pending'
  if (/(수입신고수리|통관완료|반출신고|반출완료|수리완료)/u.test(normalized)) {
    return 'cleared'
  }
  if (/(검사|보류|정정|보완|압류|유치|적하목록오류)/u.test(normalized)) {
    return 'hold'
  }
  if (/(입항|하선|반입|신고|접수|심사|배정|보세운송|통관진행)/u.test(normalized)) {
    return 'in_clearance'
  }
  return 'pending'
}

function parseUnipassDateTimeKst(raw?: string | null): string | null {
  if (!raw) return null
  const digits = String(raw).replace(/\D/g, '')
  if (digits.length >= 14) {
    const y = digits.slice(0, 4)
    const m = digits.slice(4, 6)
    const d = digits.slice(6, 8)
    const hh = digits.slice(8, 10)
    const mm = digits.slice(10, 12)
    const ss = digits.slice(12, 14)
    const iso = `${y}-${m}-${d}T${hh}:${mm}:${ss}+09:00`
    const parsed = new Date(iso)
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
  }
  if (digits.length === 8) {
    const y = digits.slice(0, 4)
    const m = digits.slice(4, 6)
    const d = digits.slice(6, 8)
    const iso = `${y}-${m}-${d}T00:00:00+09:00`
    const parsed = new Date(iso)
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
  }
  return null
}

function pickString(record: Record<string, unknown>, key: string): string | null {
  const val = record[key]
  if (typeof val === 'string') {
    const trimmed = val.trim()
    return trimmed || null
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    return String(val)
  }
  return null
}

export function parseUnipassXmlResponse(xmlText: string): {
  found: boolean
  customsStatus: TradeCustomsStatus
  customsClearedAt: string | null
  cargoMtNo: string | null
  customsProgressSummary: string | null
  rawSummary: Record<string, unknown> | null
  noticeMessage?: string
} {
  const parser = new XMLParser({
    ignoreAttributes: true,
    trimValues: true,
    parseTagValue: false,
  })
  const parsed = parser.parse(xmlText) as Record<string, unknown>
  const root = (parsed.cargCsclPrgsInfoQryRtnVo ?? parsed) as Record<string, unknown>
  const notice = pickString(root, 'ntceInfo')
  const tCnt = Number(pickString(root, 'tCnt') ?? '0')
  const infoNode = root.cargCsclPrgsInfoQryVo
  const info = (Array.isArray(infoNode) ? infoNode[0] : infoNode) as Record<string, unknown> | undefined

  if (!info || typeof info !== 'object') {
    return {
      found: false,
      customsStatus: 'pending',
      customsClearedAt: null,
      cargoMtNo: null,
      customsProgressSummary: notice ? maskPhoneNumbersInText(notice) : null,
      rawSummary: notice ? { ntceInfo: maskPhoneNumbersInText(notice), tCnt } : null,
      noticeMessage: notice ?? '유니패스 조회 결과가 없습니다.',
    }
  }

  const csclPrgsStts = pickString(info, 'csclPrgsStts')
  const prgsStts = pickString(info, 'prgsStts')
  const prcsDttm = pickString(info, 'prcsDttm')
  const cargMtNo = pickString(info, 'cargMtNo')
  const shedNm = pickString(info, 'shedNm')
  const etprDt = pickString(info, 'etprDt')
  const statusText = csclPrgsStts || prgsStts || ''
  const customsStatus = mapUnipassStatusText(statusText)

  // Check detail progress list for exact '수입신고수리' timestamp when available
  const detailNode = root.cargCsclPrgsInfoDtlQryVo
  const details = Array.isArray(detailNode)
    ? (detailNode as Array<Record<string, unknown>>)
    : detailNode && typeof detailNode === 'object'
      ? [detailNode as Record<string, unknown>]
      : []

  const clearedStep = details.find((step) =>
    /(수입신고수리|수리완료)/u.test(pickString(step, 'cargTrcnRelaBsopTpcd') ?? ''),
  )
  const clearedDttm =
    customsStatus === 'cleared'
      ? parseUnipassDateTimeKst(
          (clearedStep ? pickString(clearedStep, 'prcsDttm') : null) ?? prcsDttm,
        )
      : null

  const summaryParts = [
    statusText || null,
    shedNm ? `장치장: ${shedNm}` : null,
    etprDt ? `입항: ${etprDt}` : null,
  ].filter(Boolean)

  return {
    found: true,
    customsStatus,
    customsClearedAt: clearedDttm,
    cargoMtNo: cargMtNo,
    customsProgressSummary: maskPhoneNumbersInText(summaryParts.join(' · ') || null),
    rawSummary: {
      csclPrgsStts,
      prgsStts,
      prcsDttm,
      cargMtNo,
      shedNm: maskPhoneNumbersInText(shedNm),
      etprDt,
      detailCount: details.length,
    },
  }
}

export async function queryUnipassCargoProgress(params: {
  blNumber?: string | null
  cargoMtNo?: string | null
  blYear?: string | null
  fetchImpl?: typeof fetch
}): Promise<UnipassLookupResult> {
  const apiKey = getConfiguredUnipassApiKey()
  if (!apiKey) {
    return {
      ok: true,
      configured: false,
      synced: false,
      message: UNIPASS_NOT_CONFIGURED_MESSAGE,
    }
  }

  const cargoMtNo = params.cargoMtNo?.trim() || null
  const blNumber = params.blNumber?.trim() || null
  if (!cargoMtNo && !blNumber) {
    return {
      ok: false,
      configured: true,
      synced: false,
      message: '유니패스 조회를 위해 B/L 번호 또는 화물관리번호가 필요합니다.',
    }
  }

  const blYear =
    params.blYear?.trim().slice(0, 4)
    || String(new Date().getFullYear())

  const search = new URLSearchParams({ crkyCn: apiKey })
  if (cargoMtNo) {
    search.set('cargMtNo', cargoMtNo)
  } else if (blNumber) {
    search.set('hblNo', blNumber)
    search.set('blYy', blYear)
  }

  const fetcher = params.fetchImpl ?? fetch
  try {
    const response = await fetcher(`${UNIPASS_ENDPOINT}?${search.toString()}`, {
      method: 'GET',
      cache: 'no-store',
    })
    if (!response.ok) {
      return {
        ok: false,
        configured: true,
        synced: false,
        message: `유니패스 응답 오류 (HTTP ${response.status})`,
      }
    }
    const xml = await response.text()
    let parsed = parseUnipassXmlResponse(xml)

    // If HBL lookup returned nothing, retry once as Master B/L (`mblNo`)
    if (!parsed.found && !cargoMtNo && blNumber) {
      const mblSearch = new URLSearchParams({
        crkyCn: apiKey,
        mblNo: blNumber,
        blYy: blYear,
      })
      const retryRes = await fetcher(`${UNIPASS_ENDPOINT}?${mblSearch.toString()}`, {
        method: 'GET',
        cache: 'no-store',
      })
      if (retryRes.ok) {
        const retryXml = await retryRes.text()
        const retryParsed = parseUnipassXmlResponse(retryXml)
        if (retryParsed.found) {
          parsed = retryParsed
        }
      }
    }

    if (!parsed.found) {
      return {
        ok: true,
        configured: true,
        synced: false,
        message: parsed.noticeMessage ?? '유니패스에서 해당 B/L 화물 정보를 찾지 못했습니다.',
      }
    }

    return {
      ok: true,
      configured: true,
      synced: true,
      message: parsed.customsProgressSummary || '유니패스 통관 정보를 갱신했습니다.',
      customsStatus: parsed.customsStatus,
      customsClearedAt: parsed.customsClearedAt,
      cargoMtNo: parsed.cargoMtNo,
      customsProgressSummary: parsed.customsProgressSummary,
      rawSummary: parsed.rawSummary,
    }
  } catch (error) {
    return {
      ok: false,
      configured: true,
      synced: false,
      message: `유니패스 조회 중 오류: ${error instanceof Error ? error.message : '알 수 없는 오류'}`,
    }
  }
}
