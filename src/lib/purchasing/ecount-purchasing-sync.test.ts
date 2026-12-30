import ExcelJS from 'exceljs'
import { describe, expect, it, vi } from 'vitest'
import {
  applyBulkPaymentOverride,
  applyManualUrgencyOverride,
  applyPurchasePriceComparison,
  classifyEcountPurchasingUpload,
  collectBulkPaymentOverrides,
  collectManualUrgencyOverrides,
  collectPurchasePriceComparisons,
  excludeSaasChinaProtectedSnapshotItems,
  getEcountChinaInventorySnapshotDate,
  getEcountPurchasingRefreshScope,
  getPurchaseHistoryBridgeKey,
  getPurchaseHistoryBridgeKeysAfterChinaInventorySnapshot,
  getSaasChinaProtectedPurchaseKeys,
  parseEcountPurchasingSnapshot,
  resolveChinaInventorySnapshotAsOfDate,
  syncEcountPurchasingSnapshot,
  type EcountPurchasingUpload,
} from './ecount-purchasing-sync'

it('preserves either manual priority on a refreshed request with the same purchase identity', () => {
  const stored = { status: 'purchased' as const, sku: 'SKU-A', purchaseManagementCode: 'PM-001', rawData: { manualUrgent: true } }
  const urgent = collectManualUrgencyOverrides([stored])
  const next = { ...stored, userId: 'owner', rowNumber: 1, productName: '상품', rawData: { source: 'refreshed' } }
  expect(applyManualUrgencyOverride(next, urgent).rawData).toEqual({ source: 'refreshed', manualUrgent: true })
  expect(applyManualUrgencyOverride({ ...next, sku: 'SKU-B' }, urgent).rawData).toEqual(next.rawData)
  expect(applyManualUrgencyOverride({ ...next, status: 'purchase_completed' }, urgent).rawData).toEqual(next.rawData)
  expect(applyManualUrgencyOverride(next, collectManualUrgencyOverrides([{ ...stored, rawData: { manualUrgent: false } }])).rawData)
    .toEqual({ source: 'refreshed', manualUrgent: false })
  expect(applyManualUrgencyOverride(next, collectManualUrgencyOverrides([{ ...stored, rawData: {} }])).rawData)
    .toEqual(next.rawData)
})

it('preserves price comparisons across a refresh without crossing management codes on the same supplier order', () => {
  const comparison = { baselineUnitPriceCny: 10, actualUnitPriceCny: 11, actualShippingCny: 0 }
  const supplierOrderNumber = '3316362603001063953'
  const stored = { sku: 'SKU-A', purchaseManagementCode: 'PM-001', supplierOrderNumber, rawData: { purchasePriceComparison: comparison } }
  const overrides = collectPurchasePriceComparisons([stored])
  const next = { userId: 'owner', rowNumber: 1, sku: 'SKU-A', productName: '상품', supplierOrderNumber, rawData: { source: 'refreshed' } }
  expect(applyPurchasePriceComparison({ ...next, purchaseManagementCode: 'PM-001' }, overrides).rawData)
    .toEqual({ source: 'refreshed', purchasePriceComparison: comparison })
  expect(applyPurchasePriceComparison({ ...next, purchaseManagementCode: 'PM-002' }, overrides).rawData).toEqual(next.rawData)
  expect(applyPurchasePriceComparison(next, overrides).rawData).toEqual(next.rawData)
  expect(applyPurchasePriceComparison(next, collectPurchasePriceComparisons([{ ...stored, purchaseManagementCode: null }])).rawData)
    .toEqual({ source: 'refreshed', purchasePriceComparison: comparison })
})

it('preserves inspected purchases and suppresses only the same management code and SKU in refreshed snapshots', () => {
  const keys = getSaasChinaProtectedPurchaseKeys([{ sku: 'SKU-A', purchaseManagementCode: 'PM-001', rawData: {}, purchaseInspection: { version: 1 } }])
  const candidates = [{ sku: 'SKU-A', purchaseManagementCode: 'PM-001' }, { sku: 'SKU-A', purchaseManagementCode: 'PM-002' }]
  expect(excludeSaasChinaProtectedSnapshotItems(candidates, keys)).toEqual([candidates[1]])
})

describe('bulk payment override persistence', () => {
  it('carries a manual bulk-payment marker across an Ecount stage replacement', () => {
    const overrides = collectBulkPaymentOverrides([{
      sku: '112194-0001',
      purchaseManagementCode: '20260819-110151-87',
      supplierOrderNumber: null,
      bulkPaymentPending: true,
      bulkPaymentDueDate: '2026-10-15',
      bulkPaymentDepositCny: '350.5',
      bulkPaymentDepositKrw: 73_600,
      bulkPaymentDepositPaidAt: '2026-09-15',
      bulkPaymentDepositMemo: '30% 선금 지급',
    }])
    const next = applyBulkPaymentOverride({
      userId: 'workspace-user',
      rowNumber: 1,
      status: 'purchase_completed',
      sku: '112194-0001',
      productName: '히카리 슬림형 쌀통',
      requestedQuantity: 100,
      purchaseManagementCode: '20260819-110151-87',
      supplierOrderNumber: '3316362603001063953',
    }, overrides)

    expect(next.bulkPaymentPending).toBe(true)
    expect(next.bulkPaymentDueDate).toBe('2026-10-15')
    expect(next.bulkPaymentDepositCny).toBe('350.5')
    expect(next.bulkPaymentDepositKrw).toBe('73600')
    expect(next.bulkPaymentDepositPaidAt).toBe('2026-09-15')
    expect(next.bulkPaymentDepositMemo).toBe('30% 선금 지급')
  })

  it('does not carry ordinary payment rows into the bulk-payment list', () => {
    const overrides = collectBulkPaymentOverrides([{
      sku: '112194-0001',
      purchaseManagementCode: '20260819-110151-87',
      supplierOrderNumber: '3316362603001063953',
      bulkPaymentPending: false,
      bulkPaymentDueDate: null,
    }])
    const next = applyBulkPaymentOverride({
      userId: 'workspace-user',
      rowNumber: 1,
      status: 'china_arrived',
      sku: '112194-0001',
      productName: '히카리 슬림형 쌀통',
      requestedQuantity: 100,
      purchaseManagementCode: '20260819-110151-87',
      supplierOrderNumber: '3316362603001063953',
    }, overrides)

    expect(next.bulkPaymentPending).toBeUndefined()
    expect(next.bulkPaymentDueDate).toBeUndefined()
  })

  it('carries a manually completed bulk payment across an Ecount stage replacement', () => {
    const paidAt = new Date('2026-09-18T08:30:00.000Z')
    const overrides = collectBulkPaymentOverrides([{
      sku: '112194-0001',
      purchaseManagementCode: '20260819-110151-87',
      supplierOrderNumber: null,
      paymentStatus: 'paid',
      paymentPaidAt: paidAt,
      bulkPaymentPending: false,
      bulkPaymentDueDate: null,
    }])
    const next = applyBulkPaymentOverride({
      userId: 'workspace-user',
      rowNumber: 1,
      status: 'china_arrived',
      sku: '112194-0001',
      productName: '히카리 슬림형 쌀통',
      requestedQuantity: 100,
      purchaseManagementCode: '20260819-110151-87',
      supplierOrderNumber: '3316362603001063953',
    }, overrides)

    expect(next.paymentStatus).toBe('paid')
    expect(next.paymentPaidAt).toEqual(paidAt)
    expect(next.bulkPaymentPending).toBeUndefined()
  })
})

describe('SaaS China raw snapshot safeguard', () => {
  it('keeps only the same management-code and SKU snapshot line from duplicating a protected row', () => {
    const protectedPurchaseKeys = getSaasChinaProtectedPurchaseKeys([
      {
        sku: '100001-0001',
        purchaseManagementCode: 'P-SAA-1',
        rawData: { saasChinaMode: true },
      },
      {
        sku: '100001-0001',
        purchaseManagementCode: 'P-NOT-BOOLEAN',
        rawData: { saasChinaMode: 'true' },
      },
      {
        sku: '100001-0001',
        purchaseManagementCode: null,
        rawData: { saasChinaMode: true },
      },
    ])

    expect([...protectedPurchaseKeys]).toEqual(['P-SAA-1::100001-0001'])

    const insertableRows = excludeSaasChinaProtectedSnapshotItems([
      { label: 'same purchase', sku: '100001-0001', purchaseManagementCode: 'P-SAA-1' },
      { label: 'different SKU', sku: '100002-0001', purchaseManagementCode: 'P-SAA-1' },
      { label: 'different management code', sku: '100001-0001', purchaseManagementCode: 'P-SAA-2' },
      { label: 'unknown management code', sku: '100001-0001', purchaseManagementCode: null },
    ], protectedPurchaseKeys)

    expect(insertableRows.map((row) => row.label)).toEqual([
      'different SKU',
      'different management code',
      'unknown management code',
    ])
  })
})

describe('getEcountPurchasingRefreshScope', () => {
  it('rebuilds every linked purchase stage when one purchase file changes', () => {
    const planScope = getEcountPurchasingRefreshScope(['purchasePlan'])
    expect(planScope.refreshPurchasePipeline).toBe(true)
    expect(planScope.refreshOutbound).toBe(false)
    expect(planScope.sourcesToReplace).toEqual(expect.arrayContaining([
      'ecount_purchasing_snapshot_request',
      'ecount_purchasing_snapshot_request_completed',
      'ecount_purchasing_snapshot_plan_purchase_completed',
      'ecount_purchasing_snapshot_purchase_completed',
    ]))

    const historyScope = getEcountPurchasingRefreshScope(['purchaseHistory'])
    expect(historyScope.refreshPurchasePipeline).toBe(true)
    expect(historyScope.refreshOutbound).toBe(true)
    expect(historyScope.sourcesToReplace).toContain('ecount_purchasing_snapshot_china_arrived')
  })

  it('rebuilds order-level China arrivals from purchase history on an inventory refresh', () => {
    const scope = getEcountPurchasingRefreshScope(['chinaInventory'])
    expect(scope.refreshPurchasePipeline).toBe(false)
    expect(scope.refreshOutbound).toBe(false)
    expect(scope.sourcesToReplace).toEqual([
      'ecount_purchasing_snapshot_china_arrived',
      'ecount_purchasing_snapshot_purchase_completed',
    ])
  })

  it('rebuilds only the temporary purchase-history bridge with an outbound update', () => {
    const scope = getEcountPurchasingRefreshScope(['chinaOutbound'])
    expect(scope.refreshPurchasePipeline).toBe(false)
    expect(scope.refreshOutbound).toBe(true)
    expect(scope.sourcesToReplace).toEqual(expect.arrayContaining([
      'ecount_purchasing_snapshot_purchase_completed',
      'ecount_purchasing_snapshot_china_arrived',
      'ecount_purchasing_snapshot_outbound',
      'ecount_purchasing_snapshot_outbound_completed',
    ]))
  })
})

