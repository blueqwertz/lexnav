// Right sidebar: shrinkwrap.legal summary (decisions) and the references of the current §.

import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { errText } from '@/lib/rpc'
import { followReference, referencesData } from '@/features/open'
import { openFassungen } from '@/features/versions'
import { cursorDoc, rpc, set, updatePane, useApp } from '@/state/store'
import type { Hit } from '@shared/types'
import { Badge } from './Badge'
import { Spinner } from './ui/spinner'
import { Button } from './ui/button'
import { Card, CardContent } from './ui/card'
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from './ui/item'
import { ScrollArea } from './ui/scroll-area'
import { Separator } from './ui/separator'
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs'

export function RightPanel() {
  const p = useApp((s) => s.panes.find((x) => x.id === s.focus) ?? s.panes[0])
  const tab = useApp((s) => (p.summaryVisible && p.single ? 'summary' : s.rightTab))
  return (
    <div className="flex h-full flex-col bg-sidebar">
      <Tabs value={tab} onValueChange={(v) => set({ rightTab: v as 'summary' | 'refs' })} className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-10 shrink-0 items-center gap-2 px-2">
          <TabsList>
            <TabsTrigger value="summary">Zusammenfassung</TabsTrigger>
            <TabsTrigger value="refs">Verweise</TabsTrigger>
          </TabsList>
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto text-muted-foreground"
            aria-label="Rechte Leiste schließen"
            onClick={() => {
              set({ rightOpen: false })
              updatePane(p.id, { summaryVisible: false })
            }}
          >
            <X />
          </Button>
        </div>
        <TabsContent value="summary" className="min-h-0 flex-1">
          <ScrollArea className="h-full">
            <Summary />
          </ScrollArea>
        </TabsContent>
        <TabsContent value="refs" className="min-h-0 flex-1">
          <ScrollArea className="h-full">
            <Refs />
          </ScrollArea>
        </TabsContent>
      </Tabs>
    </div>
  )
}

function Summary() {
  const p = useApp((s) => s.panes.find((x) => x.id === s.focus) ?? s.panes[0])
  if (!p.single || p.single.kind !== 'decision')
    return <Note>Zusammenfassungen gibt es für Entscheidungen (Rechtssätze ohne).</Note>
  if (p.summaryLoading)
    return (
      <Note>
        <Spinner /> Zusammenfassung wird geladen …
      </Note>
    )
  if (!p.summary) return null
  if (!p.summary.available) return <Note>{p.summary.message || 'Keine Zusammenfassung.'}</Note>
  const secs = p.summary.sections
  const pick = (t: string) => secs.find((x) => x.title.toLowerCase() === t)
  const titel = pick('titel')
  const art = pick('art')
  const kurz = pick('kurz')
  const rest = secs.filter((x) => x !== titel && x !== art && x !== kurz)
  return (
    <div className="space-y-4 px-4 pb-6 text-sm">
      {(titel || art) && (
        <div className="space-y-1">
          {titel?.text && <div className="font-semibold leading-snug">{titel.text}</div>}
          {art?.text && <div className="text-xs leading-snug text-muted-foreground">{art.text}</div>}
        </div>
      )}
      {kurz?.text && (
        <Card className="gap-0 py-3 shadow-none">
          <CardContent className="px-3 leading-snug">{kurz.text}</CardContent>
        </Card>
      )}
      {rest.map((x, i) => (
        <section key={i} className="space-y-1">
          <h4 className="text-xs font-medium text-muted-foreground">{x.title}</h4>
          {x.items ? (
            <ul className="list-disc space-y-1 pl-4 leading-snug">
              {x.items.map((it, j) => (
                <li key={j}>{it}</li>
              ))}
            </ul>
          ) : (
            <p className="whitespace-pre-wrap leading-snug">{x.text}</p>
          )}
        </section>
      ))}
      <Separator />
      <div className="text-xs text-muted-foreground">shrinkwrap.legal · KI-generiert, ohne Gewähr</div>
    </div>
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
