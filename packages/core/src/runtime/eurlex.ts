// EU law via the Publications Office: Cellar SPARQL (metadata, search) + Cellar/EUR-Lex (text).
// Port of ris_core/eurlex.py. Everything that turns user input into a CELEX number is offline.

import { B, H, type Block, type Hit } from './models.ts'
import { type Http, HTTPError, SourceUnavailable } from './net.ts'
import { HtmlParser } from './htmlparse.ts'
import { USER_AGENT } from './useragent.ts'
import { findall, fullmatch, int, isDigits, match, pad, py, rstrip, search, sortedBy, strip, sub, clockMs } from './pyre.ts'

export const SPARQL = 'https://publications.europa.eu/webapi/rdf/sparql'
export const CELLAR = 'https://publications.europa.eu/resource/celex/'
export const EURLEX = 'https://eur-lex.europa.eu/legal-content/DE/TXT/HTML/?uri=CELEX:'
export const EURLEX_WEB = 'https://eur-lex.europa.eu/legal-content/DE/TXT/?uri=CELEX:'
const LANG = 'http://publications.europa.eu/resource/authority/language/'
const HEADERS = { 'User-Agent': USER_AGENT }
const PREFIX = 'PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>\n'

export class EurLexError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EurLexError'
  }
}

// ====================================================================== names (offline)
export const TREATIES: Record<string, [string, string, number]> = {
  EUV: ['12016M', 'Vertrag über die Europäische Union', 55],
  AEUV: ['12016E', 'Vertrag über die Arbeitsweise der Europäischen Union', 358],
  GRC: ['12016P', 'Charta der Grundrechte der Europäischen Union', 54]
}
export const TREATY_ALIASES: Record<string, string> = {
  euv: 'EUV', 'eu-v': 'EUV', teu: 'EUV', 'eu-vertrag': 'EUV',
  aeuv: 'AEUV', tfeu: 'AEUV', 'aeu-v': 'AEUV', aeu: 'AEUV',
  grc: 'GRC', grch: 'GRC', charta: 'GRC', grundrechtecharta: 'GRC',
  'eu-grundrechtecharta': 'GRC', cfr: 'GRC'
}

