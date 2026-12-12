// Quick-search: turn what the user typed into precise RIS queries (deterministic rules).
// Port of ris_core/query.py. Returns candidate Queries, best first; anything not recognised
// becomes a 'search' query, which the service may hand to the AI fallback.

import * as eurlex from './eurlex.ts'
import { Q, type Query } from './models.ts'
import { normGp } from './parlament.ts'
import { capitalize, fullmatch, int, match, py, rstrip, search, strip } from './pyre.ts'

export const ARTIKEL_LAWS = new Set(['b-vg', 'bvg', 'emrk', 'stgg', 'eu-v', 'euv', 'aeuv', 'grc', 'bvg-kinderrechte', 'pers-frg', 'ohg-bvg', 'grundrechtecharta'])
const ALIASES: Record<string, string> = {
  bvg: 'B-VG', mrk: 'EMRK', stgg: 'StGG', ugb: 'UGB', abgb: 'ABGB', verfassung: 'B-VG', bundesverfassung: 'B-VG', strafgesetzbuch: 'StGB',
  zivilprozessordnung: 'ZPO', exekutionsordnung: 'EO', mietrechtsgesetz: 'MRG', konsumentenschutzgesetz: 'KSchG', dsg: 'DSG', avg: 'AVG', stpo: 'StPO'
}

const RE_ECLI = py('^ecli:at:([a-z0-9]+):(\\d{4}):([a-z0-9.]+)$', 'i')
const RE_RS = py('^rs\\s*(\\d{7})$', 'i')
const RE_BGBL = py('^bgbl\\.?\\s*(?:(i{1,3}|[123])\\b\\.?)?\\s*(?:nr\\.?\\s*)?(\\d{1,4})\\s*/\\s*(\\d{2,4})$', 'i')
const RE_BGBL_YEARFIRST = py('^bgbl\\.?\\s*(i{1,3}|[123])\\.?\\s*((?:19|20)\\d{2})\\s*/\\s*(\\d{1,4})$', 'i')
const RE_VWGH = py('^(?:(ra|ro|fr|fe|ko|ap|ms)\\s*)?((?:19|20)\\d{2})/(\\d{2})/(\\d{4})(?:-\\d+)?$', 'i')
const RE_VFGH = py('^(g|v|e|b|u|w|a|ka|kr|kv|sv|st|wi|f|r)\\s*(\\d{1,5}(?:-\\d+)?)/(\\d{2,4})(?:\\s*\\(.*\\))?$', 'i')
const RE_JUSTIZ = py('^(\\d{1,3})\\s*([a-z]{1,5})\\s*(\\d{1,5})\\s*/\\s*(\\d{2,4})\\s*([a-z])?$', 'i')
const RE_BVWG = py('^([wlig]\\d{3})\\s+(\\d{7}-\\d+)$', 'i')
const RE_LVWG = py('^lvwg[-\\s]', 'i')
const RE_RV = py('^(?:rv|regv|regierungsvorlagen?|erl(?:äuterungen)?\\.?(?:\\s*rv)?)\\s*[:\\s]\\s*(.+)$', 'i')
const RE_JUD = py('^(?:jud(?:ikatur)?|rspr|rechtsprechung|entscheidungen|urteile|ogh|vfgh|vwgh)\\s*(?:zu(?:m|r)?\\s+)?(.+)$', 'i')
const RE_RV_HINT = py('\\b(rv|regv|regierungsvorlage|erl(?:äut\\w*)?|eb|erlrv)\\b|d\\.\\s?b\\b|\\bdb\\b|beilagen|blg', 'i')
const RE_RV_NR = py(
  '^(?:(?:erl(?:äut\\w*)?|eb|erlrv)\\.?\\s*)?(?:(?:rv|regv|regierungsvorlage)\\.?\\s*)?(?:nr\\.?\\s*)?' +
    '(\\d{1,5})\\s*(?:d\\.?\\s?b\\.?|db|der\\s+beilagen|beilagen|blg\\.?\\s*nr\\.?|blgnr\\.?)?\\s*' +
    '(?:zu\\s+den\\s+sten\\.?\\s*prot\\w*\\.?\\s*(?:des\\s+nr\\.?)?|nr\\.?)?\\s*,?\\s*' +
    '(?:([ivxl]+|\\d{1,2})\\.?\\s*(?:gp\\.?)?)?$', 'i')
