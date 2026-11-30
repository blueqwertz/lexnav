import { run } from '@/features/commands'
import { pushDialog, useApp } from '@/state/store'
import { Button } from './ui/button'

export const legalTitles = {
  imprint: 'Impressum',
  privacy: 'Datenschutz',
  terms: 'Nutzungsbedingungen'
} as const

export function WebFooter({ ready, offline, touch = false }: { ready: boolean; offline: boolean; touch?: boolean }) {
  const sidebar = useApp((s) => s.sidebarOpen)
  const toc = useApp((s) => !s.tocHidden)
  const right = useApp((s) => s.rightOpen)
  return (
    <footer className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 border-t bg-sidebar px-2">
      <div className="flex flex-wrap">
        <Button size="sm" variant="ghost" disabled={!ready && !offline} onClick={() => run('quickSearch')}>Quick Search</Button>
        {!touch && <Button size="sm" variant="ghost" disabled={!ready} onClick={() => run('palette')}>Befehle</Button>}
        <Button size="sm" variant="ghost" aria-haspopup="dialog" onClick={() => pushDialog({ type: 'webHelp' })}>Hilfe</Button>
        <div className="hidden flex-wrap min-[768px]:max-[1024px]:flex">
          <Button size="sm" variant="ghost" aria-pressed={sidebar} onClick={() => run('sidebarToggle')}>Bibliothek</Button>
          <Button size="sm" variant="ghost" aria-pressed={toc} onClick={() => run('tocToggle')}>Inhalt</Button>
          <Button size="sm" variant="ghost" aria-pressed={right} onClick={() => run('rightPanelToggle')}>Verweise</Button>
          <Button size="sm" variant="ghost" disabled={!ready} onClick={() => run('fassungen')}>Fassungen</Button>
        </div>
        <Button size="sm" variant="ghost" asChild>
          <a href="/account">Konto</a>
        </Button>
      </div>
      <nav aria-label="Rechtliche Informationen" className="flex flex-wrap">
        {Object.entries(legalTitles).map(([page, title]) => (
          <Button key={page} size="sm" variant="link" onClick={() => pushDialog({ type: 'legal', page: page as keyof typeof legalTitles })}>
            {title}
          </Button>
        ))}
        <Button size="sm" variant="link" asChild>
          <a href="/drittlizenzen" target="_blank" rel="noreferrer">Drittlizenzen</a>
        </Button>
      </nav>
    </footer>
  )
}