export const SHORT_TABLE: [string, string, string][] = [
  ['32016R0679', 'DSGVO', 'dsgvo gdpr ds-gvo datenschutz-grundverordnung'],
  ['32022R2065', 'DSA', 'dsa digital-services-act gdd'],
  ['32022R1925', 'DMA', 'dma digital-markets-act'],
  ['32024R1689', 'KI-VO', 'ki-vo kivo ai-act aiact ki-verordnung aia'],
  ['32022L2555', 'NIS-2-RL', 'nis2 nis-2 nis2-rl nis-2-rl'],
  ['32023R1114', 'MiCAR', 'mica micar mica-vo'],
  ['32022R2554', 'DORA', 'dora'],
  ['32023R2854', 'Data Act', 'data-act dataact datenverordnung'],
  ['32022R0868', 'DGA', 'dga data-governance-act daten-governance-rechtsakt'],
  ['32014R0910', 'eIDAS-VO', 'eidas eidas-vo'],
  ['32024R2847', 'CRA', 'cra cyber-resilience-act'],
  ['32012R1215', 'EuGVVO', 'eugvvo brüssel-ia brüssel-1a brussels-ia brüssel-i-a'],
  ['32008R0593', 'Rom I-VO', 'rom-i rom-1 rom-i-vo rom1'],
  ['32007R0864', 'Rom II-VO', 'rom-ii rom-2 rom-ii-vo rom2'],
  ['32010R1259', 'Rom III-VO', 'rom-iii rom-3 rom-iii-vo'],
  ['32012R0650', 'EuErbVO', 'euerbvo eu-erbvo'],
  ['32015R0848', 'EuInsVO', 'euinsvo eu-insvo'],
  ['32019R1111', 'Brüssel IIb-VO', 'brüssel-iib brüssel-2b eheguvo'],
  ['32009R0004', 'EuUntVO', 'euuntvo eu-untvo unterhalts-vo'],
  ['32006R1896', 'EuMahnVO', 'eumahnvo'],
  ['32007R0861', 'EuGFVO', 'eugfvo small-claims'],
  ['32020R1784', 'EuZVO', 'euzvo'],
  ['32020R1783', 'EuBVO', 'eubvo eubewvo'],
  ['32011L0083', 'VRRL', 'vrrl verbraucherrechte-rl verbraucherrechterichtlinie'],
  ['32019L0771', 'WKRL', 'wkrl warenkauf-rl warenkaufrichtlinie'],
  ['32019L0770', 'DIRL', 'dirl digitale-inhalte-rl'],
  ['31993L0013', 'Klausel-RL', 'klausel-rl klauselrichtlinie'],
  ['32005L0029', 'UGP-RL', 'ugp-rl ugprl utp-rl'],
  ['31985L0374', 'ProdHaftRL', 'produkthaftungs-rl prodhaftrl produkthaftungsrichtlinie'],
  ['32024L2853', 'ProdHaftRL 2024', 'pld prodhaftrl-2024 produkthaftungs-rl-2024'],
  ['32019L1937', 'Whistleblower-RL', 'whistleblower-rl hinweisgeber-rl whistleblowing-rl hsrl'],
  ['32002L0058', 'ePrivacy-RL', 'eprivacy eprivacy-rl e-privacy-rl'],
  ['32010L0013', 'AVMD-RL', 'avmd-rl avmdrl'],
  ['32019L0790', 'DSM-RL', 'dsm-rl urheberrechts-rl-2019'],
  ['32001L0029', 'InfoSoc-RL', 'infosoc-rl urheberrechts-rl'],
  ['32000L0031', 'E-Commerce-RL', 'e-commerce-rl ecrl ecommerce-rl'],
  ['32006L0123', 'DL-RL', 'dienstleistungs-rl dlrl dienstleistungsrichtlinie'],
  ['32003L0088', 'Arbeitszeit-RL', 'arbeitszeit-rl arbeitszeitrichtlinie'],
  ['31996L0071', 'Entsende-RL', 'entsende-rl entsenderichtlinie'],
  ['31999L0070', 'Befristungs-RL', 'befristungs-rl'],
  ['32001L0023', 'Betriebsübergangs-RL', 'betriebsübergangs-rl'],
  ['32000L0078', 'Gleichbehandlungsrahmen-RL', 'gleichbehandlungsrahmen-rl rl-2000/78'],
  ['32015L2366', 'PSD2', 'psd2 psd-2 zahlungsdienste-rl'],
  ['32014L0065', 'MiFID II', 'mifid2 mifid-ii mifid'],
  ['32014R0600', 'MiFIR', 'mifir'],
  ['32013R0575', 'CRR', 'crr'],
  ['32013L0036', 'CRD', 'crd crd-iv crd4'],
  ['32017R1129', 'Prospekt-VO', 'prospekt-vo prospektverordnung'],
  ['32014R0596', 'MAR', 'mar marktmissbrauchs-vo'],
  ['32015L0849', '4. Geldwäsche-RL', 'amld geldwäsche-rl 4.-geldwäsche-rl amld4'],
  ['32024R1624', 'AMLR', 'amlr geldwäsche-vo'],
  ['32019R2088', 'SFDR', 'sfdr offenlegungs-vo'],
  ['32020R0852', 'Taxonomie-VO', 'taxonomie-vo taxonomieverordnung'],
  ['32022L2464', 'CSRD', 'csrd'],
  ['32024L1760', 'CSDDD', 'csddd cs3d lieferketten-rl'],
  ['32006L0112', 'MwStSystRL', 'mwstsystrl mwst-systrl mwstrl mwst-rl'],
  ['32011R0282', 'MwSt-DVO', 'mwst-dvo mwstdvo'],
  ['32016L1164', 'ATAD', 'atad atad1 anti-steuervermeidungs-rl'],
  ['32018L0822', 'DAC6', 'dac6'],
  ['32011L0096', 'Mutter-Tochter-RL', 'mutter-tochter-rl mtrl'],
  ['32003L0049', 'Zins-Lizenz-RL', 'zins-lizenz-rl zlrl'],
  ['32009L0133', 'Fusions-RL', 'fusions-rl fusionsrichtlinie'],
  ['32022L2523', 'Mindeststeuer-RL', 'pillar2 pillar-2 mindeststeuer-rl globe-rl'],
  ['32013R0952', 'UZK', 'uzk zollkodex ucc unionszollkodex'],
  ['32004R0139', 'FKVO', 'fkvo fusionskontroll-vo'],
  ['32003R0001', 'Kartell-VO', 'kartell-vo vo-1/2003'],
  ['32022R0720', 'Vertikal-GVO', 'vertikal-gvo vgvo'],
  ['32014R0651', 'AGVO', 'agvo'],
  ['32023R2831', 'De-minimis-VO', 'de-minimis-vo de-minimis'],
  ['32023R0956', 'CBAM', 'cbam'],
  ['32023R1115', 'EUDR', 'eudr entwaldungs-vo'],
  ['32019L0882', 'EAA', 'eaa barrierefreiheits-rl'],
  ['32014L0024', 'Vergabe-RL', 'vergabe-rl vergaberichtlinie'],
  ['32014L0025', 'Sektoren-RL', 'sektoren-rl'],
  ['32014L0023', 'Konzessions-RL', 'konzessions-rl'],
  ['32004R0261', 'Fluggastrechte-VO', 'fluggastrechte-vo fluggastrechte fgrvo'],
  ['32006R1907', 'REACH', 'reach reach-vo'],
  ['32017R0745', 'MDR', 'mdr medizinprodukte-vo'],
  // Directives cited by subject. lawcatalog.json leaves them out: for Jev every one of them would
  // match 'Richtlinie' and crowd out the BMF-Richtlinien.
  ['31991L0676', 'Nitrat-RL', 'nitrat-rl nitratrichtlinie nitratrl'],
  ['32011L0092', 'UVP-RL', 'uvp-rl uvprl uvprichtlinie rl-2011/92'],
  ['31992L0043', 'FFH-RL', 'ffh-rl ffh ffhrichtlinie habitat-rl habitatrichtlinie'],
  ['32009L0147', 'Vogelschutz-RL', 'vogelschutz-rl vogelschutzrichtlinie vs-rl'],
  ['32000L0060', 'WRRL', 'wrrl wasserrahmen-rl wasserrahmenrichtlinie'],
  ['32008L0098', 'Abfallrahmen-RL', 'abfallrahmen-rl abfallrahmenrichtlinie abfall-rl arrl'],
  ['32010L0075', 'IE-RL', 'ie-rl industrieemissions-rl industrieemissionsrichtlinie ied'],
  ['32001L0042', 'SUP-RL', 'sup-rl strategische-umweltprüfung-rl'],
  ['32012L0018', 'Seveso-III-RL', 'seveso-iii-rl seveso-rl seveso-iii sevesorichtlinie'],
  ['32003L0004', 'Umweltinformations-RL', 'umweltinformations-rl uirl umweltinformationsrichtlinie'],
  ['32004L0035', 'Umwelthaftungs-RL', 'umwelthaftungs-rl uhrl umwelthaftungsrichtlinie'],
  ['32007L0060', 'Hochwasser-RL', 'hochwasser-rl hochwasserrichtlinie hwrl'],
  ['32006L0118', 'Grundwasser-RL', 'grundwasser-rl grundwasserrichtlinie gwrl'],
  ['31999L0031', 'Deponie-RL', 'deponie-rl deponierichtlinie'],
  ['32020L2184', 'Trinkwasser-RL', 'trinkwasser-rl trinkwasserrichtlinie'],
  ['32018L2001', 'Erneuerbare-Energien-RL', 'erneuerbare-energien-rl ee-rl red-ii redii'],
  ['32003L0035', 'Öffentlichkeitsbeteiligungs-RL', 'öffentlichkeitsbeteiligungs-rl öb-rl']
]

