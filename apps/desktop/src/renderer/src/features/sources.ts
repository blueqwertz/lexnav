// Outage messages per data source (plan 4.1): the bridge knows which source failed recently
// (op `sources`); a failing call triggers a check, and while something is down the app keeps
// checking. Transitions are toasted ("Findok derzeit nicht erreichbar" / "… wieder erreichbar"),
// the status bar shows what is down.

import { notify } from '@/lib/notify'
import { get, rpc, set } from '@/state/store'

export const POLL_MS = 20_000

let timer: ReturnType<typeof setTimeout> | null = null
let pending: Promise<void> | null = null

export function downText(src: string): string {
  return `${src} derzeit nicht erreichbar`
}

/** Ask the bridge which sources are down; toast changes. */
export function checkSources(): Promise<void> {
  if (pending) return pending
  pending = rpc()
    .call<{ down: string[] }>('sources', {}, { timeoutMs: 10_000 })
    .then((r) => applyDown(r.down ?? []))
    .catch(() => {})
    .finally(() => {
      pending = null
      schedule()
    })
  return pending
}

export function applyDown(down: string[]): void {
  const before = get().down
  for (const src of down)
    if (!before.includes(src))
      notify('Gespeicherte Dokumente bleiben lesbar; LexNav versucht es automatisch wieder.', 'error', downText(src))
  for (const src of before) if (!down.includes(src)) notify(`${src} wieder erreichbar`, 'info')
  if (down.join('\u0000') !== before.join('\u0000')) set({ down })
}

function schedule(): void {
  if (timer) clearTimeout(timer)
  timer = get().down.length ? setTimeout(() => void checkSources(), POLL_MS) : null
}

/** Rpc error hook: any failed call may be an outage → check soon (coalesced). */
export function onRpcError(): void {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => void checkSources(), 300)
}

export function stopSourceChecks(): void {
  if (timer) clearTimeout(timer)
  timer = null
  pending = null
}
