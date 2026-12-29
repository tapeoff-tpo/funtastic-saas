'use client'

import { useState } from 'react'
import type { DepositOrder, DepositOrderLookup } from '@/lib/purchasing/deposit-order-candidates'
import type { TaxCustomer } from './tax-workflow'

const dateTime = new Intl.DateTimeFormat('ko-KR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Seoul',
})
const money = new Intl.NumberFormat('ko-KR', { style: 'currency', currency: 'KRW' })
const button = 'rounded-md border bg-background px-3 py-2 text-sm'

function findCustomer(order: DepositOrder, customers: TaxCustomer[]) {
  const number = order.businessNo.replace(/\D/g, '')
  const matches = customers.filter((customer) =>
    (order.pin && customer.b2bPin === order.pin) ||
    (number.length === 10 && customer.businessNo.replace(/\D/g, '') === number),
  )
  if (matches.length !== 1) return undefined
  const [customer] = matches
  const customerNumber = customer.businessNo.replace(/\D/g, '')
  if ((order.pin && customer.b2bPin && order.pin !== customer.b2bPin) ||
    (number.length === 10 && customerNumber.length === 10 && number !== customerNumber)) return undefined
  return customer
}

export function DepositOrderCheck({ depositId, lookup, customers, onConfirm, onReactivate }: {
  depositId: string
  lookup: (depositId: string) => Promise<DepositOrderLookup>
  customers: TaxCustomer[]
  onConfirm?: (customerId: string, orderNo: string) => void
  onReactivate?: (customerId: string) => Promise<boolean>
}) {
  const [result, setResult] = useState<DepositOrderLookup>()
  const [loading, setLoading] = useState(false)
  const [reactivating, setReactivating] = useState<string>()
  const [reactivateFeedback, setReactivateFeedback] = useState<{ customerId: string; success: boolean }>()

  async function load() {
    setLoading(true)
    try {
      setResult(await lookup(depositId))
    } catch {
      setResult({ status: 'unavailable' })
    } finally {
      setLoading(false)
    }
  }

  async function reactivate(customerId: string) {
    if (!onReactivate || reactivating) return
    setReactivating(customerId)
    setReactivateFeedback(undefined)
    try {
      setReactivateFeedback({ customerId, success: await onReactivate(customerId) })
    } catch {
      setReactivateFeedback({ customerId, success: false })
    } finally {
      setReactivating(undefined)
    }
  }

  return (
    <details className="mt-2 whitespace-normal rounded-md border bg-muted/30 px-3 py-2"
      onToggle={(event) => { if (event.currentTarget.open && !result && !loading) void load() }}>
      <summary className="cursor-pointer text-sm font-medium">주문 확인</summary>
      {loading && <p className="mt-2 text-sm" role="status">B2B 주문을 조회하는 중입니다.</p>}
      {result?.status === 'unavailable' && !loading && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <p>주문 후보를 불러오지 못했습니다.</p>
          <button type="button" className={button} onClick={load}>다시 조회</button>
        </div>
      )}
      {result?.status === 'ready' && (
        <div className="mt-2 space-y-2">
          <p className="text-xs text-muted-foreground">B2B 연결 주문과 입금 전 7일 이내 이름·금액이 일치하는 무통장 주문</p>
          {!result.orders.length && <p className="text-sm">조건에 맞는 주문이 없습니다.</p>}
          {result.truncated && <p className="text-sm">주문 후보가 10건을 초과합니다. 표시된 주문과 입금 정보를 대조해 주세요.</p>}
          {result.orders.map((order) => {
            const customer = findCustomer(order, customers)
            return (
              <div key={order.orderNo} className="space-y-1 rounded-md border bg-background p-3 text-sm">
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  <strong>{order.orderNo}</strong>
                  <span>{money.format(order.amount)}</span>
                  <span>{dateTime.format(new Date(order.orderedAt))}</span>
                  {order.linked && <span className="text-muted-foreground">B2B 연결 주문</span>}
                </div>
                <p>{[order.company, order.orderer].filter(Boolean).join(' · ') || '주문자 정보 없음'}</p>
                {order.items.length > 0 && <p className="text-muted-foreground">{order.items.map((item) =>
                  item.productName + ' × ' + item.quantity).join(', ')}{order.moreItems && ' 외'}</p>}
                <div className="flex flex-wrap items-center gap-2">
                  {customer ? (
                    <>
                      <span>SaaS 거래처 <strong>{customer.name}</strong>{customer.businessNo && ' · ' + customer.businessNo}{customer.dormant && ' · 휴면'}</span>
                      {customer.dormant && onReactivate && (
                        <button type="button" className={button + ' disabled:opacity-50'} disabled={Boolean(reactivating)}
                          onClick={() => void reactivate(customer.id)}>
                          {reactivating === customer.id ? '해제 중…' : '휴면 해제'}
                        </button>
                      )}
                      {reactivateFeedback?.customerId === customer.id && (
                        reactivateFeedback.success
                          ? <span role="status" className="text-muted-foreground">휴면 상태를 해제했습니다.</span>
                          : <span role="alert" className="text-destructive">휴면을 해제하지 못했습니다. 다시 시도해 주세요.</span>
                      )}
                      {onConfirm && !customer.dormant && (
                        <button type="button" className={button} onClick={() => onConfirm(customer.id, order.orderNo)}>
                          이 거래처로 매칭
                        </button>
                      )}
                    </>
                  ) : <span className="text-muted-foreground">SaaS 거래처 직접 확인 필요</span>}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </details>
  )
}