export function nkey(s: string): string {
  return s.toLowerCase().replace(/[\s.\-_]/gu, '')
}

export const SHORT = new Map<string, [string, string]>()
for (const [celex, label, keys] of SHORT_TABLE) {
  for (const k of [...keys.split(' '), label]) SHORT.set(nkey(k), [celex, label])
}
export const LABEL_BY_CELEX = new Map<string, string>(SHORT_TABLE.map(([c, l]) => [c, l]))

/** 'DSGVO' -> ['32016R0679', 'DSGVO']; treaties -> ['12016E', 'AEUV']. */
export function lookupName(name: string): [string, string] | null {
  const k = strip(name).toLowerCase()
  if (k in TREATY_ALIASES) {
    const t = TREATY_ALIASES[k]
    return [TREATIES[t][0], t]
  }
  return SHORT.get(nkey(name)) ?? null
}

// ====================================================================== CELEX helpers
const TYPE_LETTER: Record<string, string> = { VO: 'R', RL: 'L', 'Beschl.': 'D', Empf: 'H' }
const TYPE_WORDS: [string, string][] = [
  ['VO', 'vo|verordnung|eu-vo|eg-vo|dvo|durchführungs-?verordnung|del\\.?\\s*vo|delegierte\\s+verordnung|regulation|reg'],
  ['RL', 'rl|richtlinie|eu-rl|eg-rl|del\\.?\\s*rl|delegierte\\s+richtlinie|durchführungs-?richtlinie|directive|dir'],
  ['Beschl.', 'beschluss|durchführungs-?beschluss|delegierter\\s+beschluss|entscheidung|decision'],
  ['Empf', 'empfehlung|recommendation']
]
const NAME_LONG: Record<string, string> = { VO: 'Verordnung', RL: 'Richtlinie', 'Beschl.': 'Beschluss', Empf: 'Empfehlung' }
const ORG = '(?:\\(\\s*(?:eu|eg|ewg|euratom|eu\\s*,\\s*euratom|gasp)\\s*\\)\\s*)?'
export const RE_ACT = py(
  `^(?P<typ>${TYPE_WORDS.map(([, w], i) => `(?P<t${i}>${w})`).join('|')})\\.?\\s*${ORG}` +
    '(?:nr\\.?\\s*)?(?P<a>\\d{1,4})\\s*/\\s*(?P<b>\\d{1,4})(?:\\s*/\\s*(?P<suf>eg|ewg|eu|euratom|ege))?$', 'i')
export const RE_CELEX = py('^(?:celex[:\\s]*)?([0-9ce])(\\d{4})([a-z]{1,2})(\\d{1,4}[a-z]?(?:\\(\\d{1,2}\\))?)(?:-(\\d{8}))?(?:/txt)?$', 'i')
export const RE_ECLI_EU = py('^ecli:eu:([ctf]):(\\d{4}):(\\d+)$', 'i')
export const RE_CASE = py('^(?:(?P<pre>rs\\.?|rechtssache|verb\\.?\\s*rs\\.?|case|eugh|eug|urteil|sa|schlussanträge|' +
  'ga|beschluss)\\s*)?(?P<court>[ctf])\\s*[-\u2011–]\\s*(?P<nr>\\d{1,4})\\s*/\\s*(?P<yy>\\d{2})(?:\\s*(?P<p>p|rec|r|ppu))?$', 'i')
export const RE_CASE_OLD = py('^(?:rs\\.?|rechtssache|eugh)\\s*(?P<nr>\\d{1,4})\\s*/\\s*(?P<yy>\\d{2})$', 'i')
export const RE_COM = py('^com\\s*\\(?\\s*(\\d{4})\\s*\\)?\\s*(\\d{1,4})(?:\\s*(?:final|endg(?:ültig)?\\.?))?$', 'i')
export const RE_EUSEARCH = py('^(eu|eur-?lex|unionsrecht|eugh|eug)\\s*[:\\s]\\s*(.+)$', 'is')

