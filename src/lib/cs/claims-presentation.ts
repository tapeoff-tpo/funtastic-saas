/**
 * Pure client-safe presentation & classification helpers for /cs and /orders/claims.
 * Zero DB / server imports so client components can safely import everything here.
 */

import { resolveInquirySourceUrl } from '@/lib/cs/inquiry-source-url'
import type { ClaimInspectionRecord } from '@/lib/cs/claim-inspection'
import type { ClaimWorkflow } from '@/lib/cs/claim-workflow'
import type {
  ClaimPipelineStep,
  LogisticsBadgeState,
  MallBadgeState,
  SabangnetBadgeState,
} from '@/components/cs/claim-pipeline-stepper'
import type { ClaimMediaItem } from '@/components/cs/claim-media-viewer'

const SELLER_FAULT_REASON_RE =
  /(불량|파손|훼손|깨짐|깨져|금이|오배송|다른\s*상품|오발송|누락|하자|고장|작동\s*안|불량품|파손품|스크래치|기스|오염|defect|damage|broken|wrong\s*item|missing)/i
const REMORSE_REASON_RE =
  /(단순\s*변심|변심|마음에|필요\s*없|주문\s*실수|오주문|사이즈|색상|remorse|change[_\s-]*of[_\s-]*mind)/i

export function detectSellerFaultClaimReason(reasonText: string | null | undefined): boolean {
  const text = (reasonText ?? '').trim()
  if (!text) return false
  if (SELLER_FAULT_REASON_RE.test(text)) return true
  if (REMORSE_REASON_RE.test(text)) return false
  return false
}

export function buildCarrierTrackingUrl(
  trackingNumber: string | null | undefined,
  carrierName?: string | null,
): string | null {
  const digits = (trackingNumber ?? '').replace(/[^0-9A-Za-z]/g, '').trim()
  if (!digits || digits.length < 8) return null
  const carrier = (carrierName ?? '').toLowerCase()
  if (carrier.includes('한진') || carrier.includes('hanjin')) {
    return `https://www.hanjin.com/kor/CMS/DeliveryMgr/WaybillResult.do?mCode=MN038&schLang=KR&wblnumText2=${encodeURIComponent(digits)}`
  }
  if (carrier.includes('롯데') || carrier.includes('lotte')) {
    return `https://www.lotteglogis.com/home/reservation/tracking/linkView?InvNo=${encodeURIComponent(digits)}`
  }
  if (carrier.includes('로젠') || carrier.includes('logen')) {
    return `https://www.ilogen.com/web/personal/trace/${encodeURIComponent(digits)}`
  }
  if (carrier.includes('우체국') || carrier.includes('epost')) {
    return `https://service.epost.go.kr/trace.RetrieveDomRigiTraceList.comm?sid1=${encodeURIComponent(digits)}`
  }
  return `https://trace.cjlogistics.com/next/tracking.html?wblNo=${encodeURIComponent(digits)}`
}

export function resolveClaimSourceUrl(params: {
  marketplaceId: string | null | undefined
  marketplaceClaimId?: string | null
  rawData?: unknown
}): string | null {
  const mkt = (params.marketplaceId ?? '').trim().toLowerCase()
  if (mkt === 'funtastic-b2b' || mkt === 'funtastic_b2b') {
    return 'https://funtasticb2b.com/admin/returns'
  }
  if (mkt === 'coupang') {
    return 'https://wing.coupang.com/tenants/sfl-portal/return/list'
  }
  if (mkt === 'naver' || mkt === 'smartstore' || mkt === 'naver-smartstore') {
    return 'https://sell.smartstore.naver.com/#/naverpay/manage/return'
  }
  if (mkt === 'ohouse' || mkt === 'todayhouse') {
    return 'https://orora.ohou.se/'
  }
  return resolveInquirySourceUrl({
    marketplaceId: params.marketplaceId,
    marketplaceInquiryId: params.marketplaceClaimId ?? undefined,
    rawData: params.rawData,
  })
}

export function maskCustomerName(name: string | null | undefined): string {
  const trimmed = (name ?? '').trim()
  if (!trimmed) return '-'
  if (trimmed.length <= 1) return '*'
  if (trimmed.length === 2) return `${trimmed[0]}*`
  return `${trimmed[0]}${'*'.repeat(Math.min(trimmed.length - 2, 3))}${trimmed[trimmed.length - 1]}`
}

