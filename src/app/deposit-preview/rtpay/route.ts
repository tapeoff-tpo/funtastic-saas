import { createHash } from 'node:crypto'
import type { Deposit } from '@/components/deposit-table'

const deposits = new Map<string, Deposit>()

export function GET() {
  if (process.env.NODE_ENV !== 'development') return new Response(null, { status: 404 })
  return Response.json([...deposits.values()].reverse(), { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(request: Request) {
  if (process.env.NODE_ENV !== 'development') return new Response(null, { status: 404 })

  const event = await request.json().catch(() => null)
  if (event?.regPkey !== 'local-rtpay-test') {
    return Response.json({ RCODE: '400', outcome: 'INVALID_KEY' }, { status: 400 })
  }
  if (typeof event.transactionId !== 'string' || !event.transactionId.trim()) {
    return Response.json({ RCODE: '400', outcome: 'INVALID_TRANSACTION' }, { status: 400 })
  }

  // Simulated CheckPay response. Local testing never calls the provider.
  const checkPay = event.scenario === 'rejected'
    ? { RCODE: '400' }
    : { RCODE: '200', RBANK: '기업은행', RNAME: '테스트 입금자', RPAY: '125000', RTEXT: '로컬 입금 테스트' }

  if (checkPay.RCODE !== '200' || !checkPay.RNAME || !checkPay.RPAY) {
    return Response.json({ RCODE: checkPay.RCODE, outcome: 'REJECTED' }, { status: 422 })
  }

  const id = 'rtpay_' + createHash('sha256').update(JSON.stringify([
    event.transactionId, checkPay.RBANK, checkPay.RNAME, checkPay.RPAY, checkPay.RTEXT,
  ])).digest('hex').slice(0, 48)
  if (deposits.has(id)) return Response.json({ RCODE: '200', PCHK: 'NO', outcome: 'DUPLICATE' })

  deposits.set(id, { id, receivedAt: new Date().toISOString(), payer: checkPay.RNAME, amount: Number(checkPay.RPAY) })
  return Response.json({ RCODE: '200', PCHK: 'NO', outcome: 'RECEIVED' }, { status: 201 })
}