const RE_BFG = py('^(rv|rs|fsrv|ro|vh|ah|av|rd|rr)\\s*/\\s*(\\d{7})\\s*/\\s*(\\d{4})$', 'i')
const RE_UFS = py('^(rv|fsrv|zrv|rd)\\s*/\\s*(\\d{4})-([wlgsikf])/(\\d{2})$', 'i')
const RE_BMF_GZ = py('^(?:gz\\s+)?(bmf-\\d{6}/\\d{4}-[ivx]+/\\d+/\\d{4}|20\\d{2}-0\\.\\d{3}\\.\\d{3})$', 'i')
export const RICHTLINIEN: Record<string, string> = {
  estr: 'EStR', lstr: 'LStR', kstr: 'KStR', ustr: 'UStR', lrl: 'LRL', umgrstr: 'UmgrStR', vpr: 'VPR', invfr: 'InvFR', gebr: 'GebR', stiftr: 'StiftR',
  grestr: 'GrEStR', kr: 'KR', 'bao-rl': 'BAO-RL', rae: 'RAE', 'dba-rl': 'DBA-RL'
}
const RE_RL = py('^([a-zäöü][a-zäöü-]*?)\\s*((?:19|20)\\d{2})?\\s*,?\\s*(?:rz\\.?\\s*(\\d+[a-z]?))?$', 'i')
const RE_RL_RZFIRST = py('^rz\\.?\\s*(\\d+[a-z]?)\\s+([a-zäöü][a-zäöü-]*)\\s*((?:19|20)\\d{2})?$', 'i')
const RE_FINDOK = py('^(findok|bfg|bmf|richtlinien?|erlass|ufs)\\s*[:\\s]\\s*(.+)$', 'i')
const RE_SECTION = py('^\\d+[a-z]{0,2}$', 'i')
const SUB_MARKERS = new Set(['abs', 'absatz', 'z', 'ziff', 'ziffer', 'lit', 'litera', 'satz', 's', 'ua', 'uz', 'uabs', 'unterabs', 'unterabsatz', 'buchst', 'buchstabe', 'nr', 'ziff.', 'spstr'])
const TAIL_MARKERS = new Set(['f', 'ff', 'ff.', 'f.', 'idgf', 'aF', 'nf', 'iVm', 'ivm'])

function clean(s: string): string {
  s = strip(s)
  s = s.replaceAll('§§', '§ ').replaceAll('§', ' § ')
  s = s.replace(/\s+/gu, ' ')
  return strip(s)
}

function normLaw(tokens: string[]): string {
  const law = strip(tokens.join(' '), ' ,.;')
  return ALIASES[law.toLowerCase()] ?? law
}

function courtFromWord(w: string): string | null {
  return ({ ogh: 'Justiz', vfgh: 'Vfgh', vwgh: 'Vwgh', bvwg: 'Bvwg' } as Record<string, string>)[w.toLowerCase()] ?? null
}

function roman(x: string): string {
  x = x.toUpperCase()
  return ({ '1': 'I', '2': 'II', '3': 'III' } as Record<string, string>)[x] ?? x
}

