'use client'

import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { getIntegrationInfo, type IntegrationMethod } from '@/lib/marketplace/integration-methods'
import type { ConnectionDisplayStatus } from '@/lib/marketplace/connection-state'
import { ConnectionRow } from './edit-button'

export interface ConnectionListItem {
  id: string
  marketplaceId: string
  marketplaceName: string
  storeAlias: string
  displayName: string
  status: string
  displayStatus: ConnectionDisplayStatus
  isManual: boolean
  isApiPausedExcel: boolean
  isHidden: boolean
  hasVaultSecrets: boolean
  integrationMethod: IntegrationMethod
  linkedMarketplaces: string[]
}

interface ConnectionListProps {
  connections: ConnectionListItem[]
  pageSize?: number
}

type FilterKey = 'all' | 'api' | 'hub' | 'rpa' | 'excel' | 'paused_excel' | 'hidden' | 'error'

const METHOD_ORDER: Record<IntegrationMethod, number> = {
  api: 0,
  hub: 1,
  rpa: 2,
  excel: 3,
}

const DISPLAY_STATUS_SEARCH_TERMS: Record<ConnectionDisplayStatus, string> = {
  connected: '연결됨',
  error: '오류',
  expired: '만료됨',
  paused_excel: 'API 중지 엑셀 전용',
  hidden: '목록 숨김 미연결',
  disconnected: '미연결',
}

function matchesFilter(connection: ConnectionListItem, filter: FilterKey): boolean {
  if (filter === 'all') return true
  if (filter === 'paused_excel') return connection.isApiPausedExcel
  if (filter === 'hidden') return connection.isHidden
  if (filter === 'error') return connection.displayStatus === 'error'
  return connection.integrationMethod === filter
}

export function ConnectionList({ connections, pageSize = 10 }: ConnectionListProps) {
  const [page, setPage] = useState(0)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<FilterKey>('all')
  const counts = useMemo(() => ({
    all: connections.length,
    api: connections.filter((connection) => connection.integrationMethod === 'api').length,
    hub: connections.filter((connection) => connection.integrationMethod === 'hub').length,
    rpa: connections.filter((connection) => connection.integrationMethod === 'rpa').length,
    excel: connections.filter((connection) => connection.integrationMethod === 'excel').length,
    paused_excel: connections.filter((connection) => connection.isApiPausedExcel).length,
    hidden: connections.filter((connection) => connection.isHidden).length,
    error: connections.filter((connection) => connection.displayStatus === 'error').length,
  }), [connections])
  const filteredConnections = useMemo(() => {
    const query = search.trim().toLowerCase()
    return connections
      .filter((connection) => matchesFilter(connection, filter))
      .filter((connection) => {
        if (!query) return true
        return [
          connection.marketplaceId,
          connection.marketplaceName,
          connection.storeAlias,
          connection.displayName,
          connection.status,
          connection.displayStatus,
          DISPLAY_STATUS_SEARCH_TERMS[connection.displayStatus],
          ...connection.linkedMarketplaces,
        ].some((value) => value.toLowerCase().includes(query))
      })
  }, [connections, filter, search])
  const sortedConnections = useMemo(
    () => [...filteredConnections].sort((a, b) => {
      const methodDiff = METHOD_ORDER[a.integrationMethod] - METHOD_ORDER[b.integrationMethod]
      if (methodDiff !== 0) return methodDiff
      return a.displayName.localeCompare(b.displayName, 'ko-KR')
    }),
    [filteredConnections],
  )
  const totalPages = Math.max(1, Math.ceil(sortedConnections.length / pageSize))
  const currentPage = Math.min(page, totalPages - 1)
  const visibleConnections = sortedConnections.slice(currentPage * pageSize, currentPage * pageSize + pageSize)
  const filterButtons: { key: FilterKey; label: string; count: number }[] = [
    { key: 'all', label: '전체', count: counts.all },
    { key: 'api', label: 'API', count: counts.api },
    { key: 'hub', label: '연동몰', count: counts.hub },
    { key: 'rpa', label: 'RPA', count: counts.rpa },
    { key: 'excel', label: '엑셀', count: counts.excel },
    { key: 'paused_excel', label: 'API 중지 · 엑셀 전용', count: counts.paused_excel },
    { key: 'hidden', label: '목록 숨김', count: counts.hidden },
    { key: 'error', label: '오류', count: counts.error },
  ]

  return (
    <section className="overflow-hidden rounded-lg border bg-white">
      <div className="border-b bg-muted/30 px-4 py-3">
        <div className="flex flex-col gap-3">
          <div>
            <h2 className="text-lg font-semibold">연결된 마켓플레이스</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              검색과 연동 방식·상태 필터로 필요한 연결만 빠르게 확인합니다. 기존 주문이 있는 API 연결은 삭제 대신 &apos;API 중지 (엑셀 전용)&apos; 또는 &apos;목록 숨김&apos;으로 안전하게 전환할 수 있습니다.
            </p>
          </div>
          <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              {filterButtons.map((button) => (
                <button
                  key={button.key}
                  type="button"
                  onClick={() => {
                    setFilter(button.key)
                    setPage(0)
                  }}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                    filter === button.key
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'bg-background text-muted-foreground hover:bg-muted'
                  }`}
                >
                  {button.label} {button.count}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <input
                type="search"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value)
                  setPage(0)
                }}
                placeholder="마켓명, 계정명, 하위몰 검색"
                className="h-8 w-full rounded-md border bg-background px-3 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring lg:w-64"
              />
              <span className="whitespace-nowrap rounded-full bg-background px-2 py-1 text-xs font-medium text-muted-foreground">
                {sortedConnections.length}/{connections.length}개
              </span>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2"
              disabled={currentPage === 0}
              onClick={() => setPage((value) => Math.max(0, value - 1))}
            >
              ←
            </Button>
            <span className="min-w-12 text-center">
              {currentPage + 1}/{totalPages}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2"
              disabled={currentPage >= totalPages - 1}
              onClick={() => setPage((value) => Math.min(totalPages - 1, value + 1))}
            >
              →
            </Button>
          </div>
        </div>
      </div>
      <div className="divide-y">
        {visibleConnections.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-muted-foreground">
            조건에 맞는 연결이 없습니다.
          </div>
        ) : visibleConnections.map((connection) => {
          const info = getIntegrationInfo(connection.integrationMethod)

          return (
            <div key={connection.id} className="grid gap-0 md:grid-cols-[120px_1fr]">
              <div className="flex items-center border-b bg-muted/20 px-4 py-2 md:border-b-0 md:border-r">
                <span className="rounded-full bg-background px-2 py-0.5 text-xs font-medium text-muted-foreground">
                  {info.label}
                </span>
              </div>
              <ConnectionRow
                connectionId={connection.id}
                marketplaceName={connection.marketplaceName}
                storeAlias={connection.storeAlias}
                displayName={connection.displayName}
                displayStatus={connection.displayStatus}
                isManual={connection.isManual}
                isApiPausedExcel={connection.isApiPausedExcel}
                isHidden={connection.isHidden}
                hasVaultSecrets={connection.hasVaultSecrets}
                integrationMethod={connection.integrationMethod}
                linkedMarketplaces={connection.linkedMarketplaces}
              />
            </div>
          )
        })}
      </div>
    </section>
  )
}
