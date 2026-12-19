import { shortcutHint } from '@shared/keymap'
import { platform } from '@/lib/platform'
import { ArrowLeft, ArrowRight } from 'lucide-react'
import { helpArticles } from '@/lib/helpArticles'
import { useCompactWeb } from '@/lib/responsive'
import { cn } from '@/lib/utils'
import { pushDialog, useApp } from '@/state/store'
import { Button } from './ui/button'
import { Kbd } from './ui/kbd'

// Search inputs and usage are adapted from the README's Quick Search and Tasten sections.
const examples = [
  { query: 'art 6 dsgvo', label: 'Artikel 6 der DSGVO öffnen' },
  { query: 'findok liebhaberei', label: 'In Findok nach Liebhaberei suchen' }
]

const shortcuts = [
  [shortcutHint('quickSearch', platform), 'Schnellsuche öffnen'],
  [shortcutHint('find', platform), 'Im geöffneten Dokument suchen'],
  ['Enter', 'Eingabe in der Schnellsuche absenden'],
  ['Esc', 'Geöffneten Dialog schließen'],
  ['F2', 'Befehle öffnen']
]

export function WebHelp({ onSearch }: { onSearch: (initial?: string) => void }) {
  const compact = useCompactWeb()
  const ready = useApp((s) => !!s.hello)
  return (
    <div className={cn('text-sm leading-relaxed', !compact && 'max-h-[calc(100dvh-5rem)] overflow-y-auto')}>
      <div className="space-y-5 px-4 py-4 sm:px-6 sm:py-5">
        <section className="space-y-2" aria-labelledby="help-examples">
          <h3 id="help-examples" className="text-base font-semibold">Suchbeispiele</h3>
          <p>Wähle ein Beispiel und starte es mit {compact ? '„Suchen“' : <Kbd>Enter</Kbd>} in der Schnellsuche.</p>
          <ul className="grid gap-2">
            {examples.map(({ query, label }) => (
              <li key={query}>
                <Button variant="outline" disabled={!ready} onClick={() => onSearch(query)}
                  className="h-auto min-h-11 w-full justify-between whitespace-normal px-3 py-2 text-left">
                  <span className="min-w-0">
                    <code className="block font-semibold">{query}</code>
                    <span className="block font-normal text-muted-foreground">{label}</span>
                  </span>
                  <ArrowRight aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        </section>
        <section className="space-y-2" aria-labelledby="help-articles">
          <h3 id="help-articles" className="text-base font-semibold">Anleitungen (Entwurf)</h3>
          <p className="text-muted-foreground">Kurze Schritte zu häufigen Recherchen. Noch nicht fachlich gegengelesen.</p>
          <ul className="grid gap-2">
            {helpArticles.map(({ slug, title }) => (
              <li key={slug}>
                <Button variant="outline" onClick={() => pushDialog({ type: 'helpArticle', slug })}
                  className="h-auto min-h-11 w-full justify-between whitespace-normal px-3 py-2 text-left font-normal">
                  <span className="min-w-0">{title}</span>
                  <ArrowRight aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        </section>
        <section className="space-y-2" aria-labelledby="help-faq">
          <h3 id="help-faq" className="text-base font-semibold">Häufige Fragen</h3>
          <dl className="space-y-3">
            <div>
              <dt className="font-semibold">Was kann ich eingeben?</dt>
              <dd>Öffne „{compact ? 'Suche' : 'Quick Search'}“ und gib ein Zitat, eine Geschäftszahl oder ein Stichwort ein. Beim Tippen siehst du, wie LexNav die Eingabe versteht.</dd>
            </div>
            <div>
              <dt className="font-semibold">Wie lese ich im Gesetz weiter?</dt>
              <dd>Scrolle zur nächsten Bestimmung. LexNav lädt sie beim Lesen nach. Über {compact ? '„Inhalt“' : 'das Inhaltsverzeichnis'} kannst du direkt zu einer Bestimmung springen.</dd>
            </div>
          </dl>
        </section>
        <section className="space-y-2" aria-labelledby="help-shortcuts">
          <h3 id="help-shortcuts" className="text-base font-semibold">Tastenkürzel im Browser</h3>
          <dl className="grid grid-cols-[auto_1fr] items-start gap-x-3 gap-y-1">
            {shortcuts.map(([key, label]) => (
              <div key={key} className="contents">
                <dt><Kbd className="!inline-flex">{key}</Kbd></dt>
                <dd>{label}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
      <div className="sticky bottom-0 flex justify-end border-t bg-background px-4 py-3 sm:px-6">
        <Button disabled={!ready} onClick={() => onSearch()}>Zur Suche <ArrowRight aria-hidden="true" /></Button>
      </div>
    </div>
  )
}

export function HelpArticleView({ slug, onSearch, onBack }: {
  slug: string
  onSearch: (initial?: string) => void
  onBack: () => void
}) {
  const compact = useCompactWeb()
  const ready = useApp((s) => !!s.hello)
  const article = helpArticles.find((a) => a.slug === slug)
  if (!article) return <div className="px-4 py-4 text-sm sm:px-6">Diese Anleitung gibt es nicht.</div>
  return (
    <div className={cn('text-sm leading-relaxed', !compact && 'max-h-[calc(100dvh-5rem)] overflow-y-auto')}>
      <article className="space-y-4 px-4 py-4 sm:px-6 sm:py-5" aria-labelledby="article-title">
        <h3 id="article-title" className="text-base font-semibold">{article.title}</h3>
        <p>{article.summary}</p>
        <ol className="list-decimal space-y-1.5 pl-5">
          {article.steps.map((step) => <li key={step}>{step}</li>)}
        </ol>
        <section className="space-y-2" aria-labelledby="article-examples">
          <h4 id="article-examples" className="font-semibold">Beispiel-Eingabe</h4>
          <ul className="grid gap-2">
            {article.examples.map(({ query, label }) => (
              <li key={query}>
                <Button variant="outline" disabled={!ready} onClick={() => onSearch(query)}
                  className="h-auto min-h-11 w-full justify-between whitespace-normal px-3 py-2 text-left">
                  <span className="min-w-0">
                    <code className="block font-semibold">{query}</code>
                    <span className="block font-normal text-muted-foreground">{label}</span>
                  </span>
                  <ArrowRight aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        </section>
        {article.note && <p className="text-muted-foreground">{article.note}</p>}
        <p className="text-xs text-muted-foreground">Entwurf: Bedienungshinweise, keine Rechtsberatung. Fachlich noch nicht gegengelesen.</p>
      </article>
      <div className="sticky bottom-0 flex justify-between border-t bg-background px-4 py-3 sm:px-6">
        <Button variant="outline" onClick={onBack}><ArrowLeft aria-hidden="true" /> Zur Hilfe</Button>
        <Button disabled={!ready} onClick={() => onSearch()}>Zur Suche <ArrowRight aria-hidden="true" /></Button>
      </div>
    </div>
  )
}
