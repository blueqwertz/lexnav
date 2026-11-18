// A scanned original (BGBl 1945–2003). The RIS sends `frame-ancestors 'none'`, so the PDF is
// fetched by the main process and shown from a blob: URL in Chromium's PDF viewer.

import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { errText } from '@/lib/rpc'
import { Button } from './ui/button'

export function ScanView({ url, title }: { url: string; title: string }) {
  const [state, setState] = useState<{ src: string; err: string }>({ src: '', err: '' })
  useEffect(() => {
    let alive = true
    let src = ''
    setState({ src: '', err: '' })
    window.ris
      .fetchPdf(url)
      .then((buf) => {
        src = URL.createObjectURL(new Blob([buf], { type: 'application/pdf' }))
        if (alive) setState({ src, err: '' })
        else URL.revokeObjectURL(src)
      })
      .catch((e) => alive && setState({ src: '', err: errText(e) }))
    return () => {
      alive = false
      if (src) URL.revokeObjectURL(src)
    }
  }, [url])
  if (state.err)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
        <div>Scan konnte nicht geladen werden: {state.err}</div>
        <Button variant="outline" size="sm" onClick={() => void window.ris.openExternal(url)}>
          Im Browser öffnen
        </Button>
      </div>
    )
  if (!state.src)
    return (
      <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Scan wird geladen …
      </div>
    )
  return <iframe title={title} src={state.src} className="h-full w-full border-0" />
}
