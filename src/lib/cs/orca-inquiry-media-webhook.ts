/**
 * Non-blocking Orca / Pickle webhook dispatcher for customer inquiry media attachments
 * (follow-up photos/videos arriving via bot ingest, or manual share requests from `/cs/inquiries`).
 * Reuses `ORCA_INQUIRY_WEBHOOK_URL` with a 4-second AbortSignal timeout and never includes customer PII.
 */

import type { InquiryMediaType } from './inquiry-attachments'

const DEFAULT_PUBLIC_APP_URL = 'https://funtastic-saas-vercel.vercel.app'

export function buildInquiryDetailUrl(inquiryId: string): string {
  const baseUrl = (
    process.env.NEXT_PUBLIC_APP_URL?.trim()
    || process.env.APP_PUBLIC_URL?.trim()
    || DEFAULT_PUBLIC_APP_URL
  ).replace(/\/+$/, '')
  return `${baseUrl}/cs/inquiries?inquiryId=${encodeURIComponent(inquiryId)}`
}

export interface OrcaInquiryMediaReceivedPayload {
  event: 'inquiry.media_received'
  inquiryId: string
  marketplaceId: string
  externalId: string
  isFollowUpAttachment: boolean
  isDefectOrDamageCandidate: boolean
  newMediaCount: number
  mediaTypes: InquiryMediaType[]
  detailUrl: string
  receivedAt: string
}

export interface OrcaInquiryMediaShareRequestedPayload {
  event: 'inquiry.media_share_requested'
  inquiryId: string
  marketplaceId: string
  externalId: string
  mediaCount: number
  mediaTypes: InquiryMediaType[]
  detailUrl: string
  requestedBy: string
  requestedAt: string
}

async function postOrcaWebhook(payload: Record<string, unknown>): Promise<boolean> {
  const rawUrl = process.env.ORCA_INQUIRY_WEBHOOK_URL?.trim()
  if (!rawUrl) return false

  let parsedUrl: URL
  try {
    parsedUrl = new URL(rawUrl)
  } catch {
    return false
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return false
  }

  try {
    const res = await fetch(parsedUrl.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4000),
    })
    return res.ok
  } catch {
    return false
  }
}

export async function notifyOrcaInquiryMediaReceived(
  payload: OrcaInquiryMediaReceivedPayload,
): Promise<boolean> {
  return postOrcaWebhook(payload as unknown as Record<string, unknown>)
}

export async function notifyOrcaInquiryMediaShareRequested(
  payload: OrcaInquiryMediaShareRequestedPayload,
): Promise<boolean> {
  return postOrcaWebhook(payload as unknown as Record<string, unknown>)
}
