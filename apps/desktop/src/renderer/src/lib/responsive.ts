import { useSyncExternalStore } from 'react'
import { host } from './host'

const compactQuery = '(width < 768px)'
const shortLandscapeQuery = '(width < 1024px) and (height < 500px) and (orientation: landscape)'
const touchQuery = '(any-pointer: coarse) and (not (any-pointer: fine))'
const summarySidebarQuery = '(min-width: 1080px)'

function subscribe(change: () => void) {
  const queries = [compactQuery, shortLandscapeQuery, touchQuery, summarySidebarQuery].map((query) => window.matchMedia(query))
  queries.forEach((query) => query.addEventListener('change', change))
  return () => queries.forEach((query) => query.removeEventListener('change', change))
}

export function compactWeb(): boolean {
  return !host().desktop && (
    window.matchMedia?.(compactQuery).matches === true ||
    (touchWeb() && window.matchMedia?.(shortLandscapeQuery).matches === true)
  )
}

function touchWeb(): boolean {
  return !host().desktop && window.matchMedia?.(touchQuery).matches === true
}

export function useCompactWeb(): boolean {
  return useSyncExternalStore(subscribe, compactWeb)
}

export function useTouchWeb(): boolean {
  return useSyncExternalStore(subscribe, touchWeb)
}

export function useSummarySidebar(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(summarySidebarQuery).matches)
}
