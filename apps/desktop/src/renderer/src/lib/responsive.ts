import { useSyncExternalStore } from 'react'
import { host } from './host'

const compactQuery = '(width < 768px)'
const touchQuery = '(any-pointer: coarse) and (not (any-pointer: fine))'

function subscribe(change: () => void) {
  const queries = [compactQuery, touchQuery].map((query) => window.matchMedia(query))
  queries.forEach((query) => query.addEventListener('change', change))
  return () => queries.forEach((query) => query.removeEventListener('change', change))
}

export function compactWeb(): boolean {
  return !host().desktop && window.matchMedia?.(compactQuery).matches === true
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