export function computeElapsedDays(isoOrDate: string | Date | null | undefined): number {
  if (!isoOrDate) return 0
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate)
  if (Number.isNaN(date.getTime())) return 0
  const diffMs = Date.now() - date.getTime()
  return Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)))
}

export interface ClaimFaultClassification {
  customerClaimsSellerFault: boolean
  reasonCategory: 'seller_fault' | 'buyer_remorse' | 'unknown'
  reasonBadgeLabel: string
  shippingFeeNote: string
  needsFeeManualCheck: boolean
}

export function classifyClaimFaultAndFee(params: {
  reason: string | null | undefined
  faultType?: string | null
  reasonCategory?: string | null
  warehouseInspectionStatus?: string | null
  warehouseIssueTags?: string[]
  inspection?: ClaimInspectionRecord | null
}): ClaimFaultClassification {
  const rawFault = (params.faultType ?? '').trim().toLowerCase()
  const rawCat = (params.reasonCategory ?? '').trim().toLowerCase()
  const text = `${params.reasonCategory ?? ''} ${params.reason ?? ''}`.trim()
  const tags = params.warehouseIssueTags ?? []

  const sellerFaultByField =
    rawFault === 'seller'
    || rawFault === 'carrier'
    || rawFault === 'defect'
    || /(불량|파손|오배송|누락|하자)/.test(rawCat)

  const buyerRemorseByField =
    rawFault === 'customer'
    || rawFault === 'buyer'
    || /(변심|오주문|사이즈|색상)/.test(rawCat)

  const customerClaimsSellerFault = sellerFaultByField || detectSellerFaultClaimReason(text)
  const isBuyerRemorse = !customerClaimsSellerFault && (
    buyerRemorseByField || REMORSE_REASON_RE.test(text)
  )

  const hasDisputeTag = tags.includes('fault_dispute') || tags.includes('fee_manual_check')
  const normalDespiteSellerFaultClaim =
    customerClaimsSellerFault
    && (params.warehouseInspectionStatus === 'normal_remorse' || params.inspection?.verdict === 'good')

  const needsFeeManualCheck = Boolean(
    hasDisputeTag
    || normalDespiteSellerFaultClaim
    || (customerClaimsSellerFault && params.warehouseInspectionStatus === 'issue_flagged'),
  )

  if (needsFeeManualCheck) {
    return {
      customerClaimsSellerFault,
      reasonCategory: customerClaimsSellerFault ? 'seller_fault' : 'buyer_remorse',
      reasonBadgeLabel: customerClaimsSellerFault
        ? '불량·파손·오배송 (귀책분쟁)'
        : '단순변심 (배송비 확인필요)',
      shippingFeeNote: '⚠️ 귀책분쟁 · 반품배송비 수동확인 필요',
      needsFeeManualCheck: true,
    }
  }

  if (customerClaimsSellerFault) {
    return {
      customerClaimsSellerFault: true,
      reasonCategory: 'seller_fault',
      reasonBadgeLabel: '불량·파손·오배송 (판매자/택배귀책)',
      shippingFeeNote: '판매자/택배 귀책 (무상 예정 · 실물확인)',
      needsFeeManualCheck: false,
    }
  }

  if (isBuyerRemorse) {
    return {
      customerClaimsSellerFault: false,
      reasonCategory: 'buyer_remorse',
      reasonBadgeLabel: '단순변심 (구매자귀책)',
      shippingFeeNote: '구매자 부담 (환불 차감/동봉 확인)',
      needsFeeManualCheck: false,
    }
  }

  return {
    customerClaimsSellerFault: false,
    reasonCategory: 'unknown',
    reasonBadgeLabel: '사유 확인필요',
    shippingFeeNote: '실물 검수 후 귀책·배송비 판정',
    needsFeeManualCheck: false,
  }
}

