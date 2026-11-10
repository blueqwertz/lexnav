import { toast } from 'sonner'

export type Severity = 'info' | 'warning' | 'error'

/** Toast with the TUI's timeouts (info 3 s, warning 5 s, error 8 s). */
export function notify(text: string, severity: Severity = 'info', title = ''): void {
  const duration = severity === 'error' ? 8000 : severity === 'warning' ? 5000 : 3000
  const opts = title ? { description: text, duration } : { duration }
  const msg = title || text
  if (severity === 'error') toast.error(msg, opts)
  else if (severity === 'warning') toast.warning(msg, opts)
  else toast(msg, opts)
}
