// Watchlist: W (§), Gesetz beobachten, Prüfung beim Start, Übersicht (Strg+W).

import { errText } from '@/lib/rpc'
import { notify } from '@/lib/notify'
import { closeDialog, get, pane, pushDialog, rpc, set } from '@/state/store'
import type { Watch, Law } from '@shared/types'
import { openLaw } from './open'
import { normDoc, openDiffIds } from './versions'

export function setWatches(list: Watch[]): void {
  set({ watches: list, watchChanged: list.filter((w) => w.changed).length })
}

export function watchToggle(pid: number, law = false): void {
  const p = pane(pid)
  if (!p) return
  if (p.fassung || p.vview) return notify('Beobachten geht nur in der geltenden Fassung (Esc bzw. § neu öffnen)', 'warning')
  const data: Record<string, unknown> = {}
  if (law) {
    if (!p.session || p.session.law.source !== 'ris') return notify('Beobachten geht für Bundesrecht (RIS)', 'warning')
    data.key = p.session.key
    data.law = true
  } else {
    const d = normDoc(p)
    if (!d) return notify('Beobachten geht für Bestimmungen eines Gesetzes (§ / Artikel)', 'warning')
    data.doc_id = d.doc_id
  }
  rpc()
    .call<{ watching: boolean; label: string; list: Watch[] }>('watch_toggle', data)
    .then((r) => {
      setWatches(r.list)
      notify(r.watching ? `${r.label} wird beobachtet (Strg+W: Watchlist)` : `${r.label} nicht mehr beobachtet`, 'info')
    })
    .catch((e) => notify(errText(e), 'error'))
}

/** At start (asynchronous): changed → badge + toast. */
export function watchCheck(force: boolean): Promise<void> {
  return rpc()
    .call<{ list: Watch[]; changed: number }>('watch_check', { force }, { timeoutMs: 0 })
    .then((r) => {
      const before = get().watchChanged
      setWatches(r.list)
      const n = get().watchChanged
      if (n > 0 && n !== before) notify(`${n} beobachtete Bestimmung(en) geändert – Strg+W`, 'warning', 'Watchlist')
      else if (force) notify('Watchlist geprüft', 'info')
    })
    .catch(() => {})
}

export function openWatchlist(): void {
  pushDialog({ type: 'watchlist' })
  void rpc()
    .call<Watch[]>('watch_list')
    .then(setWatches)
    .catch(() => {})
}

export function watchRemove(id: number): void {
  void rpc().call<Watch[]>('watch_remove', { id }).then(setWatches).catch((e) => notify(errText(e), 'error'))
}

export function watchSeen(id: number): Promise<void> {
  return rpc()
    .call<Watch[]>('watch_seen', { id })
    .then(setWatches)
    .catch(() => {})
}

/** Enter in the watchlist: changed § → diff old → new; otherwise open it. */
export function watchOpen(pid: number, w: Watch): void {
  closeDialog()
  void watchSeen(w.id)
  const law: Law = { gesetzesnummer: w.gesetzesnummer, label: w.label, source: 'ris' }
  if (w.kind === 'norm' && w.changed && w.old_doc_id && w.new_doc_id && w.old_doc_id !== w.new_doc_id) {
    return openDiffIds(pid, w.old_doc_id, w.new_doc_id, w.section ?? '', `${w.label} · geändert seit letztem Besuch · ${w.detail}`)
  }
  if (w.kind === 'norm' && w.new_doc_id) return void openLaw(pid, law, null, w.new_doc_id, false)
  void openLaw(pid, law, null, '', true)
}
