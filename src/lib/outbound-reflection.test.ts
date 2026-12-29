import ExcelJS from 'exceljs'
import { PgDialect } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  execute: vi.fn(),
  select: vi.fn(),
  transaction: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  db: {
    execute: dbMocks.execute,
    select: dbMocks.select,
    transaction: dbMocks.transaction,
  },
}))

import {
  buildMinimalOutboundRawData,
  ensureOutboundReflectionTables,
  importOutboundReflectionBatch,
  resolveOutboundSalesAmount,
  shouldPersistOutboundReflectionLine,
  updateOutboundReflectionLine,
} from './outbound-reflection'

function sqlText(query: unknown): string {
  return new PgDialect().sqlToQuery(query as Parameters<PgDialect['sqlToQuery']>[0]).sql
}

function sqlParams(query: unknown): unknown[] {
  return new PgDialect().sqlToQuery(query as Parameters<PgDialect['sqlToQuery']>[0]).params
}

async function createSabangnetWorkbookBuffer(rows: Array<Record<string, string | number>>): Promise<ArrayBuffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Sheet1')
  const headers = Object.keys(rows[0] ?? {})
  sheet.addRow(headers)
  for (const row of rows) {
    sheet.addRow(headers.map((header) => row[header] ?? ''))
  }
  const buffer = await workbook.xlsx.writeBuffer()
  return buffer instanceof ArrayBuffer
    ? buffer
    : Uint8Array.from(buffer as Uint8Array).buffer
}

describe('resolveOutboundSalesAmount', () => {
  it('uses 판매가x수량 when the regular marketplace payment amount is zero', () => {
    expect(resolveOutboundSalesAmount({
      parsedAmount: 0,
      raw: { '판매가x수량': '13,500' },
      marketplaceName: '온채널',
      marketplaceId: 'onchannel',
    })).toBe(13_500)
  })

  it('keeps the payment amount when it is already present', () => {
    expect(resolveOutboundSalesAmount({
      parsedAmount: 12_000,
      raw: { '판매가x수량': '13,500' },
      marketplaceName: '온채널',
      marketplaceId: 'onchannel',
    })).toBe(12_000)
  })

  it.each([
    ['쿠팡 로켓배송(신)', 'coupang-rocket'],
    ['M테이포프(대량)', 'manual-bulk'],
  ])('does not recover separately entered marketplace %s', (marketplaceName, marketplaceId) => {
    expect(resolveOutboundSalesAmount({
      parsedAmount: 0,
      raw: { '판매가x수량': '13,500' },
      marketplaceName,
      marketplaceId,
    })).toBe(0)
  })
})

describe('buildMinimalOutboundRawData', () => {
  it('stores only 송장번호 and strips all other columns including PII', () => {
    expect(buildMinimalOutboundRawData({
      '사방넷 주문번호': 'ORD-1',
      '수령인명': '홍길동',
      '수령인휴대폰': '010-1234-5678',
      '배송지주소': '서울시 강남구',
      '송장번호': '  6985-1561-2840  ',
    })).toEqual({ 송장번호: '6985-1561-2840' })
  })

  it('normalizes 운송장번호 and 운송장 번호 into 송장번호', () => {
    expect(buildMinimalOutboundRawData({ '운송장번호': '1234-5678-9012' })).toEqual({
      송장번호: '1234-5678-9012',
    })
    expect(buildMinimalOutboundRawData({ '운송장 번호': '9999-8888-7777' })).toEqual({
      송장번호: '9999-8888-7777',
    })
  })

  it('returns an empty object when no tracking number exists', () => {
    expect(buildMinimalOutboundRawData({ '송장번호': '   ', '수령인명': '홍길동' })).toEqual({})
  })
})

