import { useRef, useState, type MouseEvent } from 'react'
import { notify } from '@/lib/notify'
import { run } from '@/features/commands'
import { cursorDoc, pushDialog, set, useApp } from '@/state/store'
import { Button } from './ui/button'
import { BottomSheet } from './BottomSheet'
import { legalTitles } from './WebFooter'
import { Toc } from './Toc'
import { Sidebar } from './Sidebar'
import { accountEntry } from '@/lib/account'

// Safari does not focus a tapped button before opening its drawer.
function focusTrigger(event: MouseEvent<HTMLButtonElement>) {
  event.currentTarget.focus({ preventScroll: true })
}

export function MobileNavigation({ ready, searchUnavailable }: { ready: boolean; searchUnavailable: string | null }) {
  const [sheet, setSheet] = useState<'toc' | 'library' | 'more' | null>(null)
  const p = useApp((s) => s.panes.find((pane) => pane.id === s.focus) ?? s.panes[0])
  const panes = useApp((s) => s.panes)
  const account = accountEntry(useApp((s) => s.hello?.account))
  const nextAction = useRef<(() => void) | null>(null)
  const close = () => setSheet(null)
  const afterClose = () => {
    const next = nextAction.current
    nextAction.current = null
    next?.()
  }
  const closeAndRun = (next: () => void) => {
    nextAction.current = next
    close()
  }
  const action = (id: string) => closeAndRun(() => run(id))
  const canRead = !!(p.session || p.single)
  const hasVersions = p.vview || p.single?.kind === 'norm' || p.session?.law.source === 'ris'
  return (
    <>
      {canRead && (
        <nav aria-label="Dokument" className="flex shrink-0 flex-wrap border-t bg-sidebar">
          <Button variant="ghost" disabled={!p.session && !p.outline.length} aria-haspopup="dialog" onClick={(event) => { focusTrigger(event); setSheet('toc') }}>Inhalt</Button>
          <Button variant="ghost" disabled={!cursorDoc(p)} aria-haspopup="dialog" onClick={(event) => { focusTrigger(event); run('references') }}>Verweise</Button>
          <Button variant="ghost" disabled={!hasVersions} aria-haspopup="dialog" onClick={(event) => { focusTrigger(event); run('fassungen') }}>Fassungen</Button>
          {p.vview && <Button variant="ghost" onClick={() => run('backToLaw')}>Zum Gesetz</Button>}
        </nav>
      )}
      <nav aria-label="Hauptnavigation" className="grid shrink-0 grid-cols-4 border-t bg-sidebar">
        <Button variant="ghost" disabled={!ready && !searchUnavailable} aria-haspopup="dialog" onClick={(event) => {
          focusTrigger(event)
          if (searchUnavailable) notify(searchUnavailable, 'warning')
          else run('quickSearch')
        }}>Suche</Button>
        <Button variant="ghost" disabled={!ready} aria-haspopup="dialog" onClick={(event) => { focusTrigger(event); setSheet('library') }}>Verlauf</Button>
        <Button variant="ghost" disabled={!ready} aria-haspopup="dialog" onClick={(event) => { focusTrigger(event); run('projects') }}>Projekte</Button>
        <Button variant="ghost" aria-haspopup="dialog" onClick={(event) => { focusTrigger(event); setSheet('more') }}>Mehr</Button>
      </nav>
      <BottomSheet title="Inhaltsverzeichnis" open={sheet === 'toc'} close={close}>
        <div className="h-[60dvh] min-h-0"><Toc pid={p.id} onPick={close} touch /></div>
      </BottomSheet>
      <BottomSheet title="Verlauf und Watchlist" open={sheet === 'library'} close={close} onAfterClose={afterClose}>
        <div className="h-[55dvh] min-h-0"><Sidebar onOpen={close} /></div>
        <Button variant="ghost" onClick={() => action('watchlist')}>Watchlist öffnen</Button>
      </BottomSheet>
      <BottomSheet title="Mehr" open={sheet === 'more'} close={close} onAfterClose={afterClose}>
        <div className="flex flex-col overflow-y-auto p-2">
          {panes.length > 1 && (
            <Button variant="ghost" onClick={() => { set({ focus: panes.find((pane) => pane.id !== p.id)!.id }); close() }}>
              Andere Seite anzeigen
            </Button>
          )}
          {canRead && <Button variant="ghost" onClick={() => action('find')}>Im Dokument suchen</Button>}
          {canRead && <Button variant="ghost" onClick={() => action('addToProject')}>Ins Griffband</Button>}
          <Button variant="ghost" disabled={!ready} onClick={() => action('settings')}>Einstellungen</Button>
          <Button variant="ghost" aria-haspopup="dialog" onClick={() => closeAndRun(() => pushDialog({ type: 'webHelp' }))}>Hilfe</Button>
          <Button variant="ghost" asChild><a href={account.href}>{account.label}</a></Button>
          {Object.entries(legalTitles).map(([page, title]) => (
            <Button key={page} variant="ghost" onClick={() => closeAndRun(() => {
              pushDialog({ type: 'legal', page: page as keyof typeof legalTitles })
            })}>{title}</Button>
          ))}
          <Button variant="ghost" asChild><a href={import.meta.env.BASE_URL + 'drittlizenzen'}>Drittlizenzen</a></Button>
        </div>
      </BottomSheet>
    </>
  )
}
