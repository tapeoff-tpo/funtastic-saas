import { NextRequest } from 'next/server'
import { handleBotIngestPost } from '@/lib/bot-ingest/handler'

export async function POST(req: NextRequest) {
  return handleBotIngestPost(req, { defaultEntityType: 'inquiry' })
}