export function extractClaimMediaItems(
  images: readonly string[],
  rawData?: Record<string, unknown> | null,
  recallMedia?: Array<{ url: string; kind: 'image' | 'video'; label?: string | null }>,
  warehouseMediaUrls?: readonly string[],
  inspectionPhotos?: readonly string[],
): ClaimMediaItem[] {
  const out: ClaimMediaItem[] = []
  const seen = new Set<string>()
  const push = (
    url: string,
    kind: 'image' | 'video',
    source: 'customer' | 'warehouse',
    label?: string | null,
  ) => {
    const trimmed = url.trim()
    if (!trimmed || seen.has(trimmed)) return
    seen.add(trimmed)
    out.push({ url: trimmed, kind, source, label })
  }

  for (const url of images) {
    const isVid = /\.(mp4|mov|webm|m4v)(\?|$)/i.test(url)
    push(url, isVid ? 'video' : 'image', 'customer')
  }

  if (rawData && typeof rawData === 'object') {
    for (const key of ['videos', 'videoUrls', 'mediaUrls', 'attachments']) {
      const list = rawData[key]
      if (!Array.isArray(list)) continue
      for (const entry of list) {
        if (typeof entry === 'string') {
          const isVid = key.includes('video') || /\.(mp4|mov|webm|m4v)(\?|$)/i.test(entry)
          push(entry, isVid ? 'video' : 'image', 'customer')
        } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
          const rec = entry as Record<string, unknown>
          const u = String(rec.url ?? rec.src ?? rec.fileUrl ?? '')
          const isVid =
            rec.kind === 'video'
            || rec.type === 'video'
            || String(rec.mimeType ?? '').startsWith('video/')
            || /\.(mp4|mov|webm|m4v)(\?|$)/i.test(u)
          if (u) {
            push(
              u,
              isVid ? 'video' : 'image',
              'customer',
              typeof rec.label === 'string' ? rec.label : null,
            )
          }
        }
      }
    }
  }

  for (const m of recallMedia ?? []) {
    push(m.url, m.kind, 'customer', m.label)
  }

  for (const url of warehouseMediaUrls ?? []) {
    push(
      url,
      /\.(mp4|mov|webm|m4v)(\?|$)/i.test(url) ? 'video' : 'image',
      'warehouse',
      '물류 검수 증빙',
    )
  }

  for (const url of inspectionPhotos ?? []) {
    push(
      url,
      /\.(mp4|mov|webm|m4v)(\?|$)/i.test(url) ? 'video' : 'image',
      'warehouse',
      '물류 검수 사진',
    )
  }

  return out
}

export interface LinkedRecallSummary {
  id: string
  trackingNumber: string
  warehouseInspectionStatus: 'not_applicable' | 'pending' | 'normal_remorse' | 'issue_flagged'
  warehouseInspectedAt: string | null
  warehouseInspectedByLabel: string | null
  warehouseIssueTags: string[]
  warehouseMemo: string | null
  warehouseMediaUrls: string[]
  restockEligible: boolean | null
  siteProcessStatus:
    | 'not_applicable'
    | 'pending'
    | 'auto_processing'
    | 'completed'
    | 'hold_issue'
    | 'failed'
  siteProcessedAt: string | null
  siteProcessNote: string | null
  sabangnetClaimStatus: 'not_applicable' | 'pending' | 'in_progress' | 'completed' | 'failed'
  sabangnetClaimProcessedAt: string | null
  restockStatus: 'not_applicable' | 'pending' | 'completed' | 'blocked_defective'
  exchangeReturnStatus: 'not_applicable' | 'pending' | 'in_progress' | 'completed' | 'failed'
  customerMedia?: Array<{ url: string; kind: 'image' | 'video'; label?: string | null }>
}

