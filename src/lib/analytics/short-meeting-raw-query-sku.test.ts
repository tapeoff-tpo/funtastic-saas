import { describe, expect, it } from 'vitest'
import { queryShortMeetingRawData } from './short-meeting-raw-query'

const defaults = { search: '', sort: 'row' as const, direction: 'ascending' as const, page: 1 }

describe('원본 주문의 상품코드 필터', () => {
  it('새 원본의 표시 형식 대신 집계 SKU를 정확히 사용하고 유사한 코드는 포함하지 않는다', () => {
    const raw = { headers: ['사방넷 상품코드', '주문번호'], rows: [
      { rowNumber: 2, cells: ['000123', '주문1'], excludedReason: null, aggregateSku: '123' },
      { rowNumber: 3, cells: ['123', '주문2'], excludedReason: null, aggregateSku: '1234' },
      { rowNumber: 4, cells: ['1234', '주문3'], excludedReason: null, aggregateSku: '123' },
    ] }
    const result = queryShortMeetingRawData(raw, { ...defaults, sku: '123', itemSkus: ['123', '1234'] })
    expect(result.rows.map((row) => row.rowNumber)).toEqual([2, 4])
    expect(result.skuFilterWarning).toBeNull()
  })

  it('구 원본의 숫자 표시형식은 가능한 SKU가 하나일 때만 복원한다', () => {
    const raw = { headers: [' 사방넷 상품코드 ', '주문번호'], rows: [
      { rowNumber: 2, cells: ['000123', '주문1'], excludedReason: null },
      { rowNumber: 3, cells: ['1,234', '주문2'], excludedReason: null },
      { rowNumber: 4, cells: ['00123', '주문3'], excludedReason: '수량 오류' },
      { rowNumber: 5, cells: ['123', '주문4'], excludedReason: '수량 오류' },
    ] }
    const result = queryShortMeetingRawData(raw, { ...defaults, sku: '123', itemSkus: ['123', '1234'] })
    expect(result.rows.map((row) => row.rowNumber)).toEqual([2, 5])
    expect(result.skuFilterWarning).toMatch(/이전 주문서/)
  })

  it('구 원본에서 서로 다른 코드의 숫자 표시가 겹치면 임의로 선택하지 않고 경고한다', () => {
    const raw = { headers: ['사방넷 상품코드'], rows: [
      { rowNumber: 2, cells: ['000123'], excludedReason: null },
      { rowNumber: 3, cells: ['123'], excludedReason: null },
      { rowNumber: 4, cells: ['123'], excludedReason: null, aggregateSku: '123' },
    ] }
    const result = queryShortMeetingRawData(raw, { ...defaults, sku: '123', itemSkus: ['123', '000123'] })
    expect(result.rows.map((row) => row.rowNumber)).toEqual([4])
    expect(result.skuFilterWarning).toMatch(/구분할 수 없습니다/)
  })

  it('구 원본의 코드 열을 찾지 못하면 경고하며 다른 열의 문자열을 상품코드로 오인하지 않는다', () => {
    const raw = { headers: ['주문번호', '상품명'], rows: [{ rowNumber: 2, cells: ['123', '123'], excludedReason: null }] }
    const result = queryShortMeetingRawData(raw, { ...defaults, sku: '123', itemSkus: ['123'] })
    expect(result.rows).toHaveLength(0)
    expect(result.skuFilterWarning).toMatch(/상품코드 열/)
  })

  it('구 원본의 지수 표시 등으로 결과가 없어도 확인 필요 경고를 표시한다', () => {
    const raw = { headers: ['사방넷 상품코드'], rows: [{ rowNumber: 2, cells: ['1.23E+5'], excludedReason: null }] }
    const result = queryShortMeetingRawData(raw, { ...defaults, sku: '123000', itemSkus: ['123000'] })
    expect(result.rows).toHaveLength(0)
    expect(result.skuFilterWarning).toMatch(/이전 주문서/)
  })

  it('상품 필터와 별도의 원본 검색을 함께 적용한 후 정렬 및 페이지를 처리한다', () => {
    const raw = { headers: ['사방넷 상품코드', '주문번호'], rows: [
      { rowNumber: 2, cells: ['AB', '고객A'], excludedReason: null, aggregateSku: 'AB' },
      { rowNumber: 3, cells: ['AB', '고객B'], excludedReason: null, aggregateSku: 'AB' },
      { rowNumber: 4, cells: ['AB2', '고객A'], excludedReason: null, aggregateSku: 'AB2' },
    ] }
    const result = queryShortMeetingRawData(raw, { ...defaults, sku: 'AB', itemSkus: ['AB', 'AB2'], search: '고객A', page: 2, direction: 'descending' })
    expect(result).toMatchObject({ totalRows: 3, filteredRows: 1, page: 1 })
    expect(result.rows.map((row) => row.rowNumber)).toEqual([2])
  })
})
