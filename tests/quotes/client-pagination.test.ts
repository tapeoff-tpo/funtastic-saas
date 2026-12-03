import { describe, expect, it } from 'vitest'
import { escapeClientSearch, normalizeClientPagination } from '@/lib/quotes/client-pagination'

describe('client directory pagination input', () => {
  it('defaults to the first 30 clients and trims the search', () => {
    expect(normalizeClientPagination()).toEqual({ page: 1, pageSize: 30, search: '', group: undefined })
    expect(normalizeClientPagination({ page: '3', pageSize: '50', search: '  펀타  ' }))
      .toEqual({ page: 3, pageSize: 50, search: '펀타', group: undefined })
  })

  it('accepts only the supported page sizes and valid positive integer pages', () => {
    for (const pageSize of [30, 50, 100]) expect(normalizeClientPagination({ pageSize }).pageSize).toBe(pageSize)
    for (const pageSize of [0, -1, 20, 50000, 'all', null]) expect(normalizeClientPagination({ pageSize }).pageSize).toBe(30)
    for (const page of [-1, 0, 1.5, 'bad', Number.MAX_SAFE_INTEGER + 1]) expect(normalizeClientPagination({ page }).page).toBe(1)
  })

  it('treats LIKE wildcards and escape characters as literal search text', () => {
    expect(escapeClientSearch('100%_\\')).toBe('100\\%\\_\\\\')
  })

  it('distinguishes all groups from ungrouped and preserves exact source group text', () => {
    for (const group of [undefined, null, 1]) expect(normalizeClientPagination({ group }).group).toBeUndefined()
    for (const group of ['', ' 펀타스틱 회원 ', 'A/B', 'A_B']) expect(normalizeClientPagination({ group }).group).toBe(group)
  })
})
