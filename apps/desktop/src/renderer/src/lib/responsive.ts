import { useSyncExternalStore } from 'react'
import { host } from './host'

const compactQuery = '(width < 768px)'
const shortLandscapeQuery = '(width < 1024px) and (height < 500px) and (orientation: landscape)'
const touchQuery = '(any-pointer: coarse) and (not (any-pointer: fine))'

function subscribe(change: () => void) {
  const queries = [compactQuery, shortLandscapeQuery, touchQuery].map((query) => window.matchMedia(query))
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
