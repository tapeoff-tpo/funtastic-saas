import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  getWorkspaceUserId: vi.fn(),
  getUserMenuAccess: vi.fn(),
  getCsTickets: vi.fn(),
  routerRefresh: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  useRouter: () => ({ refresh: mocks.routerRefresh, push: vi.fn() }),
}))
vi.mock('@/lib/auth/current-user', () => ({
  getCurrentUser: mocks.getCurrentUser,
}))
vi.mock('@/lib/admin-accounts/queries', () => ({
  getWorkspaceUserId: mocks.getWorkspaceUserId,
}))
vi.mock('@/lib/auth/menu-access', () => ({
  getUserMenuAccess: mocks.getUserMenuAccess,
}))
vi.mock('@/lib/cs/queries', () => ({
  getCsTickets: mocks.getCsTickets,
}))
vi.mock('@/components/shipping/warehouse-return-inspection-panel', () => ({
  WarehouseReturnInspectionBar: () => <div data-testid="warehouse-inspection-bar-mock" />,
}))

import CsPage from './page'
import { ClaimInspectionPanel } from '@/components/cs/claim-inspection-panel'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getCurrentUser.mockResolvedValue({
    id: '00000000-0000-4000-8000-000000000010',
    mustChangePassword: false,
  })
  mocks.getWorkspaceUserId.mockResolvedValue('00000000-0000-4000-8000-000000000001')
  mocks.getUserMenuAccess.mockResolvedValue({
    superAdmin: true,
    allowedMenus: null,
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('/cs separation and inspection UI gate', () => {
  it('forces source="claim" on /cs even if query params pass source=all or source=inquiry, excluding general inquiries', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          claimId: 'claim-orderless-1',
          orderId: null,
          claimType: 'return',
          claimStatus: 'processing',
          inspection: null,
          returnableItems: [],
          warehouseZones: ['1창고'],
        }),
      }),
    )

    mocks.getCsTickets.mockResolvedValue({
      tickets: [
        {
          id: 'claim-orderless-1',
          source: 'claim',
          workstream: 'logistics',
          title: '반품 요청',
          description: '거울 기스 확인 요청',
          answerText: null,
          answeredAt: null,
          status: 'processing',
          statusLabel: '진행중',
          type: 'return',
          typeLabel: '반품',
          marketplaceId: 'funtastic-b2b',
          marketplaceName: '펀타스틱B2B',
          marketplaceReferenceId: 'return:1',
          orderId: null,
          internalNo: null,
          marketplaceOrderId: 'ORD-20261222-0125',
          buyerName: '에브리홈',
          recipientName: null,
          productName: '리덴 벽걸이 원형 거울',
          optionName: '우드',
          requestedAt: new Date('2026-12-29T01:00:00Z'),
          updatedAt: new Date('2026-12-29T01:00:00Z'),
          needsLogistics: true,
          needsMarketplaceReply: true,
          inspection: null,
        },
      ],
      stats: { total: 1, open: 1, logistics: 1, marketplaceReply: 1, completed: 0 },
      total: 1,
      marketplaces: [{ value: 'funtastic-b2b', label: '펀타스틱B2B' }],
    })

    const element = await CsPage({
      searchParams: Promise.resolve({ source: 'inquiry' }),
    })
    render(element)

    expect(mocks.getCsTickets).toHaveBeenCalledWith(
      '00000000-0000-4000-8000-000000000001',
      expect.objectContaining({ source: 'claim' }),
    )
    expect(screen.getByText('상품검수 / CS (교환·반품 전용)')).toBeInTheDocument()
    expect(screen.getAllByText('원주문 미연동').length).toBeGreaterThan(0)
    expect(screen.getByRole('link', { name: /클레임 관리 전체보기/ })).toHaveAttribute(
      'href',
      '/orders/claims',
    )
    expect(screen.getByRole('link', { name: /일반 문의/ })).toHaveAttribute('href', '/cs/inquiries')
  })

  it('disables 최종 완료 until inspection is saved and unlocks it after saving structured inspection', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            success: true,
            claimId: 'claim-1',
            claimStatus: 'processing',
            inventoryReflectedNow: false,
            inventoryAlreadyReflected: false,
            orderlessNotice: null,
            inspection: {
              status: 'done',
              verdict: 'damaged',
              faultParty: 'carrier',
              memo: '모서리 파손 확인',
              photos: ['https://cdn.example.com/photo-1.jpg'],
              inventoryAction: 'no_inventory',
              inventoryReflectedAt: null,
              inventoryReflectionSummary: null,
              inspectedAt: '2026-12-30T03:00:00.000Z',
              inspectedBy: 'actor-1',
            },
          }),
        }
      }
      return {
        ok: true,
        json: async () => ({
          claimId: 'claim-1',
          orderId: null,
          claimType: 'return',
          claimStatus: 'requested',
          inspection: null,
          returnableItems: [],
          warehouseZones: ['1창고'],
        }),
      }
    })
    vi.stubGlobal('fetch', fetchMock)

    render(
      <ClaimInspectionPanel
        claimId="claim-1"
        claimType="return"
        claimStatus="requested"
        orderId={null}
        initialInspection={null}
      />,
    )

    const completeBtn = screen.getByRole('button', { name: /최종 완료/ })
    expect(completeBtn).toBeDisabled()

    // Rejects base64 URL client-side
    const urlInput = screen.getByPlaceholderText('https://... 검수 사진 URL 입력')
    fireEvent.change(urlInput, { target: { value: 'data:image/png;base64,AAAA' } })
    fireEvent.click(screen.getByRole('button', { name: /추가/ }))
    expect(screen.getByText(/허용되지 않는 이미지 URL 스킴/)).toBeInTheDocument()

    // Accepts valid https URL
    fireEvent.change(urlInput, { target: { value: 'https://cdn.example.com/photo-1.jpg' } })
    fireEvent.click(screen.getByRole('button', { name: /추가/ }))

    fireEvent.change(screen.getByLabelText('검수 판정'), { target: { value: 'damaged' } })
    fireEvent.change(screen.getByLabelText('귀책 구분'), { target: { value: 'carrier' } })
    fireEvent.change(screen.getByLabelText('검수 메모'), { target: { value: '모서리 파손 확인' } })

    fireEvent.click(screen.getByRole('button', { name: '물류 검수 완료 저장' }))

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /최종 완료/ })).not.toBeDisabled()
    })
    expect(screen.getByText(/물류 상품검수 결과가 저장되었습니다/)).toBeInTheDocument()
  })

  it('supports direct reship deduction on orderless claims and locks into read-only completed badge after save', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        const payload = JSON.parse(String(init.body)) as {
          reshipDeduction?: {
            enabled: boolean
            warehouseZone: string
            trackingNumber: string | null
            items: Array<{ sku: string; quantity: number }>
          }
        }
        return {
          ok: true,
          json: async () => ({
            success: true,
            claimId: 'claim-orderless-reship',
            claimStatus: 'processing',
            inventoryReflectedNow: false,
            inventoryAlreadyReflected: false,
            reshipDeductedNow: true,
            reshipAlreadyDeducted: false,
            orderlessNotice: null,
            inspection: {
              status: 'done',
              verdict: 'defective',
              faultParty: 'seller',
              memo: '무상 재발송 완료',
              photos: [],
              inventoryAction: 'no_inventory',
              inventoryReflectedAt: null,
              inventoryReflectionSummary: null,
              reshipDeduction: {
                deductedAt: '2026-12-30T04:00:00.000Z',
                deductedBy: 'actor-1',
                warehouseId: payload.reshipDeduction?.warehouseZone ?? '1창고',
                warehouseName: payload.reshipDeduction?.warehouseZone ?? '1창고',
                items: payload.reshipDeduction?.items ?? [],
                trackingNumber: payload.reshipDeduction?.trackingNumber ?? null,
                source: 'cs_direct_reship',
              },
              inspectedAt: '2026-12-30T04:00:00.000Z',
              inspectedBy: 'actor-1',
            },
          }),
        }
      }
      return {
        ok: true,
        json: async () => ({
          claimId: 'claim-orderless-reship',
          orderId: null,
          claimType: 'exchange',
          claimStatus: 'requested',
          inspection: null,
          returnableItems: [],
          warehouseZones: ['1창고', '2창고'],
        }),
      }
    })
    vi.stubGlobal('fetch', fetchMock)

    render(
      <ClaimInspectionPanel
        claimId="claim-orderless-reship"
        claimType="exchange"
        claimStatus="requested"
        orderId={null}
        initialInspection={null}
      />,
    )

    fireEvent.click(screen.getByLabelText('직접 재발송 출고 차감 적용'))
    expect((screen.getByLabelText('재발송 출고 창고') as HTMLSelectElement).value).toBe('1창고')

    fireEvent.change(screen.getByLabelText('재발송 송장번호'), { target: { value: '6985-1561-2840' } })
    fireEvent.change(screen.getByLabelText('재발송 SKU 입력'), { target: { value: 'SKU-MIRROR-1' } })
    fireEvent.change(screen.getByLabelText('재발송 추가 수량'), { target: { value: '2' } })
    const addButtons = screen.getAllByRole('button', { name: /추가/ })
    fireEvent.click(addButtons[addButtons.length - 1])

    fireEvent.click(screen.getByRole('button', { name: '물류 검수 완료 저장' }))

    await waitFor(() => {
      expect(screen.getByText('재발송 출고 차감 완료(1회 제한·중복 방지됨)')).toBeInTheDocument()
    })
    expect(screen.getByText(/6985-1561-2840/)).toBeInTheDocument()
    expect(screen.queryByLabelText('직접 재발송 출고 차감 적용')).toBeNull()

    const postCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(postCall).toBeDefined()
    const sentBody = JSON.parse(String(postCall![1]?.body))
    expect(sentBody.reshipDeduction).toEqual({
      enabled: true,
      warehouseZone: '1창고',
      trackingNumber: '6985-1561-2840',
      items: [{ sku: 'SKU-MIRROR-1', quantity: 2 }],
    })
  })
})
