import { notFound } from 'next/navigation'
import { RtpayTestPanel } from './rtpay-test-panel'
import { TaxWorkflow, type TaxCustomer } from './tax-workflow'

const demoCustomers: TaxCustomer[] = [
  { id: 'A', name: '가온유통', businessNo: '예시 사업자 A' },
  { id: 'B', name: '새봄상사', businessNo: '예시 사업자 B' },
]

export default function DepositPreviewPage() {
  if (process.env.NODE_ENV !== 'development') notFound()

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b px-6 py-3 text-sm font-semibold">Funtastic SaaS</header>
      <div className="mx-auto max-w-6xl px-6 py-5">
        <nav aria-label="발주·입고" className="mb-5 flex items-center gap-3 border-b pb-2 text-sm">
          <span className="text-muted-foreground">발주·입고</span>
          <span className="text-muted-foreground">발주금액</span>
          <span aria-current="page" className="rounded bg-foreground px-2 py-1 text-background">입금</span>
        </nav>
        <TaxWorkflow customers={demoCustomers} />
        <details className="mt-6 rounded-lg border p-4">
          <summary className="cursor-pointer text-sm font-medium">RTPay 알림 모의 테스트</summary>
          <div className="mt-4"><RtpayTestPanel /></div>
        </details>
      </div>
    </div>
  )
}