export function actNumber(a: string, b: string, suffix?: string | null, nrHint = false): [number, number] | null {
  const x = int(a)
  const y = int(b)
  const year = new Date(clockMs()).getFullYear()
  const isYear = (v: string) => v.length === 4 && int(v) >= 1952 && int(v) <= year
  if (isYear(a) && int(a) >= 2015 && !nrHint) return [x, y]
  if (isYear(b)) return [y, x]
  if (isYear(a)) return [x, y]
  if (a.length === 2 && (suffix || b.length <= 4)) return [x > 50 ? 1900 + x : 2000 + x, y]
  return null
}

export function actCelex(typ: string, year: number, num: number): string {
  return `3${year}${TYPE_LETTER[typ]}${pad(num, 4)}`
}

/** 'vo 2016/679' -> ['32016R0679', 'VO 2016/679']; 'RL 95/46/EG' -> ['31995L0046', 'RL 95/46']. */
export function parseAct(text: string): [string, string] | null {
  const s = strip(text).replace(/\s+/gu, ' ').toLowerCase()
  const m = match(RE_ACT, s)
  if (!m) return null
  const g = m.groups!
  const typ = TYPE_WORDS.find((_, i) => g[`t${i}`] !== undefined)![0]
  const yn = actNumber(g.a, g.b, g.suf, s.includes('nr'))
  if (!yn) return null
  const [year, num] = yn
  const celex = actCelex(typ, year, num)
  const short = ({ VO: 'VO', RL: 'RL' } as Record<string, string>)[typ] || NAME_LONG[typ]
  return [celex, LABEL_BY_CELEX.get(celex) || `${short} ${year}/${num}`]
}

export function caseCelex(court: string, nr: number, yy: string, doc = 'J'): string {
  const y = int(yy)
  const year = y > 50 ? 1900 + y : 2000 + y
  return `6${year}${court.toUpperCase()}${doc}${pad(nr, 4)}`
}

export function caseCandidates(court: string, nr: number, yy: string): string[] {
  court = court.toUpperCase()
  if (court === 'F') return [...'JO'].map((d) => caseCelex('F', nr, yy, d))
  return ['J', 'C', 'O', 'V', 'P'].map((d) => caseCelex(court, nr, yy, d))
}

export function caseLabel(celex: string): string {
  const m = /^6(\d{4})([CTF])([A-Z])(\d{4})/.exec(celex)
  if (!m) return celex
  const [, year, court, , nr] = m
  const yy = year.slice(2)
  if (int(year) < 1989 && court === 'C') return `${int(nr)}/${yy}`
  return `${court}-${int(nr)}/${yy}`
}

export function kindOf(celex: string): string {
  const c = celex.toUpperCase()
  const sector = c.slice(0, 1)
  if (sector === '0') return 'EU-kons'
  if (sector === '1') return 'EU-Vtr'
  if (sector === '6') {
    const m = /^6\d{4}([CTF])([A-Z])/.exec(c)
    if (m) {
      const [, court, doc] = m
      if (['C', 'V', 'P'].includes(doc)) return doc === 'C' ? 'GA' : 'EuGH'
      return court === 'T' || court === 'F' ? 'EuG' : 'EuGH'
    }
    return 'EuGH'
  }
  if (sector === '5') return c.slice(5, 7).includes('PC') || ['DC', 'SC'].includes(c.slice(5, 7)) ? 'COM' : 'EU'
  if (sector === '3' || sector === '2') {
    return ({ R: 'EU-VO', L: 'EU-RL', D: 'Beschl.', H: 'EU-Empf' } as Record<string, string>)[c.slice(5, 6)] ?? 'EU'
  }
  return 'EU'
}

export function docTypeName(celex: string): string {
  const c = celex.toUpperCase()
  if (c.slice(0, 1) === '6') {
    return ({ J: 'Urteil', C: 'Schlussanträge', O: 'Beschluss', V: 'Gutachten', P: 'Stellungnahme' } as Record<string, string>)[c.slice(6, 7)] ?? 'Rechtsprechung'
  }
  return ({ 'EU-VO': 'Verordnung', 'EU-RL': 'Richtlinie', 'Beschl.': 'Beschluss', 'EU-Empf': 'Empfehlung', 'EU-kons': 'Konsolidierte Fassung', 'EU-Vtr': 'Vertrag', COM: 'COM-Dokument' } as Record<string, string>)[kindOf(c)] ?? 'EU'
}

export function baseOfConsolidated(celex: string): string {
  const m = /^0(\d{4}[A-Z]\d{4})/.exec(celex.toUpperCase())
  return m ? '3' + m[1] : celex
}

export function labelFor(celex: string): string {
  const c = celex.toUpperCase()
  if (LABEL_BY_CELEX.has(c)) return LABEL_BY_CELEX.get(c)!
  for (const [t, [base]] of Object.entries(TREATIES)) if (c === base) return t
  if (c.slice(0, 1) === '6') return caseLabel(c)
  if (c.slice(0, 1) === '0') {
    const b = baseOfConsolidated(c)
    return LABEL_BY_CELEX.get(b) || labelFor(b)
  }
  let m = /^3(\d{4})([RLDH])(\d{4})/.exec(c)
  if (m) {
    const typ = ({ R: 'VO', L: 'RL', D: 'Beschluss', H: 'Empfehlung' } as Record<string, string>)[m[2]]
    return `${typ} ${m[1]}/${int(m[3])}`
  }
  m = /^5(\d{4})PC(\d{4})/.exec(c)
  if (m) return `COM(${m[1]}) ${int(m[2])}`
  return c
}

