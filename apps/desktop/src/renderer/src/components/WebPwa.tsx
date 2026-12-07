import { useEffect, useState } from 'react'
import { applyOpened } from '@/features/open'
import { downText } from '@/features/sources'
import { OFFLINE_SEARCH, recentDocuments } from '@/lib/offline'
import { SERVER_DISCONNECTED } from '@/lib/websocket'
import { get, useApp } from '@/state/store'
import { Button } from './ui/button'

export function WebSourceStatus() {
  const down = useApp((s) => s.down.join(', '))
  if (!down) return null
  return (
    <p role="status" className="shrink-0 border-t bg-muted px-3 py-2 text-sm font-medium text-destructive">
      {downText(down)}. Andere Quellen können weiterhin durchsucht werden.
    </p>
  )
}

export function OfflineReading({ online }: { online: boolean }) {
  const docs = recentDocuments()
  return (
    <div className="border-b bg-muted px-3 py-2 text-sm">
      <p role="status">
        {online
          ? `${SERVER_DISCONNECTED} LexNav verbindet sich automatisch neu. Neue Suchen sind derzeit nicht verfügbar.`
          : OFFLINE_SEARCH}
      </p>
      {docs.length > 0 && (
        <details>
          <summary className="cursor-pointer">Zuletzt gelesen · offline verfügbar</summary>
          <ul className="max-h-[35dvh] overflow-auto">
            {docs.map((doc) => (
              <li key={doc.doc_id}>
                <Button variant="ghost" className="h-auto whitespace-normal text-left" onClick={(event) => {
                  event.currentTarget.closest('details')?.removeAttribute('open')
                  applyOpened(get().focus, { kind: 'doc', doc })
                }}>
                  {doc.title}{doc.heading && ` – ${doc.heading}`}
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

export function WebUpdate() {
  const [waiting, setWaiting] = useState<ServiceWorker | null>(null)

  useEffect(() => {
    if (!document.querySelector('link[rel=manifest]') || !('serviceWorker' in navigator)) return
    const workers = navigator.serviceWorker
    const lifetime = new AbortController()
    const { signal } = lifetime
    let controller = workers.controller
    let registration: ServiceWorkerRegistration
    workers.addEventListener('controllerchange', () => {
      if (controller) window.location.reload()
      controller = workers.controller
    }, { signal })
    const check = () => { void registration?.update().catch(() => {}) }
    window.addEventListener('online', check, { signal })
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) check()
    }, { signal })
    const scope = import.meta.env.BASE_URL
    void workers.getRegistration(scope)
      .then((existing) => existing ?? workers.register(scope + 'service-worker.js', { updateViaCache: 'none' }))
      .then((reg) => {
        if (signal.aborted) return
        registration = reg
        const showWaiting = () => { if (workers.controller) setWaiting(reg.waiting) }
        const watchInstall = () => {
          reg.installing?.addEventListener('statechange', showWaiting, { signal })
        }
        reg.addEventListener('updatefound', watchInstall, { signal })
        watchInstall()
        showWaiting()
        if (navigator.onLine && workers.controller) check()
      }).catch(() => {})
    return () => lifetime.abort()
  }, [])

  if (!waiting) return null
  return (
    <div role="status" className="border-b bg-muted px-3 py-2">
      <Button size="sm" variant="outline" onClick={() => waiting.postMessage('activate-update')}>
        Neue Version – neu laden
      </Button>
    </div>
  )
}
