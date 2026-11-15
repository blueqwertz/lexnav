// Export/import of highlights, projects and watchlist as JSON (plan 4.5). The file format is
// defined in ris_core.userdata (same as the web account export); main only shows the file
// dialogs and reads/writes the file.

import { host } from '@/lib/host'
import { notify } from '@/lib/notify'
import { errText, isCancel } from '@/lib/rpc'
import { rpc } from '@/state/store'
import type { Library, Watch } from '@shared/types'
import { setLibrary } from './open'
import { setWatches } from './watch'

export interface ImportCounts {
  highlights: number
  projects: number
  items: number
  watchlist: number
}

export function exportFileName(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `LexNav-Export-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.json`
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export function countsText(c: ImportCounts): string {
  return [
    plural(c.highlights, 'Markierung', 'Markierungen'),
    plural(c.projects, 'Projekt', 'Projekte'),
    plural(c.items, 'Register', 'Register'),
    plural(c.watchlist, 'Watchlist-Eintrag', 'Watchlist-Einträge')
  ].join(', ')
}

export async function exportData(): Promise<void> {
  try {
    const data = await rpc().call<{ highlights: unknown[]; projects: unknown[]; watchlist: unknown[] }>('data_export')
    const path = await host().desktop?.saveFile(exportFileName(), JSON.stringify(data, null, 2) + '\n')
    if (!path) return
    notify(
      `${plural(data.highlights.length, 'Markierung', 'Markierungen')}, ${plural(data.projects.length, 'Projekt', 'Projekte')}, ${plural(data.watchlist.length, 'Watchlist-Eintrag', 'Watchlist-Einträge')} → ${path}`,
      'info',
      'Daten exportiert'
    )
  } catch (e) {
    if (!isCancel(e)) notify(errText(e), 'error', 'Export fehlgeschlagen')
  }
}

export async function importData(): Promise<void> {
  try {
    const text = await host().desktop?.openFile()
    if (text == null) return
    let data: unknown
    try {
      data = JSON.parse(text)
    } catch {
      notify('Die Datei ist kein gültiges JSON.', 'error', 'Import fehlgeschlagen')
      return
    }
    const r = await rpc().call<{ added: ImportCounts; library: Library; watchlist: Watch[] }>('data_import', { data })
    setLibrary(r.library)
    setWatches(r.watchlist)
    const total = r.added.highlights + r.added.projects + r.added.items + r.added.watchlist
    notify(total ? `Neu: ${countsText(r.added)}` : 'Alles schon vorhanden – nichts geändert.', 'info', 'Daten importiert')
  } catch (e) {
    if (!isCancel(e)) notify(errText(e), 'error', 'Import fehlgeschlagen')
  }
}
