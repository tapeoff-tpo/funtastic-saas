import { NextRequest, NextResponse } from 'next/server'
import { authenticateBotInquiryRequest } from '@/lib/bot-ingest/auth'

const NO_STORE = { 'Cache-Control': 'no-store' }

export async function GET(req: NextRequest) {
  const auth = await authenticateBotInquiryRequest(req, { write: false })
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status, headers: NO_STORE })
  }

  return NextResponse.json(
    {
      endpoints: {
        ingest: 'POST /api/bot/ingest/inquiries',
        draftTargets: 'GET /api/bot/inquiries/draft-targets',
        saveDraft: 'POST /api/bot/inquiries/:id/draft',
        dispatchQueue: 'GET /api/bot/inquiries/dispatch-queue',
        dispatchClaim: 'POST /api/bot/inquiries/dispatch/claim',
        reportResult: 'POST /api/bot/inquiries/:id/result',
        completeExternal: 'POST /api/bot/inquiries/:id/complete',
      },
      auth: {
        botHeaders: [
          'Authorization: Bearer <BOT_INGEST_API_TOKEN | BOT_INQUIRY_API_TOKEN>',
          'X-Bot-Token: <token>',
        ],
        optionalHeaders: ['X-Bot-Id: <bot-name>'],
        sessionAuth: 'funtastic_session cookie (/cs/inquiries menu permissions apply)',
      },
      policy: {
        pastAnswersExcluded: true,
        evidenceSources: ['order', 'order_items', 'products', 'shipments', 'inventory'],
        atomicClaim: 'PostgreSQL FOR UPDATE SKIP LOCKED + stale lease reclamation',
      },
    },
    { status: 200, headers: NO_STORE },
  )
}
