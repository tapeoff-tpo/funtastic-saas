'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { ArrowDown, ArrowUp, RotateCcw, Save } from 'lucide-react'
import { toast } from 'sonner'
import { navSections, type NavSection } from '@/components/layout/sidebar'
import {
  applySidebarMenuOrder,
  clearSidebarMenuOrderRemote,
  createSidebarMenuOrder,
  fetchSidebarMenuOrder,
  moveSidebarEntry,
  readSidebarMenuOrder,
  saveSidebarMenuOrderRemote,
  SIDEBAR_MENU_ORDER_EVENT,
  syncSidebarMenuOrderCache,
  type SidebarMenuOrder,
} from '@/components/layout/sidebar-menu-order'

export function MenuOrderSettings({ initialOrder }: { initialOrder?: SidebarMenuOrder | null } = {}) {
  const [sections, setSections] = useState<NavSection[]>(() =>
    applySidebarMenuOrder(navSections, initialOrder !== undefined ? initialOrder : readSidebarMenuOrder()),
  )
  const [isPending, startTransition] = useTransition()
  const dirty = useRef(false)
  const movableSections = sections.filter((section) => section.id !== 'dashboard')

  useEffect(() => {
    const sync = () => {
      if (!dirty.current) setSections(applySidebarMenuOrder(navSections, readSidebarMenuOrder()))
    }
    window.addEventListener(SIDEBAR_MENU_ORDER_EVENT, sync)
    if (initialOrder !== undefined) {
      syncSidebarMenuOrderCache(initialOrder)
    } else {
      void fetchSidebarMenuOrder()
        .catch((error) => {
          toast.error(error instanceof Error ? error.message : '계정 메뉴 순서를 불러오지 못했습니다.')
        })
    }
    return () => window.removeEventListener(SIDEBAR_MENU_ORDER_EVENT, sync)
  }, [initialOrder])

  function moveSection(index: number, direction: -1 | 1) {
    if (sections[index]?.id === 'dashboard' || sections[index + direction]?.id === 'dashboard') return
    dirty.current = true
    setSections((current) => moveSidebarEntry(current, index, index + direction))
  }

  function moveItem(sectionId: string, index: number, direction: -1 | 1) {
    dirty.current = true
    setSections((current) => current.map((section) => (
      section.id === sectionId ? { ...section, items: moveSidebarEntry(section.items, index, index + direction) } : section
    )))
  }

  function save() {
    startTransition(async () => {
      try {
        await saveSidebarMenuOrderRemote(createSidebarMenuOrder(sections))
        dirty.current = false
        toast.success('계정별 왼쪽 메뉴 순서를 저장했습니다.')
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '메뉴 순서를 저장하지 못했습니다.')
      }
    })
  }

  function reset() {
    startTransition(async () => {
      try {
        await clearSidebarMenuOrderRemote()
        dirty.current = false
        setSections(applySidebarMenuOrder(navSections, null))
        toast.success('계정별 메뉴 순서를 기본값으로 복원했습니다.')
      } catch (error) {
        toast.error(error instanceof Error ? error.message : '기본 메뉴 순서로 복원하지 못했습니다.')
      }
    })
  }

  return (
    <div className="max-w-3xl space-y-4">
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={reset}
          disabled={isPending}
          className="inline-flex h-9 items-center gap-2 rounded border bg-white px-3 text-sm font-medium hover:bg-gray-50"
        >
          <RotateCcw className="h-4 w-4" />
          기본값 복원
        </button>
        <button
          type="button"
          onClick={save}
          disabled={isPending}
          className="inline-flex h-9 items-center gap-2 rounded bg-gray-900 px-3 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
        >
          <Save className="h-4 w-4" />
          {isPending ? '저장 중' : '저장'}
        </button>
      </div>

      <div className="divide-y rounded border bg-white">
        {sections.map((section, sectionIndex) => (
          <section key={section.id} className="p-4">
            <div className="mb-2 flex items-center gap-2">
              <h2 className="flex-1 text-sm font-semibold">{section.title ?? '대시보드'}</h2>
              {section.id !== 'dashboard' && (
                <OrderButtons
                  label={`${section.title} 그룹`}
                  index={movableSections.indexOf(section)}
                  count={movableSections.length}
                  onMove={(direction) => moveSection(sectionIndex, direction)}
                />
              )}
            </div>
            <div className="divide-y rounded border">
              {section.items.map((item, itemIndex) => {
                const Icon = item.icon
                return (
                  <div key={item.href} className="flex min-h-10 items-center gap-2 px-3">
                    <Icon className="h-4 w-4 text-gray-500" />
                    <span className="flex-1 text-sm">{item.label}</span>
                    <OrderButtons
                      label={item.label}
                      index={itemIndex}
                      count={section.items.length}
                      onMove={(direction) => moveItem(section.id, itemIndex, direction)}
                    />
                  </div>
                )
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

function OrderButtons({
  label,
  index,
  count,
  onMove,
}: {
  label: string
  index: number
  count: number
  onMove: (direction: -1 | 1) => void
}) {
  return (
    <div className="flex gap-1">
      <button
        type="button"
        onClick={() => onMove(-1)}
        disabled={index === 0}
        title={`${label} 위로 이동`}
        aria-label={`${label} 위로 이동`}
        className="flex h-7 w-7 items-center justify-center rounded border bg-white hover:bg-gray-50 disabled:opacity-30"
      >
        <ArrowUp className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={() => onMove(1)}
        disabled={index === count - 1}
        title={`${label} 아래로 이동`}
        aria-label={`${label} 아래로 이동`}
        className="flex h-7 w-7 items-center justify-center rounded border bg-white hover:bg-gray-50 disabled:opacity-30"
      >
        <ArrowDown className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}
