import { useState } from 'react'
import type { Hit } from '@shared/types'
import { host } from '@/lib/host'
import { errText } from '@/lib/rpc'
import { rpc } from '@/state/store'
import { Button } from './ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from './ui/dialog'

interface Summary {
  available: boolean
  sections: { title: string; text: string; items: string[] | null }[]
  message: string
}

export function DecisionSummary({ hit, inSidebar = false }: { hit: Hit; inSidebar?: boolean }) {
  const [result, setResult] = useState<Summary>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function load() {
    if (loading || result?.available) return
    setLoading(true)
    setError('')
    try {
      setResult(await rpc().call<Summary>('summary', { hit }))
    } catch (e) {
      setError(errText(e))
    } finally {
      setLoading(false)
    }
  }

  const credit = (
    <>
      KI-generiert von{' '}
      <a
        className="underline underline-offset-2"
        href="https://shrinkwrap.legal/"
        target="_blank"
        rel="noreferrer"
        onClick={(event) => {
          event.preventDefault()
          void host().openExternal(event.currentTarget.href)
        }}
      >
        shrinkwrap.legal
      </a>
    </>
  )

  const content = loading ? <p role="status">Zusammenfassung wird geladen …</p> : result?.available ? (
    result.sections.map(({ title, text, items }) => (
      <section key={title}>
        <h3 className="font-semibold">{title}</h3>
        {items ? (
          <ul className="list-disc space-y-1 pl-5">
            {items.map((item, index) => <li key={index}>{item}</li>)}
          </ul>
        ) : <p className="whitespace-pre-line">{text}</p>}
      </section>
    ))
  ) : error || result?.message ? <p role="status">{error || result?.message}</p> : null

  if (inSidebar) {
    return (
      <div className="min-w-0 space-y-4 px-4 pb-4 text-sm [overflow-wrap:anywhere]">
        <p className="text-muted-foreground">{credit}</p>
        {content}
        {!loading && !result?.available && (
          <Button size="sm" variant="outline" className="h-auto whitespace-normal py-1.5" onClick={() => void load()}>
            {result || error ? 'Erneut versuchen' : 'Zusammenfassung laden'}
          </Button>
        )}
      </div>
    )
  }

  return (
    <div className="shrink-0 border-b px-3 py-1.5">
      <Dialog onOpenChange={(open) => { if (open) void load() }}>
        <DialogTrigger asChild>
          <Button size="sm" variant="outline">KI-Zusammenfassung</Button>
        </DialogTrigger>
        <DialogContent className="w-[calc(100%-2rem)] rounded-lg">
          <DialogTitle>KI-Zusammenfassung</DialogTitle>
          <DialogDescription>{credit}</DialogDescription>
          <div className="max-h-[55dvh] space-y-4 overflow-auto break-words text-sm">
            {content}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
