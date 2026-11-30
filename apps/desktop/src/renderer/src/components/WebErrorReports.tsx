import { useEffect, useRef, useState } from 'react'
import { Button } from './ui/button'

const preferencePath = '/account/error-reports'
type Preference = 'undecided' | 'on' | 'off'
type BrowserEvent = 'browser_exception' | 'browser_rejection'

async function readPreference(signal: AbortSignal): Promise<Preference> {
  try {
    const response = await fetch(preferencePath, { cache: 'no-store', redirect: 'error', signal })
    if (response.ok) {
      const { preference } = await response.json()
      if (preference === 'on' || preference === 'undecided') return preference
    }
  } catch {
    // If the check fails, nothing is sent.
  }
  return 'off'
}

export function WebErrorReports() {
  const [preference, setPreference] = useState<Preference>()
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const savingRef = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    const refresh = async () => {
      if (savingRef.current) return
      const updated = await readPreference(controller.signal)
      if (!controller.signal.aborted && !savingRef.current) setPreference(updated)
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      controller.abort()
      window.removeEventListener('focus', refresh)
    }
  }, [])

  useEffect(() => {
    if (preference !== 'on') return
    let sending = false
    const controller = new AbortController()
    async function report(event: BrowserEvent) {
      if (sending) return
      sending = true
      try {
        // Another tab may have changed the setting or ended the session.
        if (await readPreference(controller.signal) !== 'on' || controller.signal.aborted) return
        await fetch(preferencePath + '/events', {
          method: 'POST',
          body: new URLSearchParams({ event }),
          redirect: 'error',
          signal: controller.signal
        })
      } catch {
        // Drop failed reports immediately. There is no queue or retry.
      } finally {
        sending = false
      }
    }
    const onError = () => void report('browser_exception')
    const onRejection = () => void report('browser_rejection')
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)
    return () => {
      controller.abort()
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
    }
  }, [preference])

  async function choose(next: 'on' | 'off') {
    savingRef.current = true
    setSaving(true)
    setFailed(false)
    try {
      const response = await fetch(preferencePath, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: new URLSearchParams({ preference: next }),
        redirect: 'error'
      })
      if (!response.ok) throw new Error()
      setPreference(next)
    } catch {
      setFailed(true)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  if (preference !== 'undecided') return null
  return (
    <section aria-labelledby="error-report-title" className="shrink-0 border-b bg-muted px-4 py-3 text-sm">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="max-w-xl">
          <h2 id="error-report-title" className="font-semibold">Freiwillige Fehlerberichte</h2>
          <p className="text-muted-foreground">
            Möchtest du technische Fehler in der privaten Vorschau melden? Berichte enthalten feste Fehlercodes,
            die Komponente und die Serverversion. Suchbegriffe, Dokumentinhalte und Kontoangaben bleiben privat.
            Du kannst deine Wahl jederzeit unter „Konto“ ändern.
          </p>
          {failed && <p role="alert">Deine Wahl konnte nicht gespeichert werden. Bitte versuche es erneut.</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={saving} onClick={() => void choose('off')}>Aus lassen</Button>
          <Button size="sm" variant="outline" disabled={saving} onClick={() => void choose('on')}>Einschalten</Button>
        </div>
      </div>
    </section>
  )
}