export function webUrl(celex: string): string {
  return EURLEX_WEB + celex
}

// ====================================================================== SPARQL
export async function sparql(http: Http, query: string, timeout = 30): Promise<Record<string, string>[]> {
  const r = await http.get(SPARQL, {
    params: { query: PREFIX + query, format: 'application/sparql-results+json' },
    headers: { ...HEADERS, Accept: 'application/sparql-results+json' },
    timeout
  })
  r.raiseForStatus()
  let rows: Record<string, { value?: string }>[]
  try {
    rows = r.json().results.bindings
    if (!Array.isArray(rows)) throw new Error('bindings')
  } catch (e) {
    throw new EurLexError(`SPARQL-Antwort unlesbar: ${(e as Error).message}`)
  }
  return rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v?.value ?? ''])))
}

function lit(s: string): string {
  return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"^^<http://www.w3.org/2001/XMLSchema#string>'
}

export interface EuMeta {
  work: string | null
  title: string
  date: string
  ecli: string
  in_force: boolean | null
}

export async function metadata(http: Http, celexes: string[]): Promise<Record<string, EuMeta>> {
  if (!celexes.length) return {}
  const vals = celexes.map(lit).join(', ')
  const q = `SELECT ?celex ?w ?t ?d ?ecli ?force WHERE {
      ?w cdm:resource_legal_id_celex ?celex . FILTER(?celex IN (${vals}))
      OPTIONAL { ?e cdm:expression_belongs_to_work ?w ; cdm:expression_uses_language <${LANG}DEU> ;
                 cdm:expression_title ?t }
      OPTIONAL { ?w cdm:work_date_document ?d }
      OPTIONAL { ?w cdm:case-law_ecli ?ecli }
      OPTIONAL { ?w cdm:resource_legal_in-force ?force }
    }`
  const out: Record<string, EuMeta> = {}
  for (const r of await sparql(http, q)) {
    const c = r.celex
    const cur = (out[c] ??= { work: r.w ?? null, title: '', date: '', ecli: '', in_force: null })
    cur.title = cur.title || r.t || ''
    cur.date = cur.date || r.d || ''
    cur.ecli = cur.ecli || r.ecli || ''
    if (r.force !== undefined && r.force !== '') cur.in_force = r.force === '1' || r.force === 'true'
  }
  return out
}

export async function byEcli(http: Http, ecli: string): Promise<string[]> {
  const rows = await sparql(http, `SELECT DISTINCT ?celex WHERE { ?w cdm:case-law_ecli ${lit(ecli.toUpperCase())} . ?w cdm:resource_legal_id_celex ?celex }`)
  return [...new Set(rows.map((r) => r.celex).filter((c) => /^6\d{4}[A-Z]{2}\d{4}$/.test(c)))].sort()
}

export async function consolidatedVersions(http: Http, celex: string): Promise<string[]> {
  const prefix = '0' + celex.slice(1) + '-'
  const rows = await sparql(http, `SELECT DISTINCT ?c WHERE {
      ?w cdm:resource_legal_id_celex ${lit(celex)} .
      ?k cdm:act_consolidated_consolidates_resource_legal ?w . ?k cdm:resource_legal_id_celex ?c .
      FILTER(STRSTARTS(STR(?c), "${prefix}")) }`)
  return [...new Set(rows.map((r) => r.c))].sort().reverse()
}

export async function interpretingCases(http: Http, celex: string, limit = 60): Promise<{ celex: string; ecli: string; date: string; title: string }[]> {
  const rows = await sparql(http, `SELECT DISTINCT ?c ?ecli ?d ?t WHERE {
      ?w cdm:resource_legal_id_celex ${lit(celex)} .
      ?case cdm:case-law_interpretes_resource_legal ?w ; cdm:resource_legal_id_celex ?c .
      OPTIONAL { ?case cdm:case-law_ecli ?ecli } OPTIONAL { ?case cdm:work_date_document ?d }
      OPTIONAL { ?e cdm:expression_belongs_to_work ?case ; cdm:expression_uses_language <${LANG}DEU> ;
                 cdm:expression_title ?t }
    } ORDER BY DESC(?d) LIMIT ${limit}`)
  const seen = new Set<string>()
  const out = []
  for (const r of rows) {
    if (seen.has(r.c) || !/^6\d{4}[A-Z]{2}\d{4}$/.test(r.c)) continue
    seen.add(r.c)
    out.push({ celex: r.c, ecli: r.ecli ?? '', date: r.d ?? '', title: r.t ?? '' })
  }
  return out
}

