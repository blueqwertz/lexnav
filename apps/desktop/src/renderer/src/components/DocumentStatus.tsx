import { useState } from 'react'

const dateTime = new Intl.DateTimeFormat('de-AT', { dateStyle: 'medium', timeStyle: 'medium' })

export function DocumentStatus({ fetchedAt, onRefresh }: {
  fetchedAt?: number | null
  onRefresh?: () => Promise<void>
}) {
  const [loading, setLoading] = useState(false)
  const date = fetchedAt == null ? null : new Date(fetchedAt * 1000)
  const stamp = date && Number.isFinite(date.getTime())
    ? <time dateTime={date.toISOString()}>{dateTime.format(date)}</time>
    : 'unbekannt'

  async function refresh() {
    if (loading || !onRefresh) return
    setLoading(true)
    try {
      await onRefresh()
    } finally {
      setLoading(false)
    }
  }

  return (
    <div
      className="pointer-events-none absolute bottom-2 right-4 z-10 rounded-md bg-background/95 text-xs text-muted-foreground shadow-sm"
      aria-live="polite"
    >
      {onRefresh ? (
        <button
          type="button"
          disabled={loading}
          title="Dokument neu von der Quelle laden"
          onClick={() => void refresh()}
          className="pointer-events-auto min-h-7 rounded-md px-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
        >
          Stand: {loading ? 'wird abgerufen …' : stamp}
        </button>
      ) : <span className="inline-flex min-h-7 items-center px-2">Stand: {stamp}</span>}
    </div>
  )
}