export function parse(raw: string): Query[] {
  const s = clean(raw)
  if (!s) return []
  const low = s.toLowerCase()
  const compact = low.replace(/\s+/gu, ' ')
  let m: RegExpExecArray | null

  const eu = parseEu(compact, s)
  if (eu) return [eu]
  if (match(RE_ECLI, compact.replaceAll(' ', ''))) return [Q('decision', { ecli: strip(raw).toUpperCase(), note: 'ECLI' })]
  if ((m = match(RE_RS, compact))) return [Q('decision', { court: 'Justiz', rs: `RS${m[1]}`, note: 'Rechtssatznummer' })]
  if ((m = match(RE_BGBL_YEARFIRST, compact))) return [Q('bgbl', { bgbl_teil: roman(m[1]), bgbl_jahr: m[2], bgbl_nr: m[3], note: 'BGBl' })]
  if ((m = match(RE_BGBL, compact))) {
    const teil = m[1] ? roman(m[1]) : 'I'
    let jahr = m[3]
    if (jahr.length === 2) jahr = (int(jahr) < 50 ? '20' : '19') + jahr
    const note = 'BGBl' + (m[1] ? '' : ' (Teil I angenommen)')
    return [Q('bgbl', { bgbl_teil: teil, bgbl_jahr: jahr, bgbl_nr: m[2], note })]
  }
  if ((m = match(RE_BFG, compact))) return [Q('findok', { gz: `${m[1].toUpperCase()}/${m[2]}/${m[3]}`, court: 'BFG', note: 'GZ BFG (Findok)' })]
  if ((m = match(RE_UFS, compact))) return [Q('findok', { gz: `${m[1].toUpperCase()}/${m[2]}-${m[3].toUpperCase()}/${m[4]}`, court: 'BFG', note: 'GZ UFS (Findok)' })]
  if ((m = match(RE_BMF_GZ, compact))) {
    const gz = m[1].toLowerCase().startsWith('bmf') ? m[1].toUpperCase() : m[1]
    return [Q('findok', { gz, court: 'BMF', note: 'GZ BMF (Findok)' })]
  }
  if (search(RE_RV_HINT, compact) && (m = match(RE_RV_NR, compact))) return [Q('regv', { doc_nr: m[1], gp: normGp(m[2]), note: 'RV (Parlament)' })]
  const rl = richtlinie(compact)
  if (rl) return [rl]
  if ((m = match(RE_FINDOK, s))) {
    const reg = ({ bfg: 'BFG', ufs: 'BFG', bmf: 'BMF', richtlinie: 'BMF', richtlinien: 'BMF', erlass: 'BMF' } as Record<string, string>)[m[1].toLowerCase()] ?? null
    return [Q('findok', { text: strip(m[2]), court: reg, note: 'Findok-Suche' })]
  }
  if ((m = match(RE_RV, s))) return [Q('regv', { text: strip(m[1]), note: 'Regierungsvorlage' })]
  if ((m = match(RE_BVWG, compact))) return [Q('decision', { court: 'Bvwg', gz: `${m[1].toUpperCase()} ${m[2]}`, note: 'GZ BVwG' })]
  if ((m = match(RE_VWGH, compact))) {
    const pre = capitalize(m[1] || '')
    return [Q('decision', { court: 'Vwgh', gz: strip(`${pre} ${m[2]}/${m[3]}/${m[4]}`), note: 'GZ VwGH' })]
  }
  if ((m = match(RE_JUSTIZ, compact))) {
    const [, senat, reg, nr, jahr, chk] = m
    if (!SUB_MARKERS.has(reg.toLowerCase())) return [Q('decision', { court: 'Justiz', gz: `${senat}${capitalize(reg)}${nr}/${jahr}${chk || ''}`, note: 'GZ Justiz' })]
  }
  if ((m = match(RE_VFGH, compact))) return [Q('decision', { court: 'Vfgh', gz: `${m[1].toUpperCase()} ${m[2]}/${m[3]}`, note: 'GZ VfGH' })]
  if (match(RE_LVWG, compact)) return [Q('decision', { court: 'Lvwg', gz: s, note: 'GZ LVwG' })]

  // ---- "jud zu 1295 abgb": case law citing a norm
  if ((m = match(RE_JUD, s))) {
    const court = courtFromWord(low.split(/\s+/u)[0]) || 'Justiz'
    const inner = parse(m[1])
    if (inner.length && (inner[0].kind === 'norm' || inner[0].kind === 'law')) {
      const q = inner[0]
      const norm = q.section ? `${q.section} ${q.law}` : q.law
      return [Q('decision', { court, text: norm, note: 'Judikatur zur Norm' })]
    }
    return [Q('decision', { court, text: m[1], note: 'Judikatur-Volltext' })]
  }

  // ---- norm citation
  const toks = s.split(' ')
  let sectionType = 'Paragraph'
  let section: string | null = null
  const lawToks: string[] = []
  let skipNext = false
  let explicit = false
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]
    const tl = strip(t.toLowerCase(), ',.;')
    if (skipNext) {
      skipNext = false
      continue
    }
    if (tl === '§') {
      explicit = true
      continue
    }
    if (['art', 'art.', 'artikel'].includes(tl)) {
      sectionType = 'Artikel'
      explicit = true
      continue
    }
    if (['anl', 'anl.', 'anlage'].includes(tl)) {
      sectionType = 'Anlage'
      explicit = true
      continue
    }
    if (['erwg', 'erwgr', 'erwägungsgrund', 'erw', 'erwgrd', 'rec', 'recital'].includes(tl)) {
      sectionType = 'Erwägungsgrund'
      explicit = true
      continue
    }
    if (SUB_MARKERS.has(tl)) {
      skipNext = true
      continue
    }
    if (TAIL_MARKERS.has(tl)) continue
    if (lawToks.length && !explicit && fullmatch(py('(?:19|20)\\d{2}'), tl) && i > 0 && !SUB_MARKERS.has(strip(toks[i - 1].toLowerCase(), ',.;'))) {
      lawToks.push(strip(t, ',;'))
      continue
    }
    if (section === null && match(RE_SECTION, tl)) {
      section = tl
      continue
    }
    if (section !== null && match(RE_SECTION, tl) && !lawToks.length) continue
    lawToks.push(strip(t, ',;'))
  }
  const law = normLaw(lawToks)

  const euLaw = law ? eurlex.lookupName(law) || eurlex.parseAct(law) : null
  if (law && euLaw) {
    const [celex, label] = euLaw
    if (section) {
      const badge = celex.slice(0, 1) === '1' ? 'EU-Vtr' : eurlex.kindOf(celex)
      return [Q('eu', { law: label, celex, section, section_type: sectionType === 'Erwägungsgrund' ? 'Erwägungsgrund' : 'Artikel', badge, note: 'EU-Norm (EUR-Lex)' })]
    }
    if (lawToks.length <= 4) return [Q('eu', { law: label, celex, badge: eurlex.kindOf(celex), note: 'EU-Rechtsakt (EUR-Lex)' })]
  }

  if (section && law) {
    if (sectionType === 'Paragraph' && !explicit && ARTIKEL_LAWS.has(law.toLowerCase())) sectionType = 'Artikel'
    return [Q('norm', { law, section, section_type: sectionType, note: 'Normzitat' })]
  }
  if (law && lawToks.length <= 3 && !section) return [Q('law', { law, note: 'Gesetz' }), Q('search', { text: s, note: 'Volltext' })]
  return [Q('search', { text: s, note: 'Volltext' })]
}

