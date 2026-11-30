// Friendly Pro hint (launch plan 3.2). The cut itself lives in @shared/features; the web server
// refuses the same operations (ProRequired), so this only spares a round trip and the error toast.

import { toast } from 'sonner'
import { allowed, proHint, type FeatureId, type Plan } from '@shared/features'
import { host } from '@/lib/host'
import { get, rpc, set } from '@/state/store'

export function plan(): Plan | null {
  return get().hello?.plan ?? null
}

export function notifyPro(feature: FeatureId): void {
  const web = !host().desktop
  toast(proHint(feature), {
    id: `pro-${feature}`,
    duration: 8000,
    action: web
      ? { label: 'Pro testen', onClick: () => void host().openExternal(new URL('/account', window.location.href).href) }
      : undefined
  })
}

/** true when the feature may be used; otherwise shows the hint and returns false. */
export function proGate(feature: FeatureId): boolean {
  if (allowed(plan(), feature)) return true
  notifyPro(feature)
  return false
}

/** Ask the server for the current plan (after a purchase or an expiry in another tab). */
export async function refreshPlan(): Promise<void> {
  const hello = get().hello
  if (!hello?.plan) return
  try {
    const next = await rpc().call<Plan>('plan')
    const cur = get().hello
    if (cur && JSON.stringify(cur.plan) !== JSON.stringify(next)) set({ hello: { ...cur, plan: next } })
  } catch {
    /* offline: keep the last known plan, the server decides anyway */
  }
}
