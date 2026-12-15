'use client'

import Link, { useLinkStatus } from 'next/link'
import { useEffect, useState, type ComponentProps } from 'react'

type MenuLinkProps = Omit<ComponentProps<typeof Link>, 'prefetch' | 'onMouseEnter' | 'onMouseLeave' | 'onFocus' | 'onBlur'>

function NavigationStatus() {
  const { pending } = useLinkStatus()
  return <span className="ml-auto shrink-0" role="status">
    {pending && <>
      <span aria-hidden="true" className="block size-2 animate-pulse rounded-full bg-sky-500" />
      <span className="sr-only">화면을 여는 중</span>
    </>}
  </span>
}

export function MenuLink({ children, ...props }: MenuLinkProps) {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [hoverIntent, setHoverIntent] = useState(false)

  useEffect(() => {
    if (!hovered || focused) return
    const timer = window.setTimeout(() => setHoverIntent(true), 180)
    return () => window.clearTimeout(timer)
  }, [hovered, focused])

  return <Link
    {...props}
    prefetch={(hovered && hoverIntent) || focused ? null : false}
    onMouseEnter={() => setHovered(true)}
    onMouseLeave={() => { setHovered(false); setHoverIntent(false) }}
    onFocus={() => setFocused(true)}
    onBlur={() => setFocused(false)}
  >
    {children}
    <NavigationStatus />
  </Link>
}
