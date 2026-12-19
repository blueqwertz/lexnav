// Desktop update notices. The main process checks (src/main/updater.ts); here the renderer
// shows what it found: a toast with a download link (macOS, portable) or a restart button
// (Windows setup), and the result of a manual check from the menu or the settings.

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { UpdateState } from '@shared/ipc'
import { host } from '@/lib/host'
import { notify } from '@/lib/notify'
import { errText } from '@/lib/rpc'
import { saveSplit } from './split'
import { saveView } from './tabs'

const TOAST_ID = 'lexnav-update'
/** phase:version pairs already announced in this window, so a toast does not come back every 6 h */
const shown = new Set<string>()

export function installUpdate(): void {
  saveView(true)
  saveSplit(true)
  setTimeout(() => host().desktop?.installUpdate(), 150)
}

/** toast for a found or downloaded update; once per version unless `again` */
export function announceUpdate(s: UpdateState, again = false): void {
  if ((s.phase !== 'available' && s.phase !== 'ready') || !s.version) return
  const key = `${s.phase}:${s.version}`
  if (shown.has(key) && !again) return
  shown.add(key)
  if (s.phase === 'ready') {
    toast(`LexNav ${s.version} ist bereit`, {
      id: TOAST_ID,
      description: 'Das Update wird beim nächsten Beenden installiert.',
      duration: Infinity,
      action: { label: 'Jetzt neu starten', onClick: installUpdate }
    })
    return
  }
  const url = s.url
  toast(`LexNav ${s.version} ist verfügbar`, {
    id: TOAST_ID,
    description: `Installiert ist ${s.current}. Die neue Version liegt auf GitHub zum Download bereit.`,
    duration: Infinity,
    action: url ? { label: 'Herunterladen', onClick: () => void host().openExternal(url) } : undefined
  })
}

/** start of the desktop app: show what the automatic check finds */
export function watchUpdates(): () => void {
  const desktop = host().desktop
  if (!desktop) return () => {}
  void desktop.updateState().then((s) => announceUpdate(s)).catch(() => {})
  return desktop.onUpdate((s) => announceUpdate(s))
}

/** menu command "Nach Updates suchen …" */
export async function checkForUpdates(): Promise<UpdateState | null> {
  const desktop = host().desktop
  if (!desktop) return null
  const before = await desktop.updateState()
  if (before.mode === 'off') {
    notify('Updates gibt es nur in der installierten App.', 'info')
    return before
  }
  if (before.phase === 'ready') {
    announceUpdate(before, true)
    return before
  }
  const pending = toast.loading('Suche nach Updates …', { id: TOAST_ID })
  let s: UpdateState
  try {
    s = await desktop.checkUpdate()
  } catch (e) {
    s = { ...before, phase: 'error', error: errText(e) }
  }
  toast.dismiss(pending)
  if (s.phase === 'none') notify(`LexNav ${s.current} ist aktuell.`, 'info')
  else if (s.phase === 'error') notify(s.error ?? '', 'error', 'Update-Prüfung fehlgeschlagen')
  else if (s.phase === 'downloading') notify(`LexNav ${s.version} wird im Hintergrund geladen …`, 'info')
  else announceUpdate(s, true)
  return s
}

/** live update state for the settings dialog */
export function useUpdateState(): UpdateState | null {
  const desktop = host().desktop
  const [state, setState] = useState<UpdateState | null>(null)
  useEffect(() => {
    if (!desktop) return
    let live = true
    void desktop.updateState().then((s) => live && setState(s)).catch(() => {})
    const off = desktop.onUpdate((s) => setState(s))
    return () => {
      live = false
      off()
    }
  }, [desktop])
  return state
}

/** one line for the settings: what the last check found */
export function updateStatusText(s: UpdateState): string {
  switch (s.phase) {
    case 'checking':
      return 'Suche nach Updates …'
    case 'none':
      return `Aktuell (${s.current})`
    case 'available':
      return `${s.version} verfügbar (installiert: ${s.current})`
    case 'downloading':
      return `${s.version} wird geladen … ${s.percent ?? 0} %`
    case 'ready':
      return `${s.version} bereit – wird beim Beenden installiert`
    case 'error':
      return `Prüfung fehlgeschlagen: ${s.error ?? ''}`
    default:
      return `Installiert: ${s.current}`
  }
}