export function deriveTripleStagesAndPipeline(params: {
  claimType: string
  claimStatus: string
  requestedAt: string | null
  inspection: ClaimInspectionRecord | null
  workflow: ClaimWorkflow | null
  recall: LinkedRecallSummary | null
}): {
  logisticsStage: LogisticsBadgeState
  mallStage: MallBadgeState
  sabangnetStage: SabangnetBadgeState
  steps: ClaimPipelineStep[]
} {
  const { claimType, claimStatus, requestedAt, inspection, workflow, recall } = params
  const isCancel = claimType === 'cancel'
  const isClosedDone = claimStatus === 'completed'

  let logisticsStage: LogisticsBadgeState = 'pending'
  if (isCancel) {
    logisticsStage = 'not_applicable'
  } else if (
    recall?.warehouseInspectionStatus === 'issue_flagged'
    || recall?.siteProcessStatus === 'hold_issue'
  ) {
    logisticsStage = 'issue'
  } else if (recall?.warehouseInspectionStatus === 'normal_remorse') {
    logisticsStage = 'normal'
  } else if (inspection?.status === 'done') {
    logisticsStage = inspection.verdict === 'good' ? 'normal' : 'issue'
  }

  let mallStage: MallBadgeState = 'pending'
  if (recall?.siteProcessStatus === 'hold_issue') {
    mallStage = 'hold_issue'
  } else if (
    recall?.siteProcessStatus === 'completed'
    || workflow?.marketplace === 'confirmed'
    || isClosedDone
  ) {
    mallStage = 'completed'
  } else if (
    recall?.siteProcessStatus === 'auto_processing'
    || workflow?.marketplace === 'result_unconfirmed'
  ) {
    mallStage = 'auto_processing'
  } else if (recall?.siteProcessStatus === 'failed') {
    mallStage = 'failed'
  }

  let sabangnetStage: SabangnetBadgeState = 'pending'
  if (recall?.sabangnetClaimStatus === 'completed' || isClosedDone) {
    sabangnetStage = 'completed'
  } else if (recall?.sabangnetClaimStatus === 'in_progress') {
    sabangnetStage = 'in_progress'
  } else if (recall?.sabangnetClaimStatus === 'failed') {
    sabangnetStage = 'failed'
  } else if (recall?.sabangnetClaimStatus === 'not_applicable' && isCancel) {
    sabangnetStage = 'not_applicable'
  }

  const restockCompleted =
    recall?.restockStatus === 'completed' || Boolean(inspection?.inventoryReflectedAt)
  const restockBlocked =
    recall?.restockStatus === 'blocked_defective'
    || (inspection?.status === 'done' && inspection.inventoryAction === 'restock_defective')
  const restockPending =
    !restockCompleted
    && !restockBlocked
    && (recall?.restockStatus === 'pending' || logisticsStage === 'normal')

  const steps: ClaimPipelineStep[] = [
    {
      key: 'received',
      numberLabel: '①',
      label: '클레임 접수',
      state: 'completed',
      stateText: '접수완료',
      timestamp: requestedAt,
    },
    {
      key: 'warehouse',
      numberLabel: '②',
      label: '물류 실물검수',
      state: isCancel
        ? 'not_applicable'
        : logisticsStage === 'normal'
          ? 'completed'
          : logisticsStage === 'issue'
            ? 'hold'
            : 'pending',
      stateText: isCancel
        ? '생략'
        : logisticsStage === 'normal'
          ? '정상입고'
          : logisticsStage === 'issue'
            ? '문제보류'
            : '검수대기',
      timestamp: recall?.warehouseInspectedAt ?? inspection?.inspectedAt ?? null,
    },
    {
      key: 'mall',
      numberLabel: '③',
      label: '쇼핑몰 사이트 처리',
      state:
        mallStage === 'completed'
          ? 'completed'
          : mallStage === 'auto_processing'
            ? 'in_progress'
            : mallStage === 'hold_issue' || mallStage === 'failed'
              ? 'hold'
              : 'pending',
      stateText:
        mallStage === 'completed'
          ? '처리완료'
          : mallStage === 'auto_processing'
            ? '자동처리중'
            : mallStage === 'hold_issue'
              ? '자동승인 보류'
              : mallStage === 'failed'
                ? '처리실패'
                : '대기',
      timestamp: recall?.siteProcessedAt ?? workflow?.updatedAt ?? null,
    },
    {
      key: 'sabangnet',
      numberLabel: '④',
      label: '사방넷 동기화',
      state:
        sabangnetStage === 'completed'
          ? 'completed'
          : sabangnetStage === 'in_progress'
            ? 'in_progress'
            : sabangnetStage === 'failed'
              ? 'hold'
              : sabangnetStage === 'not_applicable'
                ? 'not_applicable'
                : 'pending',
      stateText:
        sabangnetStage === 'completed'
          ? '동기화 완료'
          : sabangnetStage === 'in_progress'
            ? '진행중'
            : sabangnetStage === 'failed'
              ? '실패'
              : sabangnetStage === 'not_applicable'
                ? '해당없음'
                : '대기',
      timestamp: recall?.sabangnetClaimProcessedAt ?? null,
    },
    {
      key: 'restock',
      numberLabel: '⑤',
      label: '양품 재고 반영',
      state: isCancel
        ? 'not_applicable'
        : restockCompleted
          ? 'completed'
          : restockBlocked
            ? 'hold'
            : restockPending
              ? 'in_progress'
              : 'pending',
      stateText: isCancel
        ? '해당없음'
        : restockCompleted
          ? '재고 반영완료'
          : restockBlocked
            ? '불량 제외'
            : restockPending
              ? '반영 대기'
              : '대기',
      timestamp: inspection?.inventoryReflectedAt ?? null,
    },
  ]

  return { logisticsStage, mallStage, sabangnetStage, steps }
}
