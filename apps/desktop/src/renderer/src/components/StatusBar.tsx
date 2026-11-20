// Bottom line with the keys that matter right now (the TUI's footer, context dependent).

import { findActive } from '@/features/find'
import { platform } from '@/lib/platform'
import { cursorDoc, useApp } from '@/state/store'
import { sourceFor } from '@shared/legal'
import { shortcutHint } from '@shared/keymap'
import { AlertTriangle } from 'lucide-react'
import { Shortcut } from './ui/kbd'

export function footerKeys(s: ReturnType<typeof useApp.getState>): [string, string][] {
  const p = s.panes.find((x) => x.id === s.focus) ?? s.panes[0]
  const k = (id: string) => shortcutHint(id, platform)
  const np = findActive(p) ? 'Treffer' : '§'
  if (s.region === 'toc') return [['↑↓', 'wählen'], ['Enter', 'öffnen'], ['Tab', 'Fokus'], ['Esc', 'zurück']]
  if (s.region === 'griff') return [['↑↓', 'wählen'], ['Enter', 'öffnen'], ['Entf', 'entfernen'], ['Tab', 'Fokus'], ['Esc', 'zurück']]
  const split = s.panes.length > 1
  let keys: [string, string][]
  if (p.vview) {
    const c = p.vview.cmp
    keys = !c
      ? [['c', 'Vergleich'], ['< >', 'Fassung'], ['d', 'Diff']]
      : c.kind === 'watch'
        ? [['s', 'side/Markup']]
        : c.kind === 'current'
          ? [['s', 'side/Markup'], ['c', 'Vergleich aus'], ['< >', 'Fassung'], ['d', 'Diff']]
          : [['s', 'side/Markup'], ['< >', 'Fassung'], ['c', 'mit geltender']]
    keys.push(['Esc', 'zum §'], ['n/p', np], [k('find'), 'Suche'])
  } else if (split) {
    keys = [['Tab', 'andere Seite'], ['t/Esc', 'Split zu'], ['n/p', np], [k('find'), 'Suche'], ['r', 'Verweise'], ['v', 'Auswahl'], ['1-4', 'Marker']]
  } else {
    keys = [['n/p', np], [k('find'), 'Suche'], ['r', 'Verweise'], ['f', 'Fassungen'], ['v', 'Auswahl'], ['1-4', 'Marker'], ['m', 'Markierungen'], ['+', 'Griffband'], ['t', 'Split']]
  }
  return [[k('quickSearch'), 'Suche'], ...keys, [k('palette'), 'Befehle'], ['?', 'Hilfe']]
}

export function StatusBar({ shortcuts = true, sourceWarnings = true }: { shortcuts?: boolean; sourceWarnings?: boolean }) {
  // a selector must return a stable value (zustand v5): the keys as one string
  const packed = useApp((s) => footerKeys(s).map(([k, l]) => `${k}\u0000${l}`).join('\u0001'))
  const keys = packed.split('\u0001').map((x) => x.split('\u0000') as [string, string])
  const source = useApp((s) => {
    const p = s.panes.find((x) => x.id === s.focus) ?? s.panes[0]
    return sourceFor(p?.single?.kind ?? cursorDoc(p)?.kind, p?.session?.law.source)?.short ?? ''
  })
  const down = useApp((s) => sourceWarnings ? s.down.join(', ') : '')
  return (
    <div className="flex h-8 shrink-0 items-center gap-3.5 overflow-hidden whitespace-nowrap border-t bg-sidebar px-3 text-xs text-muted-foreground">
      {shortcuts && keys.map(([key, label], i) => (
        <span key={i} className="flex items-center gap-1.5">
          <Shortcut hint={key} />
          {label}
        </span>
      ))}
      {down && (
        <span className="ml-auto flex items-center gap-1 pl-3 font-medium text-destructive" role="status" data-testid="sources-down">
          <AlertTriangle className="size-3.5" />
          {down} derzeit nicht erreichbar
        </span>
      )}
      {source && <span className={`${down ? '' : 'ml-auto '}pl-3 text-muted-foreground/70`}>Quelle: {source}</span>}
    </div>
  )
}