describe('parseEcountPurchasingSnapshot', () => {
  it('retains the selected source warehouse through request, completed request, plan, and arrival stages', async () => {
    const files = await Promise.all([
      makeUpload('purchase-request.xlsx', [
        '일자-No.', '품목코드', '창고명', '품목명', '규격', '구매수량(EA)', '중국창고 도착요청일', '구입관리코드', '현재상태', '진행상태', '사전포장여부코드',
      ], [
        ['20261110-1', '100001-0001', '  남부 임시창고  ', '요청 상품', '기본', 10, '', 'P-REQUEST', '발주요청', '진행중'],
        ['20261110-2', '100002-0001', '중국창고', '완료 요청 상품', '기본', 10, '', 'P-COMPLETED', '발주요청', '완료'],
        ['20261110-3', '100003-0001', '쿠팡창고', '원본 창고 상속', '기본', 10, '', 'P-FALLBACK', '발주요청', '진행중'],
        ['20261110-4', '100004-0001', '중국창고', '계획 창고 우선', '기본', 10, '', 'P-OWN', '발주요청', '진행중'],
      ]),
      makeUpload('purchase-plan.xlsx', [
        '일자-No.', '입고창고명', '품목코드', '품목명', '규격', '실 구매 수량(C)', '주문서번호 (C)', '구매진행여부 (C)', '구입관리코드', '현재상태',
      ], [
        ['20261111-1', '', '100003-0001', '원본 창고 상속', '기본', 10, '3317159640039018761', '개인', 'P-FALLBACK', '발주계획'],
        ['20261111-2', '  대량창고 ', '100004-0001', '계획 창고 우선', '기본', 10, '3317159640039018762', '개인', 'P-OWN', '발주계획'],
      ]),
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '창고명', '품목명', '규격', '발주계획일자', '구매수량(EA)', '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20261112-1', '100005-0001', ' China WH 2 ', '도착 상품', '기본', '2026-11-11', 5, '', 'PO-1', 'P-HISTORY', '확인', '3317159640039018763'],
      ]),
    ])
    const snapshot = await parseEcountPurchasingSnapshot({
      files, domesticInventoryReflectedThrough: '2026-11-01', asOfDate: '2026-11-13', allowMissingReports: true,
    })
    expect(snapshot.activeRequests).toEqual([expect.objectContaining({ purchaseManagementCode: 'P-REQUEST', inboundWarehouseCode: '남부 임시창고' })])
    expect(snapshot.purchaseCompleted).toEqual(expect.arrayContaining([
      expect.objectContaining({ purchaseManagementCode: 'P-COMPLETED', inboundWarehouseCode: '중국창고' }),
      expect.objectContaining({ purchaseManagementCode: 'P-FALLBACK', inboundWarehouseCode: '쿠팡창고', purchaseMethod: '개인' }),
      expect.objectContaining({ purchaseManagementCode: 'P-OWN', inboundWarehouseCode: '대량창고', purchaseMethod: '개인' }),
    ]))
    expect(snapshot.chinaArrived).toEqual([expect.objectContaining({ purchaseManagementCode: 'P-HISTORY', inboundWarehouseCode: 'China WH 2' })])
    const inserted = await syncWarehouseFixture(snapshot)
    expect(inserted).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'purchased', purchaseManagementCode: 'P-REQUEST', inboundWarehouseCode: '남부 임시창고' }),
      expect.objectContaining({ status: 'purchase_completed', purchaseManagementCode: 'P-COMPLETED', inboundWarehouseCode: '중국창고' }),
      expect.objectContaining({ status: 'purchase_completed', purchaseManagementCode: 'P-FALLBACK', inboundWarehouseCode: '쿠팡창고' }),
      expect.objectContaining({ status: 'purchase_completed', purchaseManagementCode: 'P-OWN', inboundWarehouseCode: '대량창고' }),
      expect.objectContaining({ status: 'china_arrived', purchaseManagementCode: 'P-HISTORY', inboundWarehouseCode: 'China WH 2' }),
    ]))
    for (const entry of inserted) {
      expect(entry.rawData).not.toHaveProperty('arrivalWarehouseCode')
      expect(entry.rawData).not.toHaveProperty('saasChinaMode')
      expect(entry).not.toHaveProperty('purchaseInspection')
      expect(entry).not.toHaveProperty('trackingNumber')
    }
    const protectedRefresh = await syncWarehouseFixture(snapshot, [{
      sku: '100004-0001', purchaseManagementCode: 'P-OWN',
      rawData: { arrivalWarehouseCode: '중국창고', saasChinaMode: true }, purchaseInspection: { version: 1 },
    }])
    expect(protectedRefresh).not.toContainEqual(expect.objectContaining({ purchaseManagementCode: 'P-OWN' }))
    expect(protectedRefresh).toContainEqual(expect.objectContaining({ purchaseManagementCode: 'P-FALLBACK', inboundWarehouseCode: '쿠팡창고' }))

    for (const [counted, remaining, shouldMove] of [[null, 3, true], [5, 3, true], [4, 3, false], [5, 0, true], [4, 0, false]] as const) {
      const updated: Array<Record<string, unknown>> = []
      const result = await syncWarehouseFixture({
        ...snapshot,
        chinaArrived: remaining > 0
          ? snapshot.chinaArrived.map((item) => ({ ...item, quantity: remaining }))
          : [],
      }, [{
        id: 'existing-row', status: 'inspecting', sku: '100005-0001', purchaseManagementCode: 'P-HISTORY',
        rawData: { prior: 'preserved' },
        purchaseInspection: {
          expectedQuantity: 5,
          parcels: [{ trackingNumber: 'tracking', boxes: [{ quantity: counted }] }],
        },
      }], updated)
      expect(result).not.toContainEqual(expect.objectContaining({ purchaseManagementCode: 'P-HISTORY' }))
      expect(updated).toHaveLength(1)
      expect(updated[0]).not.toHaveProperty('purchaseInspection')
      expect(updated[0]).not.toHaveProperty('trackingNumber')
      if (shouldMove) {
        expect(updated[0]).toMatchObject({
          status: 'china_arrived', chinaReceivedQuantity: remaining,
          rawData: { prior: 'preserved', ecountInspectionConfirmedQuantity: 5 },
        })
      } else {
        expect(updated[0]).not.toHaveProperty('status')
        expect(updated[0]).toMatchObject({ rawData: { prior: 'preserved', ecountInspectionMismatchQuantity: 5 } })
      }
    }
  })

  it('does not guess a plan warehouse from ambiguous requests for the same management code and SKU', async () => {
    const files = await Promise.all([
      makeUpload('purchase-request.xlsx', [
        '일자-No.', '품목코드', '창고명', '품목명', '규격', '구매수량(EA)', '중국창고 도착요청일', '구입관리코드', '현재상태', '진행상태', '사전포장여부코드',
      ], [
        ['20261110-1', '100001-0001', '중국창고', '상품', '기본', 5, '', 'P-AMBIGUOUS', '발주요청', '진행중'],
        ['20261110-2', '100001-0001', '쿠팡창고', '상품', '기본', 5, '', 'P-AMBIGUOUS', '발주요청', '진행중'],
      ]),
      makeUpload('purchase-plan.xlsx', [
        '일자-No.', '입고창고명', '품목코드', '품목명', '규격', '실 구매 수량(C)', '주문서번호 (C)', '구매진행여부 (C)', '구입관리코드', '현재상태',
      ], [
        ['20261111-1', '', '100001-0001', '상품', '기본', 10, '3317159640039018761', '개인', 'P-AMBIGUOUS', '발주계획'],
      ]),
    ])
    const snapshot = await parseEcountPurchasingSnapshot({
      files, domesticInventoryReflectedThrough: '2026-11-01', asOfDate: '2026-11-13', allowMissingReports: true,
    })
    expect(snapshot.purchaseCompleted).toEqual([expect.objectContaining({ purchaseManagementCode: 'P-AMBIGUOUS', inboundWarehouseCode: null })])
  })

  it('keeps the printed China-inventory date ahead of a later upload timestamp', () => {
    expect(resolveChinaInventorySnapshotAsOfDate('2026-09-07', '2026-09-10')).toBe('2026-09-07')
    expect(resolveChinaInventorySnapshotAsOfDate(null, '2026-09-10')).toBe('2026-09-10')
  })

  it('uses the printed China-inventory snapshot date to restore newer stored purchase history', async () => {
    const chinaInventory = await makeUpload(
      'ESZ018R.xlsx',
      ['품목코드', '품목명', '규격', '품목구분', '합계', '중국창고'],
      [],
      '회사명 : 테이포프 / 20260826',
    )
    const snapshotDate = await getEcountChinaInventorySnapshotDate(chinaInventory)
    const keys = getPurchaseHistoryBridgeKeysAfterChinaInventorySnapshot([
      {
        '일자-No.': '20260826-9',
        '품목코드': '112194-0001',
        '규격': '화이트',
        '발주서-no': '20260822-4',
        '구입관리코드': '20260819-110151-87',
        '진행상태': '확인',
        '주문서번호 (C)': '3316362603001063952',
      },
      {
        '일자-No.': '20260827-2',
        '품목코드': '112194-0001',
        '규격': '화이트',
        '발주서-no': '20260822-5',
        '구입관리코드': '20260819-110151-88',
        '진행상태': '확인',
        '주문서번호 (C)': '3316362603001063953',
      },
    ], snapshotDate)
    const parsedSnapshot = await parseEcountPurchasingSnapshot({
      files: [chinaInventory],
      domesticInventoryReflectedThrough: '2026-08-31',
      asOfDate: '2026-08-31',
      allowMissingReports: true,
    })

    expect(snapshotDate).toBe('2026-08-26')
    expect(parsedSnapshot.chinaInventorySnapshotAsOfDate).toBe('2026-08-26')
    expect(keys).toEqual([getPurchaseHistoryBridgeKey({
      sourceDateNo: '20260827-2',
      sku: '112194-0001',
      optionName: '화이트',
      purchaseManagementCode: '20260819-110151-88',
      purchaseOrderNumber: '20260822-5',
      supplierOrderNumber: '3316362603001063953',
    })])
  })

  it('parses a single report for a partial update without inventing other stages', async () => {
    const chinaInventory = await makeUpload('중국재고만.xlsx', [
      '품목코드', '품목명', '규격', '품목구분', '합계', '중국창고',
    ], [
      ['100001-0001', '부분 갱신 상품', '블루', '상품', 42, 42],
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files: [chinaInventory],
      domesticInventoryReflectedThrough: '2026-08-24',
      asOfDate: '2026-08-24',
      allowMissingReports: true,
    })

    expect(snapshot.chinaInventory).toEqual([
      expect.objectContaining({ sku: '100001-0001', quantity: 42 }),
    ])
    expect(snapshot.activeRequests).toEqual([])
    expect(snapshot.purchaseCompleted).toEqual([])
    expect(snapshot.chinaArrived).toEqual([])
    expect(snapshot.outboundPending).toEqual([])
  })

  it('uses the warehouse total when the China-inventory total cell is blank', async () => {
    const chinaInventory = await makeUpload('중국재고_창고합계.xlsx', [
      '품목코드', '품목명', '규격', '품목구분', '합계', '대량창고', '중국창고',
    ], [
      ['100001-0001', '창고 합계 상품', '블랙', '상품', '', 12, 30],
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files: [chinaInventory],
      domesticInventoryReflectedThrough: '2026-08-24',
      asOfDate: '2026-08-24',
      allowMissingReports: true,
    })

    expect(snapshot.chinaInventory).toEqual([
      expect.objectContaining({
        sku: '100001-0001',
        quantity: 42,
        warehouseQuantities: { 대량창고: 12, 중국창고: 30 },
      }),
    ])
  })

  it('recognizes the current Ecount purchase-plan query layout and reads its aliases', async () => {
    const plan = await makeUpload('ESG002M.xlsx', [
      '일자-No.', '제품특이사항', '식품용 대상여부', '구입관리코드', '품목코드', '품목명', '옵션명', '수량',
      '중국창고 도착요청일', '등급(매출기여도/재고회전률/마진률)', '일 평균 주문량', '박스(定制盒子是否需要)',
      '설명서(韩语说明书是否需要)', '판매자 강조사항 (卖家提醒内容)', '주문서번호', '판매자 출고예정일',
      '구매진행여부', '담당자명', '용도', '비고(실 필요수량)', 'URL', '종결여부', '진행상태', '발주요청일자no',
    ], [[
      '20260902 -16', '', '', 'P-QUERY', '100001-0001', '조회 상품', '블랙', 20,
      '2026-09-09', '', '', '', '', '', '3316379631024009579', '',
      '개인', '', '', '', '', '', '조회', '20260902 -1',
    ]])

    await expect(classifyEcountPurchasingUpload(plan)).resolves.toEqual({
      kind: 'purchasePlan',
      fileName: 'ESG002M.xlsx',
    })

    const snapshot = await parseEcountPurchasingSnapshot({
      files: [plan],
      domesticInventoryReflectedThrough: '2026-09-02',
      asOfDate: '2026-09-02',
      allowMissingReports: true,
    })

    expect(snapshot.purchaseCompleted).toEqual([
      expect.objectContaining({
        source: 'ecount_purchasing_snapshot_plan_purchase_completed',
        sku: '100001-0001',
        optionName: '블랙',
        quantity: 20,
        purchaseManagementCode: 'P-QUERY',
        supplierOrderNumber: '3316379631024009579',
        purchaseMethod: '개인',
      }),
    ])
  })

  it('excludes terminated rows from the purchase-plan query even when their management code and SKU repeat', async () => {
    const plan = await makeUpload('ESG002M.xlsx', [
      '일자-No.', '구입관리코드', '품목코드', '품목명', '옵션명', '수량',
      '주문서번호', '구매진행여부', '종결여부', '진행상태', '발주요청일자no',
    ], [
      ['20260304 -38', 'P-CLOSED', '111693-0001', '종결 상품', '베이지', 4, '', '핀둬둬', '종결', '조회', '20260304 -4'],
      ['20260304 -36', 'P-CLOSED', '111693-0001', '종결 상품', '베이지', 10, '', '핀둬둬', '취소', '조회', '20260304 -2'],
      ['20260904 -1', 'P-ACTIVE', '100001-0001', '진행 상품', '블랙', 20, '3316379631024009579', '개인', '', '조회', '20260904 -1'],
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files: [plan],
      domesticInventoryReflectedThrough: '2026-09-04',
      asOfDate: '2026-09-04',
      allowMissingReports: true,
    })

    expect(snapshot.purchaseCompleted).toEqual([
      expect.objectContaining({
        purchaseManagementCode: 'P-ACTIVE',
        sku: '100001-0001',
        quantity: 20,
      }),
    ])
  })

  it('maps Ecount raw rows to the current purchasing stages from row 2 headers', async () => {
    const files = await Promise.all([
      makeUpload('발주 요청 현황.xlsx', [
        '일자-No.', '품목코드', '창고명', '품목명', '규격', '사전포장여부코드',
        '구매수량(EA)', '중국창고 도착요청일', '구입관리코드', '현재상태', '진행상태', '사원(담당)명',
      ], [
        ['20260715-001', '100001-0001', '중국창고', '테스트 상품', '블루', 'N', 10, '2026-07-30', 'P-001', '발주요청', '진행중', '담당자'],
        ['20260715-002', '100002-0001', '중국창고', '완료 상품', '레드', 'N', 30, '2026-07-30', 'P-002', '발주요청', '완료', '담당자'],
        ['20260610-001', '100003-0001', '중국창고', '6월 완료 상품', '그린', 'N', 15, '2026-07-30', 'P-003', '발주요청', '완료', '담당자'],
        ['20260716-001', '100005-0001', '중국창고', '계획 누락 완료 상품', '화이트', 'N', 12, '', 'P-NOPLAN', '발주요청', '완료', '담당자'],
      ]),
      makeUpload('발주 계획 현황.xlsx', [
        '일자-No.', '입고창고명', '품목코드', '품목명', '규격', '실 구매 수량(C)',
        '주문서번호 (C)', '구매진행여부 (C)', '구입관리코드', '현재상태',
      ], [
        ['20260715-001', '중국창고', '100001-0001', '테스트 상품', '블루', 10, '123456789', '개인', 'P-001', '발주계획'],
        ['20260715-002', '중국창고', '100002-0001', '완료 상품', '레드', 30, '987654321', '개인', 'P-002', '발주계획'],
        ['20260610-001', '중국창고', '100003-0001', '6월 완료 상품', '그린', 15, '', '개인', 'P-003', '발주계획'],
      ]),
      makeUpload('구매 현황.xlsx', [
        '일자-No.', '품목코드', '창고명', '품목명', '규격', '발주계획일자', '구매수량(EA)', '중국창고 도착요청일',
        '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260715-001', '100001-0001', '중국창고', '테스트 상품', '블루', '2026-07-15', 10, '2026-07-30', 'PO-001', 'P-001', '확인', '123456789'],
        ['20260715-002', '109037-9998-package', '중국창고', '패키지 상품', '패키지', '2026-07-15', 20, '2026-07-12', 'PO-002', 'P-003', '확인', '123456789'],
        ['20260610-003', '100003-0001', '중국창고', '6월 완료 상품', '그린', '2026-06-10', 15, '2026-06-20', 'PO-003', 'P-003', '확인', ''],
        ['20260610-002', '100004-0001', '중국창고', '도착예정 상품', '옐로우', '2026-06-10', 25, '2026-07-30', 'PO-OLD', 'P-OLD', '확인', '998877665544'],
      ]),
      makeUpload('중국재고.xlsx', [
        '품목코드', '품목명', '규격', '품목구분', '합계', '부품관리', '브랜드', '중국창고',
      ], [
        ['00002', '부자재', '', '부자재', 4, 1, 0, 3],
        ['100001-0001', '테스트 상품', '블루', '상품', 50, 10, 10, 30],
        ['110115-package', '비정형 부자재', '패키지', '부자재', 7, 0, 7, 0],
      ]),
      makeUpload('중국 출고.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간', '주문서번호', '출고관리코드',
      ], [
        ['100001-0001', '20260713-001', '이미 입고된 상품', '블루', 10, '2026-07-13', '123456789', 'OUT-001'],
        ['109037-9998-package', '20260715-001', '입고예정 상품', '패키지', 20, '2026-07-15', '123456789', 'OUT-002'],
        ['100002-0001', '20260720-001', '주문번호 없는 상품', '레드', 5, '2026-07-20', '', 'OUT-003'],
        ['00002', '20260720-002', '부자재 출고', '', 4, '2026-07-20', '', 'OUT-004'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-07-13',
      asOfDate: '2026-07-21',
      purchasePlanConfirmedSince: '2026-07-01',
    })

    expect(snapshot.activeRequests).toEqual([])
    expect(snapshot.chinaInventory).toHaveLength(3)
    expect(snapshot.chinaInventory.map((item) => item.quantity)).toEqual([4, 50, 7])
    expect(snapshot.chinaInventory).toContainEqual(expect.objectContaining({
      sku: '100001-0001',
      warehouseQuantities: {
        부품관리: 10,
        브랜드: 10,
        중국창고: 30,
      },
    }))
    expect(snapshot.purchaseCompleted).toEqual(expect.arrayContaining([
      expect.objectContaining({
        source: 'ecount_purchasing_snapshot_plan_purchase_completed',
        sku: '100002-0001',
        quantity: 30,
        purchaseManagementCode: 'P-002',
        chinaArrivalRequestDate: '2026-07-30',
        supplierOrderNumber: '987654321',
      }),
      expect.objectContaining({
        source: 'ecount_purchasing_snapshot_request_completed',
        sku: '100005-0001',
        quantity: 12,
        purchaseManagementCode: 'P-NOPLAN',
      }),
    ]))
    expect(snapshot.purchaseCompleted).toHaveLength(2)
    expect(snapshot.outboundCompleted).toMatchObject([
      { sku: '100001-0001', quantity: 10, effectiveDate: '2026-07-13' },
      { sku: '109037-9998-package', quantity: 20, effectiveDate: '2026-07-15' },
      { sku: '100002-0001', quantity: 5, effectiveDate: '2026-07-20' },
    ])
    expect(snapshot.outboundPending).toEqual([])
    expect(snapshot.validation).toMatchObject({
      activeRequestsMatchedToPlan: 0,
      activeRequestsMatchedToPurchase: 0,
      outboundRowsWithSupplierOrder: 2,
      outboundRowsMatchedToPurchase: 2,
      outboundRowsWithoutReliableSupplierOrder: 1,
    })
    expect(snapshot.warnings.join(' ')).not.toContain('[object Object]')
  })

  it('consumes an accumulated pending request when Ecount reissues its dated management code as completed', async () => {
    const request = await makeUpload('purchase-request.xlsx', [
      '일자-No.', '품목코드', '품목명', '규격', '사전포장여부코드', '구매수량(EA)',
      '중국창고 도착요청일', '구입관리코드', '현재상태', '진행상태', '사원(담당)명',
    ], [
      ['20260923-112', '112187-0001', 'Fitple Lab 강도조절 악력기', '블랙', 'Y', 20, '20260928', '20260923-110151-131', '', '진행중', '오지은'],
      ['20260923-113', '112187-0001', 'Fitple Lab 강도조절 악력기', '블랙', 'Y', 10, '20260928', '20260923-110151-132', '', '진행중', '오지은'],
      ['20260928-107', '112187-0001', 'Fitple Lab 강도조절 악력기', '블랙', 'Y', 20, '20260928', '20260928-110151-131', '', '완료', '오지은'],
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files: [request],
      domesticInventoryReflectedThrough: '2026-09-28',
      asOfDate: '2026-10-15',
      allowMissingReports: true,
    })

    expect(snapshot.activeRequests).toEqual([
      expect.objectContaining({
        purchaseManagementCode: '20260923-110151-132',
        requestedQuantity: 10,
      }),
    ])
    expect(snapshot.purchaseCompleted).toEqual([
      expect.objectContaining({
        purchaseManagementCode: '20260928-110151-131',
        quantity: 20,
      }),
    ])
  })

  it('consumes a stale purchase-plan row when the completed code was reissued on a later date', async () => {
    const files = await Promise.all([
      makeUpload('purchase-plan.xlsx', [
        '일자-No.', '입고창고명', '품목코드', '품목명', '규격', '실 구매 수량(C)',
        '주문서번호 (C)', '구매진행여부 (C)', '구입관리코드', '현재상태',
      ], [
        ['20260923-23', '중국창고', '111199-0001', '텐드론 고압분사 워터건', '40B', 80, '', '', '20260923-110151-67', '발주계획'],
      ]),
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260930-8', '111199-0001', '텐드론 고압분사 워터건', '메탈블랙 세트', '', 80, '20260928', 'PO-NEW', '20260928-110151-67', '확인', '3316900405176018761'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-09-30',
      asOfDate: '2026-10-15',
      allowMissingReports: true,
    })

    expect(snapshot.purchaseCompleted).toEqual([])
    expect(snapshot.validation.planRowsSupersededByReissuedManagementCode).toBe(1)
    expect(snapshot.warnings.join(' ')).toContain('재발행')
  })

  it('keeps plan rows regardless of their arrival target date and preserves the source purchase date', async () => {
    const files = await Promise.all([
      makeUpload('purchase-request.xlsx', [
        '\uC77C\uC790-No.', '\uD488\uBAA9\uCF54\uB4DC', '\uD488\uBAA9\uBA85', '\uADDC\uACA9',
        '\uC0AC\uC804\uD3EC\uC7A5\uC5EC\uBD80\uCF54\uB4DC', '\uAD6C\uB9E4\uC218\uB7C9(EA)',
        '\uC911\uAD6D\uCC3D\uACE0 \uB3C4\uCC29\uC694\uCCAD\uC77C', '\uAD6C\uC785\uAD00\uB9AC\uCF54\uB4DC',
        '\uD604\uC7AC\uC0C1\uD0DC', '\uC9C4\uD589\uC0C1\uD0DC', '\uC0AC\uC6D0(\uB2F4\uB2F9)\uBA85',
      ], [
        ['20260610-001', '100001-0001', 'Past item', 'basic', 'N', 10, '2026-07-20', 'P-PAST', '', '\uC644\uB8CC', ''],
        ['20260715-001', '100002-0001', 'Future item', 'basic', 'N', 20, '2026-07-30', 'P-FUTURE', '', '\uC644\uB8CC', ''],
        ['20260716-001', '100003-0001', 'No identifier item', 'basic', 'N', 15, '', '', '', '\uC644\uB8CC', ''],
      ]),
      makeUpload('purchase-plan.xlsx', [
        '\uC77C\uC790-No.', '\uC785\uACE0\uCC3D\uACE0\uBA85', '\uD488\uBAA9\uCF54\uB4DC', '\uD488\uBAA9\uBA85', '\uADDC\uACA9',
        '\uC2E4 \uAD6C\uB9E4 \uC218\uB7C9(C)', '\uC8FC\uBB38\uC11C\uBC88\uD638 (C)', '\uAD6C\uB9E4\uC9C4\uD589\uC5EC\uBD80 (C)',
        '\uAD6C\uC785\uAD00\uB9AC\uCF54\uB4DC', '\uD604\uC7AC\uC0C1\uD0DC',
      ], [
        ['20260610-001', '\uC911\uAD6D\uCC3D\uACE0', '100001-0001', 'Past item', 'basic', 10, '', '\uAC1C\uC778', 'P-PAST', '\uBC1C\uC8FC\uACC4\uD68D'],
        ['20260715-001', '\uC911\uAD6D\uCC3D\uACE0', '100002-0001', 'Future item', 'basic', 20, '', '\uAC1C\uC778', 'P-FUTURE', '\uBC1C\uC8FC\uACC4\uD68D'],
        ['20260716-001', '\uC911\uAD6D\uCC3D\uACE0', '100003-0001', 'No identifier item', 'basic', 15, '', '\uAC1C\uC778', '', '\uBC1C\uC8FC\uACC4\uD68D'],
      ]),
      makeUpload('purchase-history.xlsx', [
        '\uC77C\uC790-No.', '\uD488\uBAA9\uCF54\uB4DC', '\uD488\uBAA9\uBA85', '\uADDC\uACA9', '\uBC1C\uC8FC\uACC4\uD68D\uC77C\uC790',
        '\uAD6C\uB9E4\uC218\uB7C9(EA)', '\uC911\uAD6D\uCC3D\uACE0 \uB3C4\uCC29\uC694\uCCAD\uC77C',
        '\uBC1C\uC8FC\uC11C-no', '\uAD6C\uC785\uAD00\uB9AC\uCF54\uB4DC', '\uC9C4\uD589\uC0C1\uD0DC', '\uC8FC\uBB38\uC11C\uBC88\uD638 (C)',
      ], [
        ['20260717-001', '100003-0001', 'No identifier item', 'basic', '2026-07-16', 15, '', '', '', '\uD655\uC778', ''],
      ]),
      makeUpload('china-inventory.xlsx', [
        '\uD488\uBAA9\uCF54\uB4DC', '\uD488\uBAA9\uBA85', '\uADDC\uACA9', '\uD488\uBAA9\uAD6C\uBD84', '\uD569\uACC4', '\uC911\uAD6D\uCC3D\uACE0',
      ], []),
      makeUpload('china-outbound.xlsx', [
        '\uD488\uBAA9\uCF54\uB4DC', '\uC77C\uC790-No.', '\uD488\uBAA9\uBA85', '\uADDC\uACA9', '\uCD9C\uACE0\uC218\uB7C9(EA)',
        '\uC720\uD6A8\uAE30\uAC04', '\uC8FC\uBB38\uC11C\uBC88\uD638', '\uCD9C\uACE0\uAD00\uB9AC\uCF54\uB4DC',
      ], []),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-07-13',
      asOfDate: '2026-07-21',
    })

    expect(snapshot.purchaseCompleted).toHaveLength(2)
    expect(snapshot.purchaseCompleted).not.toContainEqual(expect.objectContaining({
      sku: '100003-0001',
    }))
    expect(snapshot.purchaseCompleted).toEqual(expect.arrayContaining([
      expect.objectContaining({
        sku: '100001-0001',
        purchaseManagementCode: 'P-PAST',
        purchaseDate: '2026-06-10',
        chinaArrivalRequestDate: '2026-07-20',
      }),
      expect.objectContaining({
        sku: '100002-0001',
        purchaseManagementCode: 'P-FUTURE',
        purchaseDate: '2026-07-15',
        chinaArrivalRequestDate: '2026-07-30',
      }),
    ]))
  })

  it('does not consume a newer plan with an older purchase when management codes conflict', async () => {
    const files = await Promise.all([
      makeUpload('purchase-request.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '사전포장여부코드', '구매수량(EA)',
        '중국창고 도착요청일', '구입관리코드', '현재상태', '진행상태', '사원(담당)명',
      ], [
        ['20260729-8', '101542-0001', 'CABOSS 미니스텝퍼', '블랙', 'N', 400, '', '20260729-110151-9', '', '완료', ''],
      ]),
      makeUpload('purchase-plan.xlsx', [
        '일자-No.', '입고창고명', '품목코드', '품목명', '규격', '실 구매 수량(C)',
        '주문서번호 (C)', '구매진행여부 (C)', '구입관리코드', '현재상태',
      ], [
        ['20260807-1', '중국창고', '101542-0001', 'CABOSS 미니스텝퍼', '블랙', 400, '웨이신', '', '20260729-110151-9', '발주계획'],
      ]),
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260720-22', '101542-0001', 'CABOSS 미니스텝퍼', '블랙', '2026-07-20', 400, '', '20260720-33', '20260625-110151-17', '확인', '웨이신'],
      ]),
      makeUpload('china-inventory.xlsx', [
        '품목코드', '품목명', '규격', '품목구분', '합계', '중국창고',
      ], []),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간', '주문서번호', '출고관리코드',
      ], []),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-08-20',
      asOfDate: '2026-08-21',
      purchasePlanConfirmedSince: '2026-07-01',
    })

    expect(snapshot.purchaseCompleted).toContainEqual(expect.objectContaining({
      source: 'ecount_purchasing_snapshot_plan_purchase_completed',
      sku: '101542-0001',
      quantity: 400,
      purchaseManagementCode: '20260729-110151-9',
      supplierOrderNumber: '웨이신',
    }))
    expect(snapshot.chinaArrived).toContainEqual(expect.objectContaining({
      sku: '101542-0001',
      quantity: 400,
      purchaseManagementCode: '20260625-110151-17',
      supplierOrderNumber: '웨이신',
    }))
  })

  it('does not consume a managed plan with an unkeyed older purchase history row', async () => {
    const files = await Promise.all([
      makeUpload('purchase-plan.xlsx', [
        '일자-No.', '입고창고명', '품목코드', '품목명', '규격', '실 구매 수량(C)',
        '주문서번호 (C)', '구매진행여부 (C)', '구입관리코드', '현재상태',
      ], [
        ['20260928-78', '중국창고', '101542-0001', 'CABOSS 미니스텝퍼', '블랙', 400, '웨이신', '', '20260928-110151-1', '발주계획'],
      ]),
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260202-30', '101542-0001', 'CABOSS 미니스텝퍼', '블랙', '', 400, '', '', '', '확인', ''],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-10-16',
      asOfDate: '2026-10-16',
      allowMissingReports: true,
    })

    expect(snapshot.purchaseCompleted).toContainEqual(expect.objectContaining({
      sku: '101542-0001',
      quantity: 400,
      purchaseManagementCode: '20260928-110151-1',
    }))
  })

  it('matches by supplier order number and sku regardless of quantity differences', async () => {
    const files = await Promise.all([
      makeUpload('purchase-request.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '사전포장여부코드', '구매수량(EA)',
        '중국창고 도착요청일', '구입관리코드', '현재상태', '진행상태', '사원(담당)명',
      ], [
        ['20260708-4', '101920-0001', '거품수세미', '2개입', 'Y', 1200, '', 'P-1', '', '완료', ''],
      ]),
      makeUpload('purchase-plan.xlsx', [
        '일자-No.', '입고창고명', '품목코드', '품목명', '규격', '실 구매 수량(C)',
        '주문서번호 (C)', '구매진행여부 (C)', '구입관리코드', '현재상태',
      ], [
        ['20260708-21', '중국창고', '101920-0001', '거품수세미', '2개입', 1200, '3311769613413009579', '개인', 'P-1', '발주계획'],
      ]),
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260713-30', '101920-0001', '거품수세미', '2개입', '', 400, '', '', 'P-1', '확인', '3311769613413009579'],
      ]),
      makeUpload('china-inventory.xlsx', [
        '품목코드', '품목명', '규격', '품목구분', '합계', '중국창고',
      ], []),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간', '주문서번호', '출고관리코드',
      ], [
        ['101920-0001', '20260714-1', '거품수세미', '2개입', 400, '2026-07-15', '3311769613413009579', 'OUT-1'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-07-15',
      asOfDate: '2026-07-21',
      purchasePlanConfirmedSince: '2026-07-01',
    })

    expect(snapshot.purchaseCompleted).not.toContainEqual(expect.objectContaining({
      sku: '101920-0001',
    }))
  })

  it('keeps a newly arrived purchase as an identified China arrival with a pending-inventory marker', async () => {
    const files = await Promise.all([
      makeUpload('purchase-plan.xlsx', [
        '일자-No.', '입고창고명', '품목코드', '품목명', '규격', '실 구매 수량(C)',
        '주문서번호 (C)', '구매진행여부 (C)', '구입관리코드', '현재상태',
      ], [
        ['20260820-17', '중국창고', '112194-0001', '히카리 슬림형 쌀통', '화이트', 20, '3316362603001063953', '개인', '20260819-110151-88', '발주계획'],
      ]),
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260827-2', '112194-0001', '히카리 슬림형 쌀통', '화이트', '2026-08-20', 20, '', '', '20260819-110151-88', '확인', '3316362603001063953'],
      ]),
      makeUpload('china-inventory.xlsx', [
        '품목코드', '품목명', '규격', '품목구분', '합계', '중국창고',
      ], [
        ['112194-0001', '히카리 슬림형 쌀통', '화이트', '상품', 7, 7],
      ]),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간', '주문서번호', '출고관리코드',
      ], []),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-08-26',
      asOfDate: '2026-08-27',
      allowMissingReports: true,
      purchaseHistoryBridgeKeys: [getPurchaseHistoryBridgeKey({
        sourceDateNo: '20260827-2',
        sku: '112194-0001',
        optionName: '화이트',
        purchaseManagementCode: '20260819-110151-88',
        purchaseOrderNumber: null,
        supplierOrderNumber: '3316362603001063953',
      })],
    })

    expect(snapshot.purchaseCompleted).not.toContainEqual(expect.objectContaining({
      sku: '112194-0001',
    }))
    expect(snapshot.chinaArrived).toContainEqual(expect.objectContaining({
      sku: '112194-0001',
      quantity: 20,
      purchaseManagementCode: '20260819-110151-88',
      supplierOrderNumber: '3316362603001063953',
      pendingChinaInventoryQuantity: 20,
    }))
    expect(snapshot.chinaArrived
      .filter((item) => item.sku === '112194-0001')
      .reduce((sum, item) => sum + item.quantity, 0))
      .toBe(20)
  })

  it('removes a temporary purchase-history bridge when the same order is in China outbound', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260827-2', '112194-0001', '히카리 슬림형 쌀통', '화이트', '2026-08-20', 20, '', 'PO-88', '20260819-110151-88', '확인', '3316362603001063953'],
      ]),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간',
        '구입관리코드', '주문서번호', '출고관리코드',
      ], [
        ['112194-0001', '20260828-1', '히카리 슬림형 쌀통', '화이트', 20, '2026-08-28', '', '3316362603001063953', 'OUT-88'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-08-27',
      asOfDate: '2026-08-28',
      allowMissingReports: true,
      purchaseHistoryBridgeKeys: [getPurchaseHistoryBridgeKey({
        sourceDateNo: '20260827-2',
        sku: '112194-0001',
        optionName: '화이트',
        purchaseManagementCode: '20260819-110151-88',
        purchaseOrderNumber: 'PO-88',
        supplierOrderNumber: '3316362603001063953',
      })],
    })

    expect(snapshot.chinaArrived).not.toContainEqual(expect.objectContaining({
      sku: '112194-0001',
    }))
  })

  it('keeps the unshipped remainder of a split China outbound in the bridge', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260827-2', '112194-0001', '히카리 슬림형 쌀통', '화이트', '2026-08-20', 100, '', 'PO-88', '20260819-110151-88', '확인', '3316362603001063953'],
      ]),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간',
        '구입관리코드', '주문서번호', '출고관리코드',
      ], [
        ['112194-0001', '20260828-1', '히카리 슬림형 쌀통', '화이트', 40, '2026-08-28', '20260819-110151-88', '3316362603001063953', 'OUT-88'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-08-27',
      asOfDate: '2026-08-28',
      allowMissingReports: true,
      purchaseHistoryBridgeKeys: [getPurchaseHistoryBridgeKey({
        sourceDateNo: '20260827-2',
        sku: '112194-0001',
        optionName: '화이트',
        purchaseManagementCode: '20260819-110151-88',
        purchaseOrderNumber: 'PO-88',
        supplierOrderNumber: '3316362603001063953',
      })],
    })

    expect(snapshot.chinaArrived).toContainEqual(expect.objectContaining({
      sku: '112194-0001',
      quantity: 60,
      purchaseManagementCode: '20260819-110151-88',
      supplierOrderNumber: '3316362603001063953',
      pendingChinaInventoryQuantity: 60,
    }))
    expect(snapshot.outboundCompleted).toContainEqual(expect.objectContaining({
      sku: '112194-0001',
      quantity: 40,
    }))
  })

  it('marks only the globally unshipped recent arrival as pending inventory', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260820-1', '112194-0001', '히카리 슬림형 쌀통', '화이트', '', 100, '', 'PO-OLD', 'P-1', '확인', '3316362603001063953'],
        ['20260827-2', '112194-0001', '히카리 슬림형 쌀통', '화이트', '', 100, '', 'PO-NEW', 'P-1', '확인', '3316362603001063953'],
      ]),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간',
        '구입관리코드', '주문서번호', '출고관리코드',
      ], [
        ['112194-0001', '20260828-1', '히카리 슬림형 쌀통', '화이트', 100, '2026-08-28', 'P-1', '3316362603001063953', 'OUT-1'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-08-27',
      asOfDate: '2026-08-28',
      allowMissingReports: true,
      purchaseHistoryBridgeKeys: [getPurchaseHistoryBridgeKey({
        sourceDateNo: '20260827-2',
        sku: '112194-0001',
        optionName: '화이트',
        purchaseManagementCode: 'P-1',
        purchaseOrderNumber: 'PO-NEW',
        supplierOrderNumber: '3316362603001063953',
      })],
    })

    expect(snapshot.chinaArrived).toEqual([
      expect.objectContaining({
        sourceDateNo: '20260827-2',
        quantity: 100,
        pendingChinaInventoryQuantity: 100,
      }),
    ])
  })

  it('uses the management code as the primary China-outbound match key', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        // Intentionally list order B first. Within a shared management-code
        // group, the management code is authoritative, so the earliest row is
        // consumed before the supplier-order fallback is considered.
        ['20260827-1', '112194-0001', '히카리 슬림형 쌀통', '화이트', '', 10, '', 'PO-B', 'P-SHARED', '확인', '3316362603001063952'],
        ['20260827-2', '112194-0001', '히카리 슬림형 쌀통', '화이트', '', 10, '', 'PO-A', 'P-SHARED', '확인', '3316362603001063951'],
      ]),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간',
        '구입관리코드', '주문서번호', '출고관리코드',
      ], [
        ['112194-0001', '20260828-1', '히카리 슬림형 쌀통', '화이트', 10, '2026-08-28', 'P-SHARED', '3316362603001063951', 'OUT-A'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-08-27',
      asOfDate: '2026-08-28',
      allowMissingReports: true,
    })

    expect(snapshot.chinaArrived).toEqual([
      expect.objectContaining({
        sku: '112194-0001',
        quantity: 10,
        purchaseManagementCode: 'P-SHARED',
        supplierOrderNumber: '3316362603001063951',
      }),
    ])
    expect(snapshot.validation.outboundRowsWithIdentifierMismatch).toBe(0)
  })

  it('keeps distinct supplier orders separate when the management code is unavailable', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260827-1', '112194-0001', '히카리 슬림형 쌀통', '화이트', '', 10, '', 'PO-B', '', '확인', '3316362603001063952'],
        ['20260827-2', '112194-0001', '히카리 슬림형 쌀통', '화이트', '', 10, '', 'PO-A', '', '확인', '3316362603001063951'],
      ]),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간',
        '구입관리코드', '주문서번호', '출고관리코드',
      ], [
        ['112194-0001', '20260828-1', '히카리 슬림형 쌀통', '화이트', 10, '2026-08-28', '', '3316362603001063951', 'OUT-A'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-08-27',
      asOfDate: '2026-08-28',
      allowMissingReports: true,
    })

    expect(snapshot.chinaArrived).toEqual([
      expect.objectContaining({
        sku: '112194-0001',
        quantity: 10,
        purchaseManagementCode: null,
        supplierOrderNumber: '3316362603001063952',
      }),
    ])
  })

  it('allocates a supplier-fallback outbound only once across management-code groups', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260827-1', '112194-0001', '히카리 슬림형 쌀통', '화이트', '', 100, '', 'PO-M1', 'P-M1', '확인', '3316362603001063951'],
        ['20260827-2', '112194-0001', '히카리 슬림형 쌀통', '화이트', '', 100, '', 'PO-M2', 'P-M2', '확인', '3316362603001063951'],
      ]),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간',
        '구입관리코드', '주문서번호', '출고관리코드',
      ], [
        ['112194-0001', '20260828-1', '히카리 슬림형 쌀통', '화이트', 100, '2026-08-28', '', '3316362603001063951', 'OUT-A'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-08-27',
      asOfDate: '2026-08-28',
      allowMissingReports: true,
    })

    expect(snapshot.chinaArrived).toEqual([
      expect.objectContaining({
        sku: '112194-0001',
        quantity: 100,
        purchaseManagementCode: 'P-M2',
        supplierOrderNumber: '3316362603001063951',
      }),
    ])
  })

  it('reserves management-code outbound before an earlier supplier-only outbound', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260901-1', '112194-0001', '관리코드 A', '화이트', '', 50, '', 'PO-A', 'P-A', '확인', '3316362603001063951'],
        ['20260901-2', '112194-0001', '관리코드 B', '화이트', '', 100, '', 'PO-B', 'P-B', '확인', '3316362603001063951'],
      ]),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간',
        '구입관리코드', '주문서번호', '출고관리코드',
      ], [
        ['112194-0001', '20260902-1', '공급처만 있는 출고', '화이트', 50, '2026-09-02', '', '3316362603001063951', 'OUT-SUPPLIER'],
        ['112194-0001', '20260903-1', '관리코드 A 출고', '화이트', 50, '2026-09-03', 'P-A', '3316362603001063951', 'OUT-A'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-09-03',
      asOfDate: '2026-09-03',
      allowMissingReports: true,
    })

    expect(snapshot.chinaArrived).toEqual([
      expect.objectContaining({
        purchaseManagementCode: 'P-B',
        quantity: 50,
      }),
    ])
  })

  it('matches a management-code outbound to its managed history before supplier fallback', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260901-1', '112194-0001', '관리코드 없음', '화이트', '', 50, '', 'PO-OLD', '', '확인', '3316362603001063951'],
        ['20260901-2', '112194-0001', '관리코드 A', '화이트', '', 50, '', 'PO-A', 'P-A', '확인', '3316362603001063952'],
      ]),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간',
        '구입관리코드', '주문서번호', '출고관리코드',
      ], [
        ['112194-0001', '20260902-1', '관리코드 A 출고', '화이트', 50, '2026-09-02', 'P-A', '3316362603001063951', 'OUT-A'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-09-02',
      asOfDate: '2026-09-02',
      allowMissingReports: true,
    })

    expect(snapshot.chinaArrived).toEqual([
      expect.objectContaining({
        purchaseManagementCode: null,
        supplierOrderNumber: '3316362603001063951',
        quantity: 50,
      }),
    ])
  })

  it('reports a supplier-order mismatch within a matching management-code group', async () => {
    const files = await Promise.all([
      makeUpload('purchase-plan.xlsx', [
        '일자-No.', '입고창고명', '품목코드', '품목명', '규격', '실 구매 수량(C)',
        '주문서번호 (C)', '구매진행여부 (C)', '구입관리코드', '현재상태',
      ], [
        ['20260827-1', '중국창고', '112194-0001', '히카리 슬림형 쌀통', '화이트', 10, '3316362603001063952', '개인', 'P-SHARED', '발주계획'],
      ]),
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260827-1', '112194-0001', '히카리 슬림형 쌀통', '화이트', '', 10, '', 'PO-A', 'P-SHARED', '확인', '3316362603001063951'],
      ]),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간',
        '구입관리코드', '주문서번호', '출고관리코드',
      ], [
        ['112194-0001', '20260828-1', '히카리 슬림형 쌀통', '화이트', 10, '2026-08-28', 'P-SHARED', '3316362603001063952', 'OUT-B'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-08-27',
      asOfDate: '2026-08-28',
      allowMissingReports: true,
    })

    expect(snapshot.chinaArrived).toEqual([])
    expect(snapshot.validation.planRowsWithIdentifierMismatch).toBe(1)
    expect(snapshot.validation.outboundRowsWithIdentifierMismatch).toBe(1)
    expect(snapshot.warnings.join(' ')).toContain(
      '구입관리코드는 구매현황과 일치하지만 주문서번호가 다릅니다',
    )
  })

  it('matches orderless outbound rows by purchase management code and sku', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260820-1', '101920-0001', '거품수세미', '2개입', '', 400, '', '', 'P-1', '확인', ''],
      ]),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간',
        '구입관리코드', '주문서번호', '출고관리코드',
      ], [
        ['101920-0001', '20260821-1', '거품수세미', '2개입', 400, '2026-08-21', 'P-1', '', 'OUT-1'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-08-21',
      asOfDate: '2026-08-21',
      allowMissingReports: true,
    })

    expect(snapshot.outboundCompleted).toEqual([
      expect.objectContaining({
        sku: '101920-0001',
        purchaseManagementCode: 'P-1',
        purchasedQuantity: 400,
        isFullyOutbound: true,
      }),
    ])
    expect(snapshot.validation).toMatchObject({
      outboundRowsWithSupplierOrder: 0,
      outboundRowsMatchedToPurchase: 1,
      outboundRowsWithoutReliableSupplierOrder: 1,
    })
  })

  it('matches the same supplier order and sku even when option labels differ', async () => {
    const files = await Promise.all([
      makeUpload('purchase-plan.xlsx', [
        '일자-No.', '입고창고명', '품목코드', '품목명', '규격', '실 구매 수량(C)',
        '주문서번호 (C)', '구매진행여부 (C)', '구입관리코드', '현재상태',
      ], [
        ['20260722-16', '중국창고', '111896-0001', '창틀 청소브러쉬', '창틀청소기', 20, '3315527619767009579', '개인', 'P-64', '발주계획'],
      ]),
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260810-2', '111896-0001', '창틀 청소브러쉬', '창틀청소기 2개입', '', 20, '', '', 'P-64', '확인', '3315527619767009579'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-08-24',
      asOfDate: '2026-08-24',
      allowMissingReports: true,
    })

    expect(snapshot.purchaseCompleted).not.toContainEqual(expect.objectContaining({
      sku: '111896-0001',
    }))
  })

  it('keeps every distinct purchase-in-progress order for the same sku', async () => {
    const files = await Promise.all([
      makeUpload('purchase-plan.xlsx', [
        '일자-No.', '입고창고명', '품목코드', '품목명', '규격', '실 구매 수량(C)',
        '주문서번호 (C)', '구매진행여부 (C)', '구입관리코드', '현재상태',
      ], [
        ['20260702-32', '중국창고', '110806-0001', '폰디 북마커', '3종', 20, '5122655749206006728', '법인', 'P-OLD', '발주계획'],
        ['20260804-2', '중국창고', '110806-0001', '폰디 북마커', '3종', 20, '3315471351420009579', '개인', 'P-NEW', '발주계획'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-08-24',
      asOfDate: '2026-08-24',
      allowMissingReports: true,
    })

    expect(snapshot.purchaseCompleted).toEqual([
      expect.objectContaining({
        sku: '110806-0001',
        supplierOrderNumber: '5122655749206006728',
        purchaseDate: '2026-07-02',
      }),
      expect.objectContaining({
        sku: '110806-0001',
        supplierOrderNumber: '3315471351420009579',
        purchaseDate: '2026-08-04',
      }),
    ])
  })

  it('does not discard an unmatched older order just because a newer order arrived', async () => {
    const files = await Promise.all([
      makeUpload('purchase-request.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '사전포장여부코드', '구매수량(EA)',
        '중국창고 도착요청일', '구입관리코드', '현재상태', '진행상태', '사원(담당)명',
      ], [
        ['20260702-86', '111697-0001', '비안스 받침대', '화이트', 'Y', 150, '', 'P-OLD', '', '완료', ''],
      ]),
      makeUpload('purchase-plan.xlsx', [
        '일자-No.', '입고창고명', '품목코드', '품목명', '규격', '실 구매 수량(C)',
        '주문서번호 (C)', '구매진행여부 (C)', '구입관리코드', '현재상태',
      ], [
        ['20260806-8', '중국창고', '111697-0001', '비안스 받침대', '화이트', 150, '3315604479129009579', '개인', 'P-NEW', '발주계획'],
      ]),
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260813-6', '111697-0001', '비안스 받침대', '화이트', '', 150, '', '', 'P-NEW', '확인', '3315604479129009579'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-08-24',
      asOfDate: '2026-08-24',
      allowMissingReports: true,
    })

    expect(snapshot.purchaseCompleted).toContainEqual(expect.objectContaining({
      sku: '111697-0001',
      purchaseManagementCode: 'P-OLD',
      quantity: 150,
    }))
  })

  it('aggregates split outbound rows per order, sku, and date and tracks cumulative completion', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260820-1', '100001-0001', '분리출고 상품', '', '', 100, '', '', 'P-1', '확인', '3310000000000000001'],
      ]),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간', '주문서번호', '출고관리코드',
      ], [
        ['100001-0001', '20260820-1', '분리출고 상품', '', 30, '2026-08-20', '3310000000000000001', 'OUT-1'],
        ['100001-0001', '20260820-2', '분리출고 상품', '', 20, '2026-08-20', '3310000000000000001', 'OUT-2'],
        ['100001-0001', '20260822-1', '분리출고 상품', '', 50, '2026-08-22', '3310000000000000001', 'OUT-3'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-08-24',
      asOfDate: '2026-08-24',
      allowMissingReports: true,
    })

    expect(snapshot.outboundCompleted).toHaveLength(2)
    expect(snapshot.outboundCompleted[0]).toMatchObject({
      effectiveDate: '2026-08-20',
      quantity: 50,
      cumulativeOutboundQuantity: 50,
      totalOutboundQuantity: 100,
      purchasedQuantity: 100,
      isFullyOutbound: false,
    })
    expect(snapshot.outboundCompleted[0].componentMatchKeys).toHaveLength(2)
    expect(snapshot.outboundCompleted[1]).toMatchObject({
      effectiveDate: '2026-08-22',
      quantity: 50,
      cumulativeOutboundQuantity: 100,
      totalOutboundQuantity: 100,
      purchasedQuantity: 100,
      isFullyOutbound: true,
    })
  })

  it('keeps a text purchase reference on a China-outbound row without treating it as a shared order key', async () => {
    const outbound = await makeUpload('china-outbound.xlsx', [
      '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간', '주문서번호', '출고관리코드',
    ], [
      ['100001-0001', '20260901-1', '위챗 구매 상품', '기본', 20, '2026-09-01', 'wechat', 'OUT-WECHAT'],
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files: [outbound],
      domesticInventoryReflectedThrough: '2026-09-02',
      asOfDate: '2026-09-02',
      allowMissingReports: true,
    })

    expect(snapshot.outboundCompleted).toEqual([
      expect.objectContaining({
        sku: '100001-0001',
        supplierOrderNumber: 'wechat',
        fallbackMatchKey: 'outbound:OUT-WECHAT:100001-0001',
      }),
    ])
  })

  it('FIFO-consumes only the two past mini-stepper arrivals while preserving a newer plan', async () => {
    const files = await Promise.all([
      makeUpload('purchase-plan.xlsx', [
        '일자-No.', '입고창고명', '품목코드', '품목명', '규격', '실 구매 수량(C)',
        '주문서번호 (C)', '구매진행여부 (C)', '구입관리코드', '현재상태',
      ], [
        ['20260701-1', '중국창고', '101542-0001', 'CABOSS 미니스텝퍼', '블랙', 400, '웨이신', '', '20260625-110151-17', '발주계획'],
        ['20260807-1', '중국창고', '101542-0001', 'CABOSS 미니스텝퍼', '블랙', 400, '위챗', '', '20260729-110151-9', '발주계획'],
        ['20260903-1', '중국창고', '101542-0001', 'CABOSS 미니스텝퍼', '블랙', 400, 'wechat', '', '20260828-5-227', '발주계획'],
      ]),
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260720-22', '101542-0001', 'CABOSS 미니스텝퍼', '블랙', '', 400, '', 'PO-OLD-1', '20260625-110151-17', '확인', '웨이신'],
        ['20260821-11', '101542-0001', 'CABOSS 미니스텝퍼', '블랙', '', 400, '', 'PO-OLD-2', '20260729-110151-9', '확인', 'wechat'],
      ]),
      makeUpload('china-inventory.xlsx', [
        '품목코드', '품목명', '규격', '품목구분', '합계', '중국창고',
      ], []),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간', '주문서번호', '출고관리코드',
      ], [
        ['101542-0001', '20260722-1', 'CABOSS 미니스텝퍼', '블랙', 150, '2026-07-22', 'wechat', 'OUT-OLD-1A'],
        ['101542-0001', '20260722-2', 'CABOSS 미니스텝퍼', '블랙', 250, '2026-07-22', '웨이신', 'OUT-OLD-1B'],
        ['101542-0001', '20260824-1', 'CABOSS 미니스텝퍼', '블랙', 125, '2026-08-24', '위챗', 'OUT-OLD-2A'],
        ['101542-0001', '20260824-2', 'CABOSS 미니스텝퍼', '블랙', 275, '2026-08-24', 'wechat', 'OUT-OLD-2B'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-09-14',
      asOfDate: '2026-09-14',
      allowMissingReports: true,
      purchasePlanConfirmedSince: '2026-07-01',
    })

    expect(snapshot.chinaArrived).toEqual([])
    expect(snapshot.purchaseCompleted).toEqual([
      expect.objectContaining({
        sku: '101542-0001',
        quantity: 400,
        purchaseManagementCode: '20260828-5-227',
        supplierOrderNumber: 'wechat',
      }),
    ])
  })

  it('never FIFO-consumes a different SKU and still matches when the option label changed', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260901-1', '101542-0001', 'CABOSS 미니스텝퍼', '블랙(구표기)', '', 400, '', 'PO-1', 'P-1', '확인', '웨이신'],
        ['20260901-2', '101543-0001', '다른 SKU', '블랙', '', 300, '', 'PO-2', 'P-2', '확인', '웨이신'],
        ['20260901-3', '101542-0001', '다른 옵션', '화이트', '', 200, '', 'PO-3', 'P-3', '확인', '웨이신'],
      ]),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간', '주문서번호', '출고관리코드',
      ], [
        ['101542-0001', '20260902-1', 'CABOSS 미니스텝퍼', '블랙', 400, '2026-09-02', 'wechat', 'OUT-1'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-09-02',
      asOfDate: '2026-09-02',
      allowMissingReports: true,
    })

    expect(snapshot.chinaArrived).toEqual(expect.arrayContaining([
      expect.objectContaining({ sku: '101543-0001', optionName: '블랙', quantity: 300 }),
      expect.objectContaining({ sku: '101542-0001', optionName: '화이트', quantity: 200 }),
    ]))
    expect(snapshot.chinaArrived).not.toContainEqual(expect.objectContaining({
      sku: '101542-0001',
      optionName: '블랙(구표기)',
    }))
  })

  it('does not FIFO-consume a purchase-history row dated after the outbound', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260903-1', '101542-0001', 'CABOSS 미니스텝퍼', '블랙', '', 400, '', 'PO-FUTURE', 'P-FUTURE', '확인', '웨이신'],
      ]),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간', '주문서번호', '출고관리코드',
      ], [
        ['101542-0001', '20260902-1', 'CABOSS 미니스텝퍼', '블랙', 400, '2026-09-02', 'wechat', 'OUT-1'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-09-02',
      asOfDate: '2026-09-03',
      allowMissingReports: true,
    })

    expect(snapshot.chinaArrived).toEqual([
      expect.objectContaining({ sourceDateNo: '20260903-1', quantity: 400 }),
    ])
  })

  it('does not consume a future purchase-history row through a matching management code', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260903-1', '101542-0001', 'CABOSS 미니스텝퍼', '블랙', '', 400, '', 'PO-FUTURE', 'P-FUTURE', '확인', '웨이신'],
      ]),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간',
        '구입관리코드', '주문서번호', '출고관리코드',
      ], [
        ['101542-0001', '20260902-1', 'CABOSS 미니스텝퍼', '블랙', 400, '2026-09-02', 'P-FUTURE', 'wechat', 'OUT-1'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-09-02',
      asOfDate: '2026-09-03',
      allowMissingReports: true,
    })

    expect(snapshot.chinaArrived).toEqual([
      expect.objectContaining({
        sourceDateNo: '20260903-1',
        purchaseManagementCode: 'P-FUTURE',
        quantity: 400,
      }),
    ])
  })

  it('does not consume a future purchase-history row through a matching unique supplier order', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260903-1', '101542-0001', 'CABOSS 미니스텝퍼', '블랙', '', 400, '', 'PO-FUTURE', '', '확인', '3316362603001063953'],
      ]),
      makeUpload('china-outbound.xlsx', [
        '품목코드', '일자-No.', '품목명', '규격', '출고수량(EA)', '유효기간',
        '구입관리코드', '주문서번호', '출고관리코드',
      ], [
        ['101542-0001', '20260902-1', 'CABOSS 미니스텝퍼', '블랙', 400, '2026-09-02', '', '3316362603001063953', 'OUT-1'],
      ]),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-09-02',
      asOfDate: '2026-09-03',
      allowMissingReports: true,
    })

    expect(snapshot.chinaArrived).toEqual([
      expect.objectContaining({
        sourceDateNo: '20260903-1',
        supplierOrderNumber: '3316362603001063953',
        quantity: 400,
      }),
    ])
  })

  it('uses a dated China-inventory snapshot for the newest arrivals and protects later arrivals', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260820-1', '100001-0001', '재고 귀속 상품', '구 옵션명', '', 100, '', 'PO-OLD', 'P-OLD', '확인', '웨이신'],
        ['20260905-1', '100001-0001', '재고 귀속 상품', '신 옵션명', '', 100, '', 'PO-NEW', 'P-NEW', '확인', 'wechat'],
        ['20260912-1', '100001-0001', '스냅샷 이후 상품', '최신 옵션명', '', 70, '', 'PO-LATER', 'P-LATER', '확인', '위챗'],
      ]),
      makeUpload('china-inventory.xlsx', [
        '품목코드', '품목명', '규격', '품목구분', '합계', '중국창고',
      ], [
        ['100001-0001', '재고 귀속 상품', '현재 옵션명', '상품', 100, 100],
      ], '회사명 : 테이포프 / 20260910'),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-09-10',
      asOfDate: '2026-09-14',
      allowMissingReports: true,
    })

    expect(snapshot.chinaArrived).toEqual([
      expect.objectContaining({
        sourceDateNo: '20260905-1',
        quantity: 100,
        pendingChinaInventoryQuantity: 0,
      }),
      expect.objectContaining({ sourceDateNo: '20260912-1', quantity: 70 }),
    ])
  })

  it('counts a post-snapshot 웨이신 arrival without order identifiers as pending', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260909-1', '100001-0001', '과거 약한 식별자 상품', '기본', '', 80, '', '', '', '확인', '웨이신'],
        ['20260911-1', '100002-0001', '신규 약한 식별자 상품', '기본', '', 120, '', '', '', '확인', '웨이신'],
      ]),
      makeUpload('china-inventory.xlsx', [
        '품목코드', '품목명', '규격', '품목구분', '합계', '중국창고',
      ], [
        ['100003-0001', '다른 재고 상품', '기본', '상품', 10, 10],
      ], '회사명 : 테이포프 / 20260910'),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-09-10',
      asOfDate: '2026-09-11',
      allowMissingReports: true,
    })

    expect(snapshot.chinaArrived).toEqual([
      expect.objectContaining({
        sourceDateNo: '20260911-1',
        sku: '100002-0001',
        purchaseManagementCode: null,
        purchaseOrderNumber: null,
        supplierOrderNumber: '웨이신',
        quantity: 120,
        pendingChinaInventoryQuantity: 120,
      }),
    ])
  })

  it('removes snapshot-eligible purchase history when that SKU has no China stock', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260901-1', '100001-0001', '중국재고 없음', '기본', '', 100, '', 'PO-1', 'P-1', '확인', '웨이신'],
      ]),
      makeUpload('china-inventory.xlsx', [
        '품목코드', '품목명', '규격', '품목구분', '합계', '중국창고',
      ], [
        ['100002-0001', '다른 재고 상품', '기본', '상품', 10, 10],
      ], '회사명 : 테이포프 / 20260910'),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-09-10',
      asOfDate: '2026-09-14',
      allowMissingReports: true,
    })

    expect(snapshot.chinaArrived).toEqual([])
  })

  it('excludes China-arrival history through August while keeping September arrivals', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260831-1', '100001-0001', '8월 이전 입고 상품', '기본', '', 100, '', 'PO-OLD', 'P-OLD', '확인', '웨이신'],
        ['20260901-1', '100002-0001', '9월 이후 도착 상품', '기본', '', 120, '', 'PO-NEW', 'P-NEW', '확인', '웨이신'],
      ]),
      makeUpload('china-inventory-empty.xlsx', [
        '품목코드', '품목명', '규격', '품목구분', '합계', '중국창고',
      ], [], '회사명 : 테이포프 / 20260915'),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-09-15',
      asOfDate: '2026-09-15',
      allowMissingReports: true,
    })

    expect(snapshot.chinaArrived).toEqual([
      expect.objectContaining({
        sourceDateNo: '20260901-1',
        sku: '100002-0001',
        quantity: 120,
      }),
    ])
  })

  it('does not infer shipment from an empty or same-day China inventory snapshot', async () => {
    const history = await makeUpload('purchase-history.xlsx', [
      '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
      '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
    ], [
      ['20260910-1', '100001-0001', '당일 도착 상품', '기본', '', 100, '', 'PO-1', 'P-1', '확인', '웨이신'],
    ])
    const emptyInventory = await makeUpload('china-inventory-empty.xlsx', [
      '품목코드', '품목명', '규격', '품목구분', '합계', '중국창고',
    ], [], '회사명 : 테이포프 / 20260911')
    const validInventory = await makeUpload('china-inventory-valid.xlsx', [
      '품목코드', '품목명', '규격', '품목구분', '합계', '중국창고',
    ], [
      ['100002-0001', '다른 재고 상품', '기본', '상품', 10, 10],
    ], '회사명 : 테이포프 / 20260910')

    const [emptySnapshot, sameDaySnapshot] = await Promise.all([
      parseEcountPurchasingSnapshot({
        files: [history, emptyInventory],
        domesticInventoryReflectedThrough: '2026-09-11',
        asOfDate: '2026-09-11',
        allowMissingReports: true,
      }),
      parseEcountPurchasingSnapshot({
        files: [history, validInventory],
        domesticInventoryReflectedThrough: '2026-09-10',
        asOfDate: '2026-09-10',
        allowMissingReports: true,
      }),
    ])

    expect(emptySnapshot.chinaArrived).toEqual([
      expect.objectContaining({ sku: '100001-0001', quantity: 100 }),
    ])
    expect(sameDaySnapshot.chinaArrived).toEqual([
      expect.objectContaining({
        sku: '100001-0001',
        quantity: 100,
        pendingChinaInventoryQuantity: 100,
      }),
    ])
  })

  it('does not double-count a same-day arrival already covered by China inventory', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260910-1', '100001-0001', '당일 도착 상품', '기본', '', 100, '', 'PO-1', 'P-1', '확인', '웨이신'],
      ]),
      makeUpload('china-inventory.xlsx', [
        '품목코드', '품목명', '규격', '품목구분', '합계', '중국창고',
      ], [
        ['100001-0001', '당일 도착 상품', '신 옵션명', '상품', 100, 100],
      ], '회사명 : 테이포프 / 20260910'),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-09-10',
      asOfDate: '2026-09-10',
      allowMissingReports: true,
    })

    expect(snapshot.chinaArrived).toEqual([
      expect.objectContaining({
        sku: '100001-0001',
        quantity: 100,
        pendingChinaInventoryQuantity: 0,
      }),
    ])
  })

  it('waits for domestic inventory to catch up before completing an absent China item', async () => {
    const files = await Promise.all([
      makeUpload('purchase-history.xlsx', [
        '일자-No.', '품목코드', '품목명', '규격', '발주계획일자', '구매수량(EA)',
        '중국창고 도착요청일', '발주서-no', '구입관리코드', '진행상태', '주문서번호 (C)',
      ], [
        ['20260901-1', '100001-0001', '이동 중 상품', '기본', '', 100, '', 'PO-1', 'P-1', '확인', '웨이신'],
      ]),
      makeUpload('china-inventory.xlsx', [
        '품목코드', '품목명', '규격', '품목구분', '합계', '중국창고',
      ], [
        ['100001-0001', '이동 중 상품', '신 옵션명', '상품', 50, 50],
      ], '회사명 : 테이포프 / 20260910'),
    ])

    const snapshot = await parseEcountPurchasingSnapshot({
      files,
      domesticInventoryReflectedThrough: '2026-09-09',
      asOfDate: '2026-09-10',
      allowMissingReports: true,
      purchaseHistoryBridgeKeys: [getPurchaseHistoryBridgeKey({
        sourceDateNo: '20260901-1',
        sku: '100001-0001',
        optionName: '기본',
        purchaseManagementCode: 'P-1',
        purchaseOrderNumber: 'PO-1',
        supplierOrderNumber: '웨이신',
      })],
    })

    expect(snapshot.chinaArrived).toEqual([
      expect.objectContaining({
        sku: '100001-0001',
        quantity: 100,
        pendingChinaInventoryQuantity: 50,
      }),
    ])
  })
})

