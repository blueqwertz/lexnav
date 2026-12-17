import { toast } from 'sonner'
import { host } from './host'
import { errText } from './rpc'
import { isLimitError, LOGIN_HREF } from './account'
import { get } from '@/state/store'

export type Severity = 'info' | 'warning' | 'error'

export interface NoticeAction {
  label: string
  href: string
}

/** Toast with the TUI's timeouts (info 3 s, warning 5 s, error 8 s). */
export function notify(text: string, severity: Severity = 'info', title = '', action?: NoticeAction): void {
  const duration = severity === 'error' ? 8000 : severity === 'warning' ? 5000 : 3000
  const opts = {
    ...(title ? { description: text } : {}),
    duration,
    ...(action ? { action: { label: action.label, onClick: () => window.location.assign(action.href) } } : {})
  }
  const msg = title || text
  if (severity === 'error') toast.error(msg, opts)
  else if (severity === 'warning') toast.warning(msg, opts)
  else toast(msg, opts)
}

/**
 * Error toast for a failed call. AccountRequired and RateLimited show the server's German message
 * as a warning (not a generic error); anonymous web users get a link to log in or sign up.
 */
export function notifyError(e: unknown, title = ''): void {
  if (isLimitError(e)) {
    const anonymous = !host().desktop && get().hello?.account === false
    notify(errText(e), 'warning', '', anonymous ? { label: 'Anmelden / Registrieren', href: LOGIN_HREF } : undefined)
    return
  }
  notify(errText(e), 'error', title)
}
