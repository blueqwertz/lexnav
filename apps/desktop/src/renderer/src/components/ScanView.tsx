// A scanned original (BGBl 1945–2003). The RIS sends `frame-ancestors 'none'`, so the PDF is
// fetched by the main process and shown from a blob: URL in Chromium's PDF viewer.

import { host } from '@/lib/host'
import { useCallback, useEffect, useRef, useState } from 'react'
import { errText } from '@/lib/rpc'
import { notifyError } from '@/lib/notify'
import { DocumentStatus } from './DocumentStatus'
import { Spinner } from './ui/spinner'
import { Button } from './ui/button'

export function ScanView({ url, title }: { url: string; title: string }) {
  const desktop = host().desktop
  const [state, setState] = useState<{ src: string; fetchedAt?: number; err: string }>({ src: '', err: '' })
  const request = useRef(0)
  const load = useCallback(async () => {
    if (!desktop) return
    const id = ++request.current
    try {
      const buffer = await desktop.fetchPdf(url)
      if (request.current !== id) return
      const src = URL.createObjectURL(new Blob([buffer], { type: 'application/pdf' }))
      setState({ src, fetchedAt: Date.now() / 1000, err: '' })
    } catch (e) {
      if (request.current !== id) return
      setState((old) => ({ ...old, err: errText(e) }))
      notifyError(e, 'Scan konnte nicht geladen werden')
    }
  }, [desktop, url])

  useEffect(() => {
    void load()
    return () => { request.current++ }
  }, [load])

  useEffect(() => {
    const src = state.src
    return () => {
      if (src) URL.revokeObjectURL(src)
    }
  }, [state.src])

  if (!desktop || (!state.src && state.err))
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
        <div>{desktop ? `Scan konnte nicht geladen werden: ${state.err}` : `Scan: ${title}`}</div>
        <Button variant="outline" size="sm" onClick={() => void host().openExternal(url)}>
          Im Browser öffnen
        </Button>
      </div>
    )
  if (!state.src)
    return (
      <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
        <Spinner /> Scan wird geladen …
      </div>
    )
  return (
    <div className="relative flex h-full flex-col">
      <iframe title={title} src={state.src} className="min-h-0 flex-1 border-0" />
      <DocumentStatus fetchedAt={state.fetchedAt} onRefresh={load} />
    </div>
  )
}
