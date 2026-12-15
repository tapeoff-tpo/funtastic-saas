import type { QuoteWorkspaceClient } from './store'

export const CLIENT_PAGE_SIZES = [30, 50, 100] as const
export const DEFAULT_CLIENT_PAGE_SIZE = 30
export type ClientPageSize = typeof CLIENT_PAGE_SIZES[number]
export type ClientStatus = 'all' | 'active' | 'dormant'
export type ClientPaginationInput = { page?: unknown; pageSize?: unknown; search?: unknown; group?: unknown; status?: unknown }
export type ClientPagination = { page: number; pageSize: ClientPageSize; search: string; group: string | undefined; status?: ClientStatus }
export type ClientGroupOption = { value: string; count: number }
export type QuoteClientPage = {
  clients: QuoteWorkspaceClient[]
  total: number
  page: number
  pageSize: ClientPageSize
  totalPages: number
}

export function normalizeClientPagination(input: ClientPaginationInput = {}): ClientPagination {
  const page = Number(input.page)
  const pageSize = Number(input.pageSize)
  return {
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
    pageSize: CLIENT_PAGE_SIZES.includes(pageSize as ClientPageSize) ? pageSize as ClientPageSize : DEFAULT_CLIENT_PAGE_SIZE,
    search: typeof input.search === 'string' ? input.search.trim().slice(0, 1_000) : '',
    ...(input.status === 'active' || input.status === 'dormant' ? { status: input.status } : {}),
    group: typeof input.group === 'string' ? input.group : undefined,
  }
}

export function escapeClientSearch(search: string): string {
  return search.replace(/[\\%_]/g, '\\$&')
}