export async function searchTitles(http: Http, text: string, caseLaw = false, limit = 40): Promise<{ celex: string; title: string; date: string }[]> {
  const ws = findall(py('[\\wäöüÄÖÜß-]{3,}'), text).slice(0, 6)
  if (!ws.length) return []
  const expr = ws.map((w) => (w.length >= 4 ? `"${w}*"` : `"${w}"`)).join(' AND ')
  const flt = caseLaw ? 'FILTER(STRSTARTS(STR(?c), "6"))' : 'FILTER(REGEX(STR(?c), "^(3|1|5|0)") && !CONTAINS(STR(?c), "_"))'
  const q = `SELECT DISTINCT ?c ?t ?d WHERE {
      ?e cdm:expression_title ?t . ?t bif:contains '${expr.replace(/'/g, ' ')}' .
      ?e cdm:expression_uses_language <${LANG}DEU> ; cdm:expression_belongs_to_work ?w .
      ?w cdm:resource_legal_id_celex ?c . ${flt}
      OPTIONAL { ?w cdm:work_date_document ?d }
    } ORDER BY DESC(?d) LIMIT ${limit}`
  const seen = new Set<string>()
  const out = []
  for (const r of await sparql(http, q, 40)) {
    if (seen.has(r.c)) continue
    seen.add(r.c)
    out.push({ celex: r.c, title: r.t ?? '', date: r.d ?? '' })
  }
  return out
}

/** Cellar titles of judgments use '#' as separator. */
export function cleanTitle(t: string | null | undefined): string {
  t = strip(strip(sub(py('\\s*#\\s*'), ' – ', strip(t || ''))), ' –')
  return t.replace(/\s+/gu, ' ')
}

export function hitFor(celex: string, title = '', date = '', ecli = ''): Hit {
  const c = celex.toUpperCase()
  title = cleanTitle(title)
  const lab = labelFor(c)
  const subtitle = [docTypeName(c), lab !== c ? lab : '', ecli, (date || '').slice(0, 10)].filter(Boolean).join(' · ')
  return H(`eu:${c}`, 'eu', title || lab, subtitle, {
    web_url: webUrl(c), gz: c.slice(0, 1) === '6' ? lab : null, date: (date || '').slice(0, 10) || null, abbr: lab,
    meta: { celex: c, badge: kindOf(c), ecli }
  })
}

// ====================================================================== full text
export async function fetchHtml(http: Http, celex: string, langs: string[] = ['deu']): Promise<[string, string]> {
  let last = ''
  let down: Error | null = null
  for (const lang of langs) {
    let r
    try {
      const headers = { ...HEADERS, Accept: 'application/xhtml+xml, text/html;q=0.9', 'Accept-Language': lang }
      r = await http.get(CELLAR + celex, { timeout: 60, headers, redirect: 'manual' })
      const location = r.headers.get('location')
      if (location && [301, 302, 303, 307, 308].includes(r.status)) {
        const target = new URL(location, r.url)
        if (target.protocol === 'http:' && target.hostname === 'publications.europa.eu' && !target.port) target.protocol = 'https:'
        r = await http.get(target.toString(), { timeout: 60, headers })
      }
    } catch (e) {
      if (!(e instanceof HTTPError)) throw e
      last = e.message
      down = e
      continue
    }
    down = null
    if (r.status === 200 && r.size > 200) return [r.text, lang]
    last = `Cellar HTTP ${r.status}`
  }
  if (langs.includes('deu')) {
    try {
      const r = await http.get(EURLEX + celex, { headers: HEADERS, timeout: 40 })
      if (r.status === 200 && r.size > 500 && !r.headers.has('x-amzn-waf-action')) return [r.text, 'deu']
      if (r.headers.get('x-amzn-waf-action') || r.status === 202) last += '; EUR-Lex verlangt eine Browser-Prüfung (WAF)'
      else last += `; EUR-Lex HTTP ${r.status}`
    } catch (e) {
      if (!(e instanceof HTTPError)) throw e
      last += `; EUR-Lex: ${e.message}`
      if (down instanceof SourceUnavailable && e instanceof SourceUnavailable) throw e
    }
  }
  throw new EurLexError(`Kein Text für CELEX ${celex} (${last})`)
}

// ====================================================================== HTML -> blocks
const STYLE_RULES: [RegExp, string][] = [
  [/^(ti-art|title-article-norm|titrearticle)$/, 'art'],
  [/^(sti-art|stitle-article-norm)$/, 'h3'],
  [/^(doc-ti|title-doc-first|title-doc-last|eli-main-title|title-fam-member|hd-ti|logo|titreobjet|titreobjet_cp|type|typedudocument|typedudocument_cp|statut)$/, 'h1'],
  [/^(ti-section-\d|title-division-\d|title-grseq-\d|sum-title-\d|sectiontitle|manualheading\d|ntoc\d|subtitle|ti-annex|title-annex-\d|title-gr-seq-level-\d|heading\d|ti-grseq-\d)$/, 'h2'],
  [/^(note|footnote|footnotes|footnoteref|coj-note)$/, 'small'],
  [/^(hd-date|hd-lg|hd-oj|doc-end|separator|title-doc-oj-reference|arrow|modref|hd-modifiers|disclaimer)$/, 'skip']
]
const SKIP_TAGS = new Set(['script', 'style', 'head', 'title', 'noscript', 'button', 'svg', 'img', 'a-skip'])
const BLOCK_TAGS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'dd', 'dt', 'section', 'article', 'caption', 'pre'])
const WS = py('[ \\t\\r\\n\u00a0\u2009\u202f]+', 'g')

function styleOf(cls: string): string | null {
  for (let c of (cls || '').toLowerCase().split(/\s+/).filter(Boolean)) {
    c = c.replace(/^(oj-|coj-)/, '')
    for (const [rx, style] of STYLE_RULES) if (rx.test(c)) return style
  }
  return null
}

