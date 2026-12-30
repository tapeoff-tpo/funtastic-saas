import { describe, expect, it } from 'vitest'
import { parseShortMeetingStockList } from './short-meeting-stock-list'

describe('short meeting stock list', () => {
  it('finds the live list below its notes and matches exact SKU with dates', () => {
    const list = parseShortMeetingStockList('안내,,,,,\n품절날짜,상품명,옵션,상품코드1,상품코드2,입고일정\n11월 1일,상품,옵션,123,001234-0001,"(11월 20일, 입고예정)"\n11월 2일,상품,옵션,123,001234-0001,(일시품절)')
    expect(list.get('001234-0001')).toBe('11월 1일 (11월 20일, 입고예정) / 11월 2일 (일시품절)')
  })

  it('normalizes multiline/extra spaces in Daouoffice E/F columns and preserves ETA text', () => {
    const csv = [
      '*현지사정 및 세관통관의 문제로 입고예정 날짜 연장될 수 있습니다.,,,,,',
      '품절날짜,상품명,옵션,상품코드1,상품코드2,입고일정',
      '12월 14일,폴루아 심플 파일꽂이,넓은형,1207, 111723-0002 ,"(12월 31일\n  입고예정)"',
      '12월 28일,모듈러 내열유리 찜기,1.5L,1305,111973-0003,(1월 8일 입고예정)',
    ].join('\n')
    const list = parseShortMeetingStockList(csv)
    expect(list.get('111723-0002')).toBe('12월 14일 (12월 31일 입고예정)')
    expect(list.get('111973-0003')).toBe('12월 28일 (1월 8일 입고예정)')
  })

  it('rejects an unexpected response instead of reporting no sold-out products', () => {
    expect(() => parseShortMeetingStockList('<html>sign in</html>')).toThrow()
  })
})
