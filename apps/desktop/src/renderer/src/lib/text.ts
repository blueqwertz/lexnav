import type { Version } from '@shared/types'

/** '2026-01-01' → '01.01.2026' (other strings unchanged). */
export function germanDate(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '')
  return m ? `${m[3]}.${m[2]}.${m[1]}` : (iso ?? '')
}

/** TT.MM.JJJJ or JJJJ-MM-TT → ISO date (null if invalid). */
export function parseDate(s: string): string | null {
  const t = s.trim()
  let y: number, mo: number, d: number
  let m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(t)
  if (m) {
    ;[d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])]
  } else if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t))) {
    ;[y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  } else return null
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

export function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, Math.max(1, n - 1)) + '…'
}

/** The bridge's span; older bridges: '– heute' only if in force. */
export function versionSpan(v: Version): string {
  if (v.span) return v.span
  if (v.valid_to) return `${germanDate(v.valid_from)} – ${germanDate(v.valid_to)}`
  if (v.current) return `${germanDate(v.valid_from)} – heute`
  return `ab ${germanDate(v.valid_from)}`
}

export const S = (v: string | null | undefined) => v ?? ''
