import { run } from '@/features/commands'
import { pushDialog } from '@/state/store'
import { Button } from './ui/button'

export const legalTitles = {
  imprint: 'Impressum',
  privacy: 'Datenschutz',
  terms: 'Nutzungsbedingungen'
} as const

export function WebFooter({ ready }: { ready: boolean }) {
  return (
    <footer className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 border-t bg-sidebar px-2">
      <div className="flex">
        <Button size="sm" variant="ghost" disabled={!ready} onClick={() => run('quickSearch')}>Quick Search</Button>
        <Button size="sm" variant="ghost" disabled={!ready} onClick={() => run('palette')}>Befehle</Button>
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
