// Bottom line with the keys that matter right now (the TUI's footer, context dependent).

import { Fragment } from 'react'
import { findActive } from '@/features/find'
import { platform } from '@/lib/platform'
import { useApp } from '@/state/store'
import { shortcutHint } from '@shared/keymap'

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

export function StatusBar() {
  // a selector must return a stable value (zustand v5): the keys as one string
  const packed = useApp((s) => footerKeys(s).map(([k, l]) => `${k}\u0000${l}`).join('\u0001'))
  const keys = packed.split('\u0001').map((x) => x.split('\u0000') as [string, string])
  return (
    <div className="flex h-6 shrink-0 items-center gap-3 overflow-hidden whitespace-nowrap border-t bg-sidebar px-3 text-[11px] text-muted-foreground">
      {keys.map(([key, label], i) => (
        <Fragment key={i}>
          <span>
            <span className="font-semibold text-foreground/80">{key}</span> {label}
          </span>
        </Fragment>
      ))}
    </div>
  )
}
