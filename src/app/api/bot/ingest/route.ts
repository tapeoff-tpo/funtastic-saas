import { NextRequest } from 'next/server'
import { handleBotIngestGet, handleBotIngestPost } from '@/lib/bot-ingest/handler'

export async function GET(req: NextRequest) {
  return handleBotIngestGet(req)
}

export async function POST(req: NextRequest) {
  return handleBotIngestPost(req)
}