/** EU identifiers: CELEX, ECLI:EU, case numbers, COM documents, act numbers, 'eu …' search. */
export function parseEu(compact: string, s: string): Query | null {
  const flat = compact.replaceAll(' ', '')
  let m: RegExpExecArray | null
  if ((m = match(eurlex.RE_ECLI_EU, flat))) return Q('eu', { ecli: flat.toUpperCase(), badge: m[1].toLowerCase() === 't' ? 'EuG' : 'EuGH', note: 'ECLI (EuGH/EuG)' })
  if ((m = match(eurlex.RE_CELEX, flat)) && flat.length >= 9) {
    let celex = flat.toUpperCase()
    if (celex.startsWith('CELEX:')) celex = celex.slice(6)
    else if (celex.startsWith('CELEX')) celex = celex.slice(5)
    if (celex.endsWith('/TXT')) celex = celex.slice(0, -4)
    return Q('eu', { celex, badge: eurlex.kindOf(celex), note: 'CELEX-Nummer' })
  }
  if ((m = match(eurlex.RE_CASE, compact))) {
    const g = m.groups!
    const court = g.court.toUpperCase()
    const pre = rstrip((g.pre || '').toLowerCase(), '.')
    const opinion = ['sa', 'schlussanträge', 'ga'].includes(pre)
    const kase = `${court}-${int(g.nr)}/${g.yy}`
    const badge = opinion ? 'GA' : court === 'T' || court === 'F' ? 'EuG' : 'EuGH'
    return Q('eu', { case: kase, court, gz: g.nr, text: g.yy, badge, note: 'Rechtssache ' + (opinion ? '(Schlussanträge)' : 'EuGH/EuG') })
  }
  if ((m = match(eurlex.RE_CASE_OLD, compact))) {
    const g = m.groups!
    return Q('eu', { case: `${int(g.nr)}/${g.yy}`, court: 'C', gz: g.nr, text: g.yy, badge: 'EuGH', note: 'Rechtssache (alt)' })
  }
  if ((m = match(eurlex.RE_COM, compact))) {
    const celex = `5${m[1]}PC${String(int(m[2])).padStart(4, '0')}`
    return Q('eu', { celex, law: `COM(${m[1]}) ${int(m[2])}`, badge: 'COM', note: 'Kommissionsvorschlag' })
  }
  const act = eurlex.parseAct(compact)
  if (act) {
    const [celex, label] = act
    return Q('eu', { celex, law: label, badge: eurlex.kindOf(celex), note: 'EU-Rechtsakt' })
  }
  if ((m = match(eurlex.RE_EUSEARCH, s))) {
    const word = m[1].toLowerCase()
    const caseLaw = word === 'eugh' || word === 'eug'
    return Q('eu', { text: strip(m[2]), court: caseLaw ? 'C' : null, badge: caseLaw ? 'EuGH' : 'EU', note: 'EUR-Lex-Suche' + (caseLaw ? ' (Rechtsprechung)' : '') })
  }
  return null
}

/** 'estr rz 102', 'EStR 2000 Rz 102', 'rz 102 estr', 'lstr' -> Findok Richtlinie. */
function richtlinie(compact: string): Query | null {
  let abk: string | undefined
  let year: string | undefined
  let rz: string | undefined
  let m: RegExpExecArray | null
  if ((m = match(RE_RL_RZFIRST, compact))) [, rz, abk, year] = m
  else if ((m = match(RE_RL, compact))) [, abk, year, rz] = m
  if (!abk) return null
  const key = abk.toLowerCase()
  if (!(key in RICHTLINIEN) && !(rz && search(py('(r|rl)$'), key))) return null
  let name = RICHTLINIEN[key] ?? abk
  if (year) name = `${name} ${year}`
  return Q('findok', { law: name, section: rz ?? null, note: 'Richtlinie (Findok)' })
}
