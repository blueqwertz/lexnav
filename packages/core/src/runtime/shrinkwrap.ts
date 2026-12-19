// AI summaries of court decisions from shrinkwrap.legal (port of ris_core/shrinkwrap.py).
// Individual decisions are fetched on request.

import type { Http } from './net.ts'

const API = 'https://api.shrinkwrap.legal/api'
export const PAUSED = 'shrinkwrap.legal-Zusammenfassungen sind pausiert.'
const COURT: Record<string, string> = { Justiz: 'Justiz', Vwgh: 'VwGH', Vfgh: 'VfGH', Bvwg: 'BVwG', Lvwg: 'LVwG', Dsk: 'DSB', Gbk: 'GBK' }
const FIELDS: [string, string][] = [
  ['zeitungstitel_rechtszeitschrift', 'Titel'], ['zusammenfassung_3_saetze', 'Kurz'], ['sachverhalt', 'Sachverhalt'], ['begehren', 'Begehren'],
  ['gegenvorbringen', 'Gegenvorbringen'], ['entscheidung_gericht', 'Entscheidung'], ['schlussfolgerungen', 'Rechtssätze / Schlussfolgerungen'],
  ['wichtige_normen', 'Normen'], ['hauptrechtsgebiete', 'Rechtsgebiete'], ['unterrechtsgebiete', 'Stichworte'], ['zusammenfassung_3_absaetze', 'Zusammenfassung']
]

export interface Summary {
  available: boolean
  sections: [string, string | string[]][]
  meta: Record<string, unknown>
  message: string
}

export function summary(available: boolean, message = '', sections: [string, string | string[]][] = [], meta: Record<string, unknown> = {}): Summary {
  return { available, sections, meta, message }
}

export function supported(courtApp: string | null, docId: string): boolean {
  return !!(courtApp && Object.hasOwn(COURT, courtApp) && docId.length > 0 && docId.length <= 128 &&
    !/[^A-Za-z0-9_-]/.test(docId) && !docId.startsWith('JJR_'))
}


export async function fetch(http: Http, courtApp: string, docId: string): Promise<any | null> {
  if (!supported(courtApp, docId)) return null
  const r = await http.get(`${API}/case-law/shrinkwrap/${COURT[courtApp]}/${docId}`, { timeout: 25 })
  if (r.status === 404 || r.status === 204) return null
  r.raiseForStatus()
  return r.json()
}


export function toSummary(data: any | null): Summary {
  if (!data) return summary(false, 'Keine shrinkwrap.legal-Zusammenfassung verfügbar.')
  const s = data.summary || {}
  if (!Object.keys(s).length) return summary(false, 'Zusammenfassung (noch) nicht verfügbar.', [], data.metadata || {})
  const out: [string, string | string[]][] = []
  for (const [key, label] of FIELDS) {
    const v = s[key]
    if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) continue
    out.push([label, v])
  }
  const art = [s.art, s.ausgang, s.rechtsmittel].filter(Boolean).join(' · ')
  if (art) out.unshift(['Art', art])
  return summary(true, '', out, data.metadata || {})
}