interface Row {
  depth: number
  cells: string[]
  cur: string[] | null
  emitted: boolean
  count: boolean
}

type Frame = [string, string | null, string | null]

class EuParser extends HtmlParser {
  blocks: Block[] = []
  buf: string[] = []
  stack: Frame[] = []
  skip = 0
  rows: Row[] = []

  private styleNow(): string {
    for (let i = this.stack.length - 1; i >= 0; i--) if (this.stack[i][1]) return this.stack[i][1]!
    return 'abs'
  }

  private static text(parts: string[]): string {
    return strip(parts.join('').replace(WS, ' '))
  }

  private inCell(): boolean {
    return this.rows.length > 0 && this.rows[this.rows.length - 1].cur !== null
  }

  flush(): void {
    if (this.inCell()) return
    const txt = EuParser.text(this.buf)
    this.buf = []
    if (!txt) return
    const style = this.styleNow()
    if (style === 'skip') return
    const depth = this.rows.length
    this.blocks.push(B(style, txt, style === 'abs' || style === 'li' ? depth : 0))
  }

  private closeCell(): void {
    const row = this.rows[this.rows.length - 1]
    if (row.cur !== null) {
      row.cells.push(EuParser.text(row.cur))
      row.cur = null
    }
  }

  private emitRow(row: Row): void {
    if (row.cur !== null) {
      row.cells.push(EuParser.text(row.cur))
      row.cur = null
    }
    const cells = row.cells.filter(Boolean)
    row.cells = []
    if (!cells.length) return
    if (row.emitted) {
      this.blocks.push(B('abs', cells.join(' '), row.depth))
      return
    }
    row.emitted = true
    const first = cells[0]
    if (cells.length >= 2 && ([...first].length <= 8 || row.count)) {
      const rest = cells.slice(1).join(' ')
      if (row.count && isDigits(rstrip(first, '.'))) this.blocks.push(B('abs', `${rstrip(first, '.')}  ${rest}`, 0))
      else this.blocks.push(B('li', `${first} ${rest}`, row.depth))
    } else if (cells.length === 1) {
      this.blocks.push(B('abs', first, Math.max(0, row.depth - 1)))
    } else {
      this.blocks.push(B('table', cells.join(' │ ')))
    }
  }

  private openRow(): void {
    if (this.inCell()) this.emitRow(this.rows[this.rows.length - 1])
    else this.flush()
    this.rows.push({ depth: this.rows.length + 1, cells: [], cur: null, emitted: false, count: false })
  }

  private endRow(): void {
    const row = this.rows.pop()!
    this.emitRow(row)
    const parent = this.rows[this.rows.length - 1]
    if (parent && parent.emitted && parent.cur === null) parent.cur = []
  }

  handleStartTag(tag: string, attrs: [string, string | null][]): void {
    if (SKIP_TAGS.has(tag)) {
      this.skip++
      return
    }
    if (this.skip) return
    const cls = (Object.fromEntries(attrs).class || '').toLowerCase()
    if (tag === 'br') {
      ;(this.inCell() ? this.rows[this.rows.length - 1].cur! : this.buf).push('\n')
      return
    }
    let role: string | null = null
    if (tag === 'tr' || (tag === 'div' && (cls.includes('grid-container') || strip(cls) === 'grid-list'))) {
      this.openRow()
      role = 'row'
    } else if ((tag === 'td' || tag === 'th' || (tag === 'div' && cls.includes('grid-list-column'))) && this.rows.length) {
      const row = this.rows[this.rows.length - 1]
      if (row.cur !== null) row.cells.push(EuParser.text(row.cur))
      row.cur = []
      role = 'cell'
    } else if (tag === 'table') {
      if (!this.inCell()) this.flush()
      role = 'table'
    }
    if (role) {
      this.stack.push([tag, null, role])
      return
    }
    if (BLOCK_TAGS.has(tag) || /^h[1-6]$/.test(tag)) {
      if (this.inCell()) {
        const row = this.rows[this.rows.length - 1]
        if (cls.includes('count') && !row.cells.length) row.count = true
        if (row.cur && row.cur.length) row.cur.push(' ')
        const st = styleOf(cls)
        this.stack.push([tag, st === 'skip' ? 'skip' : null, null])
        return
      }
      this.flush()
      let style = styleOf(cls)
      if (style === null && ['h1', 'h2', 'h3', 'h4'].includes(tag)) style = ({ h1: 'h1', h2: 'h2' } as Record<string, string>)[tag] ?? 'h3'
      this.stack.push([tag, style, null])
      return
    }
    if (tag === 'span') {
      const st = styleOf(cls)
      this.stack.push(['span', st === 'skip' ? 'skip' : null, 'inline'])
    }
  }

  handleEndTag(tag: string): void {
    if (SKIP_TAGS.has(tag)) {
      this.skip = Math.max(0, this.skip - 1)
      return
    }
    if (this.skip) return
    if (!BLOCK_TAGS.has(tag) && !['span', 'table', 'tr', 'td', 'th'].includes(tag) && !/^h[1-6]$/.test(tag)) return
    if (!this.stack.some(([t]) => t === tag)) return
    while (this.stack.length) {
      const [t, st, role] = this.stack.pop()!
      if (role === 'cell' && this.rows.length) this.closeCell()
      else if (role === 'row' && this.rows.length) this.endRow()
      else if (role === null && t !== 'span' && !this.inCell()) this.flushWith(st)
      if (t === tag) break
    }
  }

