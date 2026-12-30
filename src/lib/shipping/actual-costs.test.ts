import ExcelJS from 'exceljs'
import { PgDialect } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const dbMocks = vi.hoisted(() => ({
  execute: vi.fn(),
  select: vi.fn(),
  insert: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  db: {
    execute: dbMocks.execute,
    select: dbMocks.select,
    insert: dbMocks.insert,
  },
}))

import {
  ensureActualShippingCostsTable,
  importActualShippingCosts,
  parseActualShippingCostWorkbook,
} from './actual-costs'

function sqlText(query: unknown): string {
  return new PgDialect().sqlToQuery(query as Parameters<PgDialect['sqlToQuery']>[0]).sql
}

async function createWorkbookBuffer(rows: Array<Record<string, string | number>>): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Sheet1')
  const headers = Object.keys(rows[0] ?? {})
  ws.addRow(headers)
  for (const row of rows) {
    ws.addRow(headers.map((header) => row[header] ?? ''))
  }
  const buffer = await wb.xlsx.writeBuffer()
  return buffer instanceof ArrayBuffer
    ? buffer
    : Uint8Array.from(buffer as Uint8Array).buffer
}

describe('actual shipping costs anti-bloat behavior', () => {
  beforeEach(() => {
    dbMocks.execute.mockReset()
    dbMocks.select.mockReset()
    dbMocks.insert.mockReset()
  })

  it('recognizes CJGLS 박스타입 header into packageType', async () => {
    const fileBuffer = await createWorkbookBuffer([
      {
        운송장번호: '6985-1561-2840',
        운임: 2100,
        박스타입: '극소',
        수량: 1,
        수하인: '홍길동',
        전화번호: '010-1234-5678',
      },
      {
        운송장번호: '6985-1561-2841',
        운임: 3200,
        박스타입: '중',
        수량: 2,
        수하인: '김철수',
        전화번호: '010-9876-5432',
      },
    ])

    const parsed = await parseActualShippingCostWorkbook('CJGLS', fileBuffer)
    expect(parsed.errors).toHaveLength(0)
    expect(parsed.rows).toHaveLength(2)
    expect(parsed.rows[0]?.packageType).toBe('극소')
    expect(parsed.rows[1]?.packageType).toBe('중')
  })

  it('stores empty rawData {} in DB on insert and conflict update while keeping packageType', async () => {
    const fileBuffer = await createWorkbookBuffer([
      {
        운송장번호: '6985-1561-2840',
        운임: 2100,
        박스타입: '극소',
        수량: 1,
        수하인: '홍길동',
        주소: '서울시 강남구',
      },
    ])

    const insertedBatches: Array<Array<Record<string, unknown>>> = []
    let conflictSetArg: Record<string, unknown> | undefined

    dbMocks.execute.mockResolvedValue([{ count: '0' }])
    dbMocks.select.mockReturnValue({
      from: () => ({
        where: () => Promise.resolve([]),
      }),
    })
    dbMocks.insert.mockReturnValue({
      values: (rows: Array<Record<string, unknown>>) => {
        insertedBatches.push(rows)
        return {
          onConflictDoUpdate: (config: { set: Record<string, unknown> }) => {
            conflictSetArg = config.set
            return Promise.resolve([])
          },
        }
      },
    })

    const result = await importActualShippingCosts({
      userId: '00000000-0000-0000-0000-000000000001',
      carrierId: 'CJGLS',
      fileBuffer,
      sourceFileName: 'cjgls.xlsx',
    })

    expect(result.imported).toBe(1)
    expect(insertedBatches).toHaveLength(1)
    expect(insertedBatches[0]?.[0]?.packageType).toBe('극소')
    expect(insertedBatches[0]?.[0]?.rawData).toEqual({})
    expect(conflictSetArg?.rawData).toBeDefined()
    expect(sqlText(conflictSetArg?.rawData)).toBe("'{}'::jsonb")
  })

  it('creates partial indexes for shipment_id and order_id in ensureActualShippingCostsTable', async () => {
    dbMocks.execute.mockResolvedValue([])

    await ensureActualShippingCostsTable()

    const statements = dbMocks.execute.mock.calls.map(([arg]) => sqlText(arg))
    const shipmentIdx = statements.find((s) => s.includes('actual_shipping_costs_shipment_idx'))
    const orderIdx = statements.find((s) => s.includes('actual_shipping_costs_order_idx'))

    expect(shipmentIdx).toContain('WHERE shipment_id IS NOT NULL')
    expect(orderIdx).toContain('WHERE order_id IS NOT NULL')
  })

  it('matches normalized tracking numbers against applied Sabangnet outbound data', async () => {
    const fileBuffer = await createWorkbookBuffer([{ 운송장번호: '6022-6519-5634', 운임: 2500 }])
    dbMocks.execute.mockImplementation(async (query) => {
      const statement = sqlText(query)
      if (statement.includes('FROM outbound_reflection_lines') && statement.includes('AS tracking')) {
        expect(statement).toContain("reflection_status = 'applied'")
        return [{ tracking: '602265195634' }]
      }
      return [{ count: '0' }]
    })
    dbMocks.select.mockReturnValue({ from: () => ({ where: () => Promise.resolve([]) }) })
    dbMocks.insert.mockReturnValue({ values: () => ({ onConflictDoUpdate: async () => [] }) })

    const result = await importActualShippingCosts({ userId: '00000000-0000-0000-0000-000000000001', carrierId: 'CJGLS', fileBuffer })
    expect(result.shipmentMatched).toBe(1)
    expect(result.unmatched).toBe(0)
    expect(result.shipmentMatchedRows[0].reason).toContain('확정된 사방넷 출고자료')
  })
})