describe('shouldPersistOutboundReflectionLine', () => {
  it('skips already_reflected excluded lines', () => {
    expect(shouldPersistOutboundReflectionLine({
      reflectionStatus: 'excluded',
      issueCodes: ['already_reflected'],
    })).toBe(false)
  })

  it('keeps ready, blocked, applied, and non-duplicate excluded lines', () => {
    expect(shouldPersistOutboundReflectionLine({ reflectionStatus: 'ready', issueCodes: [] })).toBe(true)
    expect(shouldPersistOutboundReflectionLine({ reflectionStatus: 'blocked', issueCodes: ['sku_unmatched'] })).toBe(true)
    expect(shouldPersistOutboundReflectionLine({ reflectionStatus: 'applied', issueCodes: [] })).toBe(true)
    expect(shouldPersistOutboundReflectionLine({ reflectionStatus: 'excluded', issueCodes: [] })).toBe(true)
  })
})

describe('outbound reflection anti-bloat DB behavior', () => {
  beforeEach(() => {
    dbMocks.execute.mockReset()
    dbMocks.select.mockReset()
    dbMocks.transaction.mockReset()
  })

  it('creates partial index for user_batch_status in ensureOutboundReflectionTables', async () => {
    dbMocks.execute
      .mockResolvedValueOnce([{ exists: false }])
      .mockResolvedValue([])

    await ensureOutboundReflectionTables()

    const ddlCall = dbMocks.execute.mock.calls.find(([arg]) =>
      sqlText(arg).includes('outbound_reflection_lines_user_batch_status_idx'),
    )
    expect(ddlCall).toBeDefined()
    const ddl = sqlText(ddlCall![0])
    expect(ddl).toContain("WHERE reflection_status IN ('ready', 'blocked')")
  })

  it('omits already_reflected excluded rows from line inserts, preserves excluded_rows count, and minimizes raw_data', async () => {
    const fileBuffer = await createSabangnetWorkbookBuffer([
      {
        '사방넷 주문번호': 'SBN-1001',
        '주문번호': 'MKT-1001',
        '쇼핑몰명': '스마트스토어',
        '주문자명': '홍길동',
        '수령자명': '홍길동',
        '수령자주소': '서울시 강남구 테헤란로 1',
        '수령인휴대폰': '010-0000-0000',
        '주문일시': '2026-12-19',
        '사방넷 상품코드': 'SKU-1',
        '상품명': '테스트 상품 1',
        '옵션': '기본',
        '수량': 2,
        '금액(원)': 20000,
        '출고완료일자': '2026-12-20',
        '송장번호': '5555-1111-2222',
      },
      {
        '사방넷 주문번호': 'SBN-1002',
        '주문번호': 'MKT-1002',
        '쇼핑몰명': '스마트스토어',
        '주문자명': '김철수',
        '수령자명': '김철수',
        '수령자주소': '서울시 서초구 서초대로 2',
        '수령인휴대폰': '010-1111-2222',
        '주문일시': '2026-12-19',
        '사방넷 상품코드': 'SKU-1',
        '상품명': '테스트 상품 2',
        '옵션': '기본',
        '수량': 1,
        '금액(원)': 10000,
        '출고완료일자': '2026-12-20',
        '송장번호': '5555-3333-4444',
      },
    ])

    let selectIndex = 0
    dbMocks.select.mockImplementation(() => {
      const idx = selectIndex++
      return {
        from: () => ({
          where: () => Promise.resolve(idx === 0 ? [] : [{ sku: 'SKU-1' }]),
          innerJoin: () => ({
            where: () => Promise.resolve([]),
          }),
        }),
      }
    })

    dbMocks.execute.mockImplementation((query: unknown) => {
      const sql = sqlText(query)
      if (sql.includes('FROM outbound_reflection_batches') && sql.includes('file_hash')) return Promise.resolve([])
      if (sql.includes('FROM outbound_reflection_lines') && sql.includes("reflection_status = 'applied'")) {
        return Promise.resolve([{ sourceKey: 'sbn1001::sku1' }])
      }
      if (sql.includes('FROM sabangnet_review_lines')) return Promise.resolve([])
      if (sql.includes('INSERT INTO outbound_reflection_batches')) return Promise.resolve([{ id: 'batch-1' }])
      return Promise.resolve([])
    })

    const result = await importOutboundReflectionBatch({
      userId: '00000000-0000-0000-0000-000000000001',
      fileName: 'sabangnet.xlsx',
      fileBuffer,
    })

    expect(result.totalRows).toBe(2)
    expect(result.readyRows).toBe(1)
    expect(result.blockedRows).toBe(0)

    const batchInsert = dbMocks.execute.mock.calls.find(([arg]) =>
      sqlText(arg).includes('INSERT INTO outbound_reflection_batches'),
    )
    expect(batchInsert).toBeDefined()
    const batchParams = sqlParams(batchInsert![0])
    // total_rows=2, ready_rows=1, blocked_rows=0, excluded_rows=1
    expect(batchParams).toContain(2)
    expect(batchParams).toContain(1)

    const lineInsert = dbMocks.execute.mock.calls.find(([arg]) =>
      sqlText(arg).includes('INSERT INTO outbound_reflection_lines'),
    )
    expect(lineInsert).toBeDefined()
    const lineParams = sqlParams(lineInsert![0])
    // Only SBN-1002 is inserted; SBN-1001 (already_reflected) is skipped
    expect(lineParams).toContain('SBN-1002')
    expect(lineParams).not.toContain('SBN-1001')
    // raw_data contains ONLY 송장번호, no PII
    expect(lineParams).toContain(JSON.stringify({ 송장번호: '5555-3333-4444' }))
    expect(lineParams.some((p) => typeof p === 'string' && p.includes('김철수'))).toBe(false)
    expect(lineParams.some((p) => typeof p === 'string' && p.includes('010-1111-2222'))).toBe(false)
  })

  it('does not read raw_data in updateOutboundReflectionLine and preserves omitted excluded_rows', async () => {
    let selectIndex = 0
    dbMocks.select.mockImplementation(() => {
      const idx = selectIndex++
      return {
        from: () => ({
          where: () => Promise.resolve(idx === 0 ? [{ sku: 'SKU-FIXED' }] : []),
          innerJoin: () => ({
            where: () => Promise.resolve([]),
          }),
        }),
      }
    })

    const txExecute = vi.fn().mockImplementation((query: unknown) => {
      const sql = sqlText(query)
      if (sql.includes('COUNT(*) FILTER')) {
        return Promise.resolve([{ readyRows: 1, blockedRows: 0, appliedRows: 0, excludedRows: 0 }])
      }
      return Promise.resolve([])
    })

    dbMocks.execute.mockImplementation((query: unknown) => {
      const sql = sqlText(query)
      if (sql.includes('FROM outbound_reflection_lines') && sql.includes("reflection_status <> 'applied'")) {
        return Promise.resolve([{
          id: 'line-1',
          batchId: 'batch-1',
          sourceKey: 'sbn2001::skufixed',
          sourceOrderNumber: 'SBN-2001',
          shipmentDate: '2026-12-20',
          marketplaceName: '스마트스토어',
          marketplaceId: 'smartstore',
          sku: 'OLD-SKU',
          productName: '상품',
          optionText: null,
          quantity: 1,
          salesAmount: 10000,
          shippingFee: 3000,
          marketplaceFee: 500,
          profitAmount: 5000,
          claimType: null,
        }])
      }
      return Promise.resolve([])
    })

    dbMocks.transaction.mockImplementation(async (callback: (tx: { execute: typeof txExecute }) => Promise<unknown>) =>
      callback({ execute: txExecute }),
    )

    const updated = await updateOutboundReflectionLine(
      '00000000-0000-0000-0000-000000000001',
      '00000000-0000-0000-0000-000000000002',
      { sku: 'SKU-FIXED' },
    )

    expect(updated.reflectionStatus).toBe('ready')
    const selectCall = dbMocks.execute.mock.calls.find(([arg]) =>
      sqlText(arg).includes("reflection_status <> 'applied'"),
    )
    expect(selectCall).toBeDefined()
    expect(sqlText(selectCall![0])).not.toContain('raw_data')

    const batchUpdateCall = txExecute.mock.calls.find(([arg]) =>
      sqlText(arg).includes('UPDATE outbound_reflection_batches'),
    )
    expect(batchUpdateCall).toBeDefined()
    expect(sqlText(batchUpdateCall![0])).toContain('GREATEST(')
  })
})