  private flushWith(style: string | null): void {
    this.stack.push(['_', style, null])
    this.flush()
    this.stack.pop()
  }

  handleData(data: string): void {
    if (this.skip) return
    if (this.stack.some(([, st]) => st === 'skip')) return
    if (this.inCell()) this.rows[this.rows.length - 1].cur!.push(data)
    else this.buf.push(data)
  }

  override close(): void {
    super.close()
    while (this.rows.length) this.emitRow(this.rows.pop()!)
    this.flush()
  }
}

const RE_KONS_HEADER = py('^\\d{5}[A-Z]\\d{4}\\s+—\\s+[A-Z]{2}\\s+—\\s+\\d{2}\\.\\d{2}\\.\\d{4}')
const RE_LONE_NUM = py('\\(?\\d{1,3}[a-z]?[.)]?|[a-z]{1,3}\\)|—|–|-|•')

export function euBlocks(html: string): Block[] {
  const p = new EuParser()
  p.feed(html)
  p.close()
  const out: Block[] = []
  for (let b of p.blocks) {
    let t = strip(b.text.split('\n').map((x) => strip(x)).join('\n'))
    if (out.length && ['abs', 'li'].includes(out[out.length - 1].style) && fullmatch(RE_LONE_NUM, out[out.length - 1].text) && ['abs', 'li'].includes(b.style) && t) {
      const prev = out.pop()!
      t = `${prev.text} ${t}`
      b = B(prev.style, t, prev.indent)
    }
    t = /^[▼►◄]/u.test(t) ? strip(sub(py('[▼►◄]\\s*[A-Z]?\\d*\\s*'), '', t)) : t
    if (!t || fullmatch(py('[▼►◄\\s]+(?:[A-Z]\\d*)?'), t)) continue
    if (match(RE_KONS_HEADER, t)) continue
    out.push(B(b.style, t, b.indent))
  }
  return out
}

// ====================================================================== articles
const RE_ART = py('^(?:Artikel|Art\\.?)\\s+(\\d+[a-z]*)\\b\\s*(.*)$', 'si')
const RE_ANNEX = py('^(ANHANG|ANLAGE|PROTOKOLL)\\b\\s*([IVXLC\\d]+[a-z]*)?', 'i')

export interface Section {
  key: string
  label: string
  num: string | null
  heading: string | null
  blocks: Block[]
}

/** Split an act into Eingangsteil (title, recitals), Art 1…n and annexes. */
export function sections(blocks: Block[], titleLabel = 'Titel'): Section[] {
  const out: Section[] = [{ key: 'pre', label: titleLabel, num: null, heading: null, blocks: [] }]
  const pending: Block[] = []
  const seen = new Map<string, number>()
  const add = (key: string, label: string, num: string | null): Section => {
    const n = seen.get(key) ?? 0
    seen.set(key, n + 1)
    const s: Section = { key: n === 0 ? key : `${key}~${n}`, label, num, heading: null, blocks: [...pending] }
    pending.length = 0
    out.push(s)
    return s
  }
  let cur = out[0]
  for (let b of blocks) {
    const txt = b.text
    if (b.style === 'art' || (['ptitle', 'h2', 'h3'].includes(b.style) && match(RE_ART, txt) && txt.length < 120)) {
      const m = match(RE_ART, txt)
      if (m) {
        const num = m[1]
        cur = add(`art${num.toLowerCase()}`, `Art ${num}`, num)
        const rest = strip(m[2])
        cur.blocks.push(B('ptitle', `Artikel ${num}`))
        if (rest) {
          cur.heading = rest.replace(/\n/g, ' ')
          cur.blocks.push(B('h3', cur.heading))
        }
        continue
      }
    }
    let m2: RegExpExecArray | null
    if (['h1', 'h2'].includes(b.style) && (m2 = match(RE_ANNEX, txt)) && txt.length < 80 && out.length > 1) {
      const label = strip(`${m2[1][0].toUpperCase() + m2[1].slice(1).toLowerCase()} ${m2[2] || ''}`)
      cur = add('anh-' + (m2[2] || String(out.length)).toLowerCase(), label, null)
      cur.blocks.push(B('h2', txt))
      continue
    }
    if (b.style === 'h3' && cur.num !== null && cur.heading === null && cur.blocks.length <= 1 + cur.blocks.filter((x) => x.style === 'h2').length) {
      cur.heading = txt
      cur.blocks.push(B('h3', txt))
      continue
    }
    if (b.style === 'h2' && out.length > 1 && cur.key.startsWith('art') && (pending.length || match(py('^(KAPITEL|ABSCHNITT|TITEL|TEIL|UNTERABSCHNITT)\\b', 'i'), txt))) {
      pending.push(b)
      continue
    }
    if (b.style === 'art') b = B('ptitle', txt)
    if (pending.length && cur.key.startsWith('art')) {
      cur.blocks.push(...pending)
      pending.length = 0
    }
    cur.blocks.push(b)
  }
  if (pending.length) cur.blocks.push(...pending)
  if (!out[0].blocks.length) out.shift()
  return out
}

export function articleHeading(blocks: Block[]): string | null {
  for (const b of blocks.slice(0, 6)) if (b.style === 'h3') return b.text
  return null
}

export { search as _search, sortedBy as _sortedBy }
