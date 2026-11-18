// Right-click menu in the text: everything the keys do, for the paragraph under the pointer.

import type { ReactNode } from 'react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger
} from './ui/context-menu'
import { run } from '@/features/commands'
import { unmark } from '@/features/marks'
import { openInOther } from '@/features/split'
import { platform } from '@/lib/platform'
import { HL_DARK, HL_NAMES } from '@/lib/theme'
import { shortcutHint } from '@shared/keymap'
import { useApp } from '@/state/store'

export interface MenuTarget {
  doc: string
  block: number
  hl: number[] // highlight ids under the pointer
}

function Item({ id, label, disabled }: { id: string; label?: string; disabled?: boolean }) {
  return (
    <ContextMenuItem disabled={disabled} onSelect={() => run(id)}>
      {label}
      <ContextMenuShortcut>{shortcutHint(id, platform)}</ContextMenuShortcut>
    </ContextMenuItem>
  )
}

export function ReaderMenu({ pid, target, children }: { pid: number; target: MenuTarget | null; children: ReactNode }) {
  const p = useApp((s) => s.panes.find((x) => x.id === pid))
  const split = useApp((s) => s.panes.length > 1)
  const isNorm = !!(p && (p.single?.kind === 'norm' || (p.session && p.session.law.source === 'ris')))
  const inVersion = !!p?.vview
  const inCompare = !!p?.vview?.cmp
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-64">
        <ContextMenuSub>
          <ContextMenuSubTrigger disabled={inCompare}>Markieren</ContextMenuSubTrigger>
          <ContextMenuSubContent className="w-48">
            {[1, 2, 3, 4].map((c) => (
              <ContextMenuItem key={c} onSelect={() => run(`mark${c}`)}>
                <span className="h-3 w-3 rounded-sm" style={{ background: HL_DARK[c] }} />
                {HL_NAMES[c]}
                <ContextMenuShortcut>{c}</ContextMenuShortcut>
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuItem
          disabled={inCompare}
          onSelect={() => (target?.hl.length ? unmark(pid, { doc: target.doc, ids: target.hl }) : unmark(pid))}
        >
          Markierung entfernen
          <ContextMenuShortcut>x</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuSeparator />
        <Item id="copy" label="Kopieren" />
        <Item id="citation" label="Zitat kopieren" />
        <ContextMenuSeparator />
        <Item id="references" label="Verweise …" />
        <Item id="fassungen" label="Fassungen …" disabled={!isNorm && !inVersion} />
        <Item id="diffPrevious" label="Diff zur vorigen Fassung" disabled={!isNorm && !inVersion} />
        {inVersion && <Item id="compareCurrent" label={inCompare ? 'Vergleich aus' : 'Vergleich mit geltender'} />}
        {inCompare && <Item id="compareLayout" label="side-by-side ↔ Markup" />}
        <Item id="judikatur" label="Judikatur zum § …" disabled={!isNorm} />
        <Item id="watchToggle" label="Beobachten ein/aus" disabled={!isNorm || inVersion} />
        <ContextMenuSeparator />
        <Item id="openBrowser" label="Im Browser öffnen" />
        <ContextMenuItem onSelect={() => openInOther()}>
          {split ? 'In der anderen Seite öffnen' : 'In Split öffnen'}
        </ContextMenuItem>
        <Item id="addToProject" label="Ins Griffband" />
        {inVersion && <Item id="backToLaw" label="Zurück zum § im Gesetz" />}
      </ContextMenuContent>
    </ContextMenu>
  )
}