async function syncWarehouseFixture(
  snapshot: Parameters<typeof syncEcountPurchasingSnapshot>[0]['snapshot'],
  protectedRows: Array<{ id?: string; status?: string; sku: string; purchaseManagementCode: string; rawData: Record<string, unknown>; purchaseInspection: unknown }> = [],
  updated: Array<Record<string, unknown>> = [],
) {
  const [{ db }, reflected, retention, ignored, index, payment, ledger, currency] = await Promise.all([
    import('@/lib/db'), import('./reflected-outbound-items'), import('./purchase-order-retention'),
    import('./ignored-purchasing-items'), import('./purchase-request-item-index'), import('./purchase-payment-tracking'),
    import('./purchase-fund-ledger'), import('@/lib/new-products/cny-cost'),
  ])
  const inserted: Array<Record<string, unknown>> = []
  const tx = {
    execute: vi.fn(async () => []),
    select: vi.fn((fields: Record<string, unknown>) => ({ from: () => ({ where: () => Object.assign(
      Promise.resolve('maxRowNumber' in fields ? [{ maxRowNumber: 0 }] : 'purchaseInspection' in fields ? protectedRows : []),
      { orderBy: async () => [], for: async () => protectedRows },
    ) }) })),
    delete: vi.fn(() => ({ where: async () => [] })),
    update: vi.fn(() => ({ set: (values: Record<string, unknown>) => ({ where: async () => { updated.push(values) } }) })),
    insert: vi.fn(() => ({ values: async (values: Array<Record<string, unknown>>) => { inserted.push(...values) } })),
  }
  try {
    vi.spyOn(db, 'transaction').mockImplementation(async (callback) => callback(tx as never))
    vi.spyOn(db, 'select').mockImplementation(() => ({ from: () => ({ where: async () => [] }) }) as never)
    vi.spyOn(reflected, 'getReflectedOutboundMatchKeys').mockResolvedValue(new Set())
    vi.spyOn(reflected, 'cleanupExpiredCompletedOutboundItems').mockResolvedValue(undefined as never)
    vi.spyOn(retention, 'cleanupExpiredEcountPurchaseOrderRowsInTransaction').mockResolvedValue(undefined as never)
    vi.spyOn(ignored, 'ensureIgnoredPurchasingItemsTable').mockResolvedValue(undefined as never)
    vi.spyOn(ignored, 'getIgnoredPurchasingItemKeysInTransaction').mockResolvedValue(new Set())
    vi.spyOn(index, 'ensurePurchaseRequestManagementCodeSkuLookupIndex').mockResolvedValue(undefined as never)
    vi.spyOn(payment, 'ensurePurchasePaymentTrackingSchema').mockResolvedValue(undefined as never)
    vi.spyOn(ledger, 'ensurePurchaseFundLedgerSchema').mockResolvedValue(undefined as never)
    vi.spyOn(ledger, 'reconcilePurchaseFundDebitsInTransaction').mockResolvedValue(undefined as never)
    vi.spyOn(currency, 'getLatestCnyKrwReferenceRate').mockResolvedValue({ rate: 200, date: null, source: 'fallback' })
    await syncEcountPurchasingSnapshot({ userId: 'workspace-owner', requestedByUserId: 'staff', snapshot,
      reportKinds: ['purchaseRequest', 'purchasePlan', 'purchaseHistory'] })
    return inserted
  } finally {
    vi.restoreAllMocks()
  }
}

async function makeUpload(
  fileName: string,
  headers: string[],
  rows: Array<Array<string | number>>,
  reportHeader = 'Ecount report title',
): Promise<EcountPurchasingUpload> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Sheet1')
  sheet.addRow([reportHeader])
  sheet.addRow(headers)
  for (const row of rows) sheet.addRow(row)

  const buffer = await workbook.xlsx.writeBuffer()
  return {
    fileName,
    fileBuffer: buffer as ArrayBuffer,
  }
}
