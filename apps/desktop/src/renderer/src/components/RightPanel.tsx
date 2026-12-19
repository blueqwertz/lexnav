// Right sidebar for the focused document's summary and references.

import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { errText } from '@/lib/rpc'
import { followReference, referencesData } from '@/features/open'
import { openFassungen } from '@/features/versions'
import { cursorDoc, rpc, set, useApp } from '@/state/store'
import type { Hit } from '@shared/types'
import { Badge } from './Badge'
import { DecisionSummary } from './DecisionSummary'
import { Spinner } from './ui/spinner'
import { Button } from './ui/button'
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from './ui/item'
import { ScrollArea } from './ui/scroll-area'

export function RightPanel({ summary, showReferences }: { summary: Hit | null; showReferences: boolean }) {
  return (
    <aside aria-label="Rechte Leiste" className="flex h-full flex-col bg-sidebar">
      <div className="flex h-10 shrink-0 items-center gap-2 px-4">
        <h2 className="text-sm font-medium">{summary ? 'KI-Zusammenfassung' : 'Verweise'}</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto text-muted-foreground"
          aria-label="Rechte Leiste schließen"
          onClick={() => set(summary ? { rightOpen: false, dismissedSummary: summary.doc_id } : { rightOpen: false })}
        >
          <X />
        </Button>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        {summary && <DecisionSummary key={summary.doc_id} hit={summary} inSidebar />}
        {showReferences && (
          <>
            {summary && <h3 className="border-t px-4 py-2 text-sm font-medium">Verweise</h3>}
            <Refs />
          </>
        )}
      </ScrollArea>
    </aside>
  )
}

function Refs() {
  const p = useApp((s) => s.panes.find((x) => x.id === s.focus) ?? s.panes[0])
  const d = cursorDoc(p)
  const docId = d?.doc_id ?? ''
  const [state, setState] = useState<{ doc: string; hits: Hit[] | null; err: string }>({ doc: '', hits: null, err: '' })
  useEffect(() => {
    if (!docId) return
    let alive = true
    const t = setTimeout(() => {
      setState({ doc: docId, hits: null, err: '' })
      rpc()
        .call<Hit[]>('references', referencesData(p).data)
        .then((hits) => alive && setState({ doc: docId, hits, err: '' }))
        .catch((e) => alive && setState({ doc: docId, hits: [], err: errText(e) }))
    }, 350)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [docId]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!docId) return <Note>Kein Dokument offen.</Note>
  return (
    <div className="px-2 pb-6">
      <div className="truncate px-2 pb-2 text-xs text-muted-foreground">{d?.title}</div>
      {state.hits === null && (
        <div className="flex items-center gap-2 px-2 text-sm text-muted-foreground">
          <Spinner /> lädt …
        </div>
      )}
      {state.err && <div className="px-2 text-sm text-destructive">{state.err}</div>}
      {state.hits?.length === 0 && !state.err && <div className="px-2 text-sm text-muted-foreground">Keine Verweise.</div>}
      <ItemGroup className="gap-0.5">
        {state.hits?.map((h, i) => (
          <Item key={i} asChild size="xs" className="w-full py-1.5 text-left hover:bg-sidebar-accent">
            <button onClick={() => (h.meta?.history ? openFassungen(p.id) : followReference(p.id, h))}>
              <ItemContent className="gap-0.5">
                <ItemTitle className="w-full min-w-0">
                  <Badge label={h.badge_label} />
                  <span className="truncate">{h.section ? `${h.section} ${h.abbr ?? ''}` : h.gz || h.title}</span>
                </ItemTitle>
                <ItemDescription className="text-xs">{h.section || h.gz ? h.title : h.subtitle}</ItemDescription>
              </ItemContent>
            </button>
          </Item>
        ))}
      </ItemGroup>
    </div>
  )
}

function Note({ children }: { children: React.ReactNode }) {
  return <div className="flex items-center gap-2 px-4 py-2 text-sm text-muted-foreground">{children}</div>
}
