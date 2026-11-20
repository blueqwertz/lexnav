// Attribution of the data sources and the "unofficial / no legal advice" notice (launch plan
// 1.3). One place for About, Settings → Datenquellen, the first-start dialog and the status bar.

import { PRODUCT } from './brand'

export type SourceId = 'ris' | 'parlament' | 'eu' | 'findok'

export interface Source {
  id: SourceId
  /** Short label for the status bar: "Quelle: RIS (CC BY 4.0)". */
  short: string
  /** Full attribution line as required by the licence / terms of the source. */
  notice: string
  url: string
  /** Extra remark (changes made, licence status). */
  note?: string
}

export const SOURCES: Source[] = [
  {
    id: 'ris',
    short: 'RIS (CC BY 4.0)',
    notice: 'Datenquelle: RIS – Rechtsinformationssystem des Bundes, CC BY 4.0',
    url: 'https://www.ris.bka.gv.at',
    note: 'Lizenz: https://creativecommons.org/licenses/by/4.0/deed.de · Darstellung umformatiert.'
  },
  {
    id: 'parlament',
    short: 'Parlament (CC BY 4.0)',
    notice: 'Datenquelle: Parlament Österreich, CC BY 4.0',
    url: 'https://www.parlament.gv.at',
    note: 'Lizenz: https://creativecommons.org/licenses/by/4.0/deed.de · Darstellung umformatiert.'
  },
  {
    id: 'eu',
    short: '© Europäische Union',
    notice: '© Europäische Union, https://eur-lex.europa.eu',
    url: 'https://eur-lex.europa.eu',
    note: 'Darstellung umformatiert. Nur die im Amtsblatt der EU veröffentlichten Rechtsakte sind verbindlich.'
  },
  {
    id: 'findok',
    short: 'BMF Findok',
    notice: 'Quelle: BMF Findok',
    url: 'https://findok.bmf.gv.at',
    note: 'Darstellung umformatiert.'
  }
]

export const SOURCE_BY_ID: Record<SourceId, Source> = Object.fromEntries(SOURCES.map((s) => [s.id, s])) as Record<SourceId, Source>

/** Which source a document comes from: by document kind (norm, decision, bgbl, regv, findok, eu,
 *  search) or, for a law session, by the law's source (ris, eu, findok). */
export function sourceFor(kind?: string | null, lawSource?: string | null): Source | null {
  if (lawSource === 'eu' || kind === 'eu') return SOURCE_BY_ID.eu
  if (lawSource === 'findok' || kind === 'findok') return SOURCE_BY_ID.findok
  if (kind === 'regv') return SOURCE_BY_ID.parlament
  if (lawSource === 'ris' || (kind && ['norm', 'law', 'decision', 'bgbl', 'search'].includes(kind))) return SOURCE_BY_ID.ris
  return null
}

/** Version of docs/legal/EULA.md the user agreed to (setting `eula_accepted`). Raise it when the
 *  terms change materially – everyone is asked again on the next start. */
export const EULA_VERSION = '1'
export const EULA_SETTING = 'eula_accepted'

/** Shown on first start (with the licence terms) and in About. */
export const DISCLAIMER = [
  `${PRODUCT} ist eine inoffizielle App und kein Angebot des Bundes, des Parlaments, des BMF oder der Europäischen Union.`,
  'Keine Rechtsberatung. Alle Angaben ohne Gewähr für Richtigkeit, Vollständigkeit und Aktualität.',
  'Rechtsverbindlich sind nur die Kundmachungen im RIS (authentische Fassung des Bundesgesetzblatts) bzw. im Amtsblatt der EU.'
]
