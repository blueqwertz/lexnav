// The one keymap of the desktop app. Every command has an id, a title (menu / palette), a
// help text and its keys per platform. The renderer dispatches key presses from it, the help
// dialog (?) and the command palette (F2) list it, the native menu takes its accelerators from
// it (src/main/menu.ts). Keys follow the TUI (README „Tasten“); on the Mac ⌘ variants are added.
//
// Key spec: modifiers in the order ctrl+alt+shift+cmd, then the key. A printable key is the
// character it produces ('G' = Shift+g, '?' , '+', '<'); with ctrl/alt/cmd letters are lower
// case and Shift is explicit ('cmd+shift+p'). Named keys: esc enter tab space up down left right
// pgup pgdown home end delete backspace f1…f12.

export type Platform = 'mac' | 'other'

export type HelpGroup =
  | 'Suche'
  | 'Lesen'
  | 'Im Dokument'
  | 'Split-Ansicht'
  | 'Fassungen · Judikatur · Watchlist'
  | 'Markieren'
  | 'Projekte / Griffband'
  | 'Tabs'
  | 'Ansicht'
  | 'App'

export interface CommandDef {
  id: string
  title: string
  help?: string
  group: HelpGroup
  /** keys on every platform */
  keys?: string[]
  /** extra keys on the Mac (⌘ variants) */
  mac?: string[]
  /** extra keys on Linux / Windows */
  other?: string[]
  /** keys only shown in the help, handled elsewhere (find bar, lists) */
  display?: string[]
  /** context condition for the key: 'version', '!version', 'selection && !compare' … */
  when?: string
  /** the key also works while a text field has the focus (only ctrl/cmd combos) */
  global?: boolean
  /** not in the command palette */
  noPalette?: boolean
}

export const COMMANDS: CommandDef[] = [
  // ------------------------------------------------------------------ Suche
  { id: 'quickSearch', title: 'Quick Search …', help: 'Zitat, Geschäftszahl, BGBl, RV, Findok, EU, Stichworte', group: 'Suche', keys: ['/', 'ctrl+k'], mac: ['cmd+k'], global: true },
  { id: 'find', title: 'Im Dokument suchen …', help: 'ganzes Gesetz/Dokument: §, Art., Rz, Rn, Überschrift, Text – auch ungeladene Teile', group: 'Suche', keys: ['ctrl+f'], mac: ['cmd+f'], global: true },
  { id: 'findNext', title: 'Nächster Treffer', help: 'während einer Suche (auch n, Enter)', group: 'Suche', mac: ['cmd+g'], other: ['f3'], display: ['n', 'enter'], global: true },
  { id: 'findPrev', title: 'Voriger Treffer', help: 'während einer Suche (auch p, Shift+Enter)', group: 'Suche', mac: ['cmd+shift+g'], other: ['shift+f3'], display: ['p', 'shift+enter'], global: true },
  { id: 'jump', title: 'Zu Bestimmung springen …', help: '1295 · § 5a · Art. 7 · Wort aus der Überschrift', group: 'Suche', keys: ['ctrl+g'], mac: ['cmd+l'], global: true },

  // ------------------------------------------------------------------ Lesen
  { id: 'nextPart', title: 'Nächster §', help: 'nächster § · Artikel · Abschnitt · RV-Dokument (während einer Suche: Treffer)', group: 'Lesen', keys: ['n'], mac: ['cmd+down'] },
  { id: 'prevPart', title: 'Voriger §', help: 'voriger § (während einer Suche: Treffer)', group: 'Lesen', keys: ['p'], mac: ['cmd+up'] },
  { id: 'pageDown', title: 'Seite vor', group: 'Lesen', keys: ['space', 'pgdown'], noPalette: true },
  { id: 'pageUp', title: 'Seite zurück', group: 'Lesen', keys: ['shift+space', 'pgup'], noPalette: true },
  { id: 'lineDown', title: 'Absatz vor', help: 'Cursor (Absatz) weiter', group: 'Lesen', keys: ['j', 'down'], noPalette: true },
  { id: 'lineUp', title: 'Absatz zurück', group: 'Lesen', keys: ['k', 'up'], noPalette: true },
  { id: 'top', title: 'Anfang', help: 'Anfang des Gesetzes / Dokuments', group: 'Lesen', keys: ['g', 'home'] },
  { id: 'bottom', title: 'Ende', help: 'Ende des Gesetzes / Dokuments', group: 'Lesen', keys: ['G', 'end'] },
  { id: 'references', title: 'Verweise …', help: '§ → geändert durch BGBl + Fassungen + Judikatur · RV → Gesetze/BGBl · EU → Fassungen + EuGH', group: 'Lesen', keys: ['r'] },
  { id: 'openBrowser', title: 'Im Browser öffnen', help: 'RIS / Findok / Parlament / EUR-Lex', group: 'Lesen', keys: ['o'] },
  { id: 'citation', title: 'Zitat kopieren', help: 'z. B. § 879 ABGB idF BGBl I 2018/32', group: 'Lesen', keys: ['y'], mac: ['cmd+shift+c'] },
  { id: 'escape', title: 'Zurück / schließen', help: 'Auswahl / Treffer-Markierung weg → Fassung → § im Gesetz → Split zu', group: 'Lesen', keys: ['esc'], noPalette: true },

  // ------------------------------------------------------------------ Split
  { id: 'splitToggle', title: 'Split-Ansicht ein/aus', help: 'zwei Dokumente nebeneinander, getrennt bedienbar', group: 'Split-Ansicht', keys: ['t'], mac: ['cmd+shift+d'], other: ['ctrl+shift+d'] },
  { id: 'focusCycle', title: 'Andere Seite / Fokus', help: 'Split: andere Seite · sonst Fokus Griffband → Inhalt → Text', group: 'Split-Ansicht', keys: ['tab'], noPalette: true },
  { id: 'focusCycleBack', title: 'Fokus zurück', group: 'Split-Ansicht', keys: ['shift+tab'], noPalette: true },
  { id: 'splitOther', title: 'Split: andere Seite', help: 'Fokus auf die andere Seite', group: 'Split-Ansicht' },
  { id: 'openInOther', title: 'In der anderen Seite öffnen', help: 'aktuelles Dokument am selben Ort in der anderen Hälfte (öffnet den Split)', group: 'Split-Ansicht' },

  // ------------------------------------------------------------------ Fassungen
  { id: 'fassungen', title: 'Fassungen dieses § …', help: 'Historie: öffnen, Vergleich mit der geltenden, Diff zur vorigen', group: 'Fassungen · Judikatur · Watchlist', keys: ['f'] },
  { id: 'compareCurrent', title: 'Fassungsvergleich mit geltender', help: 'in einer Fassung (nochmal: zurück zur Fassung)', group: 'Fassungen · Judikatur · Watchlist', keys: ['c'], when: 'version && !selection' },
  { id: 'compareLayout', title: 'Vergleich: side-by-side ↔ Markup', help: 'im Vergleich / Diff (gemerkt)', group: 'Fassungen · Judikatur · Watchlist', keys: ['s'], when: 'version' },
  { id: 'diffPrevious', title: 'Diff zur vorigen Fassung', help: 'was die letzte Novelle geändert hat', group: 'Fassungen · Judikatur · Watchlist', keys: ['d'] },
  { id: 'versionPrev', title: 'Ältere Fassung', help: 'in Fassung / Vergleich / Diff', group: 'Fassungen · Judikatur · Watchlist', keys: ['<'] },
  { id: 'versionNext', title: 'Neuere Fassung', group: 'Fassungen · Judikatur · Watchlist', keys: ['>'] },
  { id: 'backToLaw', title: 'Zurück zum § im Gesetz', help: 'aus Fassung / Vergleich (auch Esc)', group: 'Fassungen · Judikatur · Watchlist', mac: ['cmd+['], other: ['alt+left'] },
  { id: 'lawAt', title: 'Fassung zum Stichtag …', help: 'ganzes Gesetz zu einem Datum, am selben §', group: 'Fassungen · Judikatur · Watchlist', keys: ['D'] },
  { id: 'judikatur', title: 'Judikatur zum § …', help: 'OGH, VwGH, VfGH, BVwG – neueste zuerst', group: 'Fassungen · Judikatur · Watchlist', keys: ['J'] },
  { id: 'watchToggle', title: 'Beobachten ein/aus', help: '§ auf der Watchlist', group: 'Fassungen · Judikatur · Watchlist', keys: ['W'] },
  { id: 'watchLaw', title: 'Gesetz beobachten ein/aus', help: 'ganzes offenes Gesetz auf der Watchlist', group: 'Fassungen · Judikatur · Watchlist' },
  { id: 'watchlist', title: 'Watchlist …', help: 'geändert seit letztem Besuch → Diff', group: 'Fassungen · Judikatur · Watchlist', keys: ['ctrl+w'], global: true },
  { id: 'watchCheck', title: 'Watchlist jetzt prüfen', help: 'neue BGBl seit dem letzten Besuch?', group: 'Fassungen · Judikatur · Watchlist' },

  // ------------------------------------------------------------------ Markieren
  { id: 'select', title: 'Auswahl starten/beenden', help: 'dann j/k (oder Maus ziehen, Shift+Pfeile)', group: 'Markieren', keys: ['v'] },
  { id: 'mark1', title: 'Markieren: gelb', help: 'ohne Auswahl: ganzer Absatz', group: 'Markieren', keys: ['1'] },
  { id: 'mark2', title: 'Markieren: grün', group: 'Markieren', keys: ['2'] },
  { id: 'mark3', title: 'Markieren: blau', group: 'Markieren', keys: ['3'] },
  { id: 'mark4', title: 'Markieren: rosa', group: 'Markieren', keys: ['4'] },
  { id: 'unmark', title: 'Markierung entfernen', help: 'unter dem Cursor (sonst alle im Absatz)', group: 'Markieren', keys: ['x'] },
  { id: 'copy', title: 'Auswahl kopieren', help: 'in einer Fassung: v … c', group: 'Markieren', keys: ['c'], when: '!version || selection' },
  { id: 'highlights', title: 'Markierungen …', help: 'alle Markierungen (Entf löscht)', group: 'Markieren', keys: ['m'], mac: ['cmd+shift+m'] },

  // ------------------------------------------------------------------ Projekte
  { id: 'projects', title: 'Projekte …', help: 'Projekt wählen / anlegen (Entf 2×: löschen)', group: 'Projekte / Griffband', keys: ['ctrl+p'], mac: ['cmd+p'], global: true },
  { id: 'addToProject', title: 'Ins Griffband', help: 'aktuelles Gesetz / Dokument ins Projekt', group: 'Projekte / Griffband', keys: ['+'], mac: ['cmd+d'] },
  { id: 'newTab', title: 'Neuer Tab', help: 'eigene Ansicht (auch mit Split) – je Projekt gemerkt', group: 'Tabs', mac: ['cmd+t'], other: ['ctrl+shift+t'], global: true },
  { id: 'closeTab', title: 'Tab schließen', help: 'letzter Tab: App beenden', group: 'Tabs', mac: ['cmd+w'], other: ['ctrl+f4'], global: true },
  { id: 'nextTab', title: 'Nächster Tab', group: 'Tabs', keys: ['ctrl+tab'], mac: ['cmd+alt+right'], global: true },
  { id: 'prevTab', title: 'Voriger Tab', group: 'Tabs', keys: ['ctrl+shift+tab'], mac: ['cmd+alt+left'], global: true },
  { id: 'removeGriff', title: 'Aus dem Griffband entfernen', help: 'offenes Gesetz / Dokument aus dem Projekt', group: 'Projekte / Griffband' },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(
    (n): CommandDef => ({
      id: `griff${n}`,
      title: `Register ${n} öffnen`,
      group: 'Projekte / Griffband',
      keys: [`alt+${n}`],
      mac: [`cmd+${n}`],
      global: true,
      noPalette: true
    })
  ),

  // ------------------------------------------------------------------ Ansicht
  { id: 'tocToggle', title: 'Inhaltsverzeichnis ein/aus', group: 'Ansicht', keys: ['ctrl+b'], mac: ['cmd+b'] },
  { id: 'sidebarToggle', title: 'Seitenleiste ein/aus', help: 'Griffband · Projekte · Watchlist · zuletzt', group: 'Ansicht', keys: ['ctrl+shift+b'], mac: ['cmd+shift+b'] },
  { id: 'rightPanelToggle', title: 'Rechte Leiste ein/aus', help: 'Verweise', group: 'Ansicht', keys: ['ctrl+alt+b'], mac: ['cmd+alt+b'] },
  { id: 'themeToggle', title: 'Hell ↔ dunkel', help: 'gemerkt (wie in der TUI)', group: 'Ansicht', keys: ['ctrl+t'] },
  { id: 'themeLight', title: 'Darstellung: hell', group: 'Ansicht' },
  { id: 'themeDark', title: 'Darstellung: dunkel', group: 'Ansicht' },
  { id: 'themeAuto', title: 'Darstellung: automatisch', help: 'wie das System', group: 'Ansicht' },
  { id: 'fontToggle', title: 'Leseschrift: Serif ↔ Sans', group: 'Ansicht' },

  // ------------------------------------------------------------------ App
  { id: 'palette', title: 'Befehle …', help: 'alle Befehle, tippen filtert', group: 'App', keys: ['f2'], mac: ['cmd+shift+p'], other: ['ctrl+shift+p'], global: true },
  { id: 'help', title: 'Tastenkürzel …', help: 'diese Übersicht', group: 'App', keys: ['?', 'f1'] },
  { id: 'about', title: 'Über LexNav …', help: 'Version, Datenquellen, Hinweise, Lizenzen', group: 'App' },
  { id: 'settings', title: 'Einstellungen …', group: 'App', mac: ['cmd+,'], other: ['ctrl+,'], global: true },
  { id: 'dataExport', title: 'Daten exportieren …', help: 'Markierungen, Projekte, Watchlist als JSON (Gerätewechsel)', group: 'App' },
  { id: 'dataImport', title: 'Daten importieren …', help: 'JSON-Export einlesen und zusammenführen', group: 'App' },
  { id: 'bridgeRestart', title: 'Bridge neu starten', help: 'Python-Kern (ris_core.bridge) neu starten', group: 'App' },
  { id: 'quit', title: 'Beenden', group: 'App', other: ['ctrl+q'], mac: ['cmd+q'], global: true }
]

export const COMMAND_BY_ID: Record<string, CommandDef> = Object.fromEntries(COMMANDS.map((c) => [c.id, c]))

export function keysFor(c: CommandDef, platform: Platform): string[] {
  return [...(c.keys ?? []), ...((platform === 'mac' ? c.mac : c.other) ?? [])]
}

// ---------------------------------------------------------------------- key events

const NAMED: Record<string, string> = {
  Escape: 'esc',
  Esc: 'esc',
  Enter: 'enter',
  Tab: 'tab',
  ' ': 'space',
  Spacebar: 'space',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  PageUp: 'pgup',
  PageDown: 'pgdown',
  Home: 'home',
  End: 'end',
  Delete: 'delete',
  Backspace: 'backspace'
}

export interface KeyLike {
  key: string
  code?: string
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  metaKey?: boolean
}

/** KeyboardEvent → key spec ('' for a bare modifier key). */
export function eventToSpec(e: KeyLike, platform: Platform): string {
  const k = e.key
  if (['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'OS', 'Dead', 'Unidentified'].includes(k)) return ''
  const ctrl = !!e.ctrlKey
  const cmd = platform === 'mac' ? !!e.metaKey : false
  // AltGr on Windows/Linux arrives as ctrl+alt: the character it produced counts, not the combo
  const altGr = platform !== 'mac' && ctrl && !!e.altKey && k.length === 1 && !/^[a-z0-9]$/i.test(k)
  const alt = !!e.altKey && !altGr
  const ctrlEff = ctrl && !altGr
  let name = NAMED[k]
  if (!name && /^F\d{1,2}$/.test(k)) name = k.toLowerCase()
  const mods = (shift: boolean) =>
    (ctrlEff ? 'ctrl+' : '') + (alt ? 'alt+' : '') + (shift ? 'shift+' : '') + (cmd ? 'cmd+' : '')
  if (name) return mods(!!e.shiftKey) + name
  if (alt || ctrlEff || cmd) {
    // with a modifier: the physical key (Alt on the Mac produces '¡' for Alt+1 …)
    let base = k
    const code = e.code ?? ''
    if (/^Key[A-Z]$/.test(code)) base = code.slice(3).toLowerCase()
    else if (/^Digit\d$/.test(code)) base = code.slice(5)
    else if (base.length === 1) base = base.toLowerCase()
    return mods(!!e.shiftKey) + base
  }
  if (k.length === 1) return k // printable: Shift is in the character ('G', '?', '>')
  return ''
}

// ---------------------------------------------------------------------- when-conditions

export type Ctx = Record<string, boolean>

/** 'a && !b', 'a || b && c' (&& binds tighter). Unknown names are false. */
export function evalWhen(when: string | undefined, ctx: Ctx): boolean {
  if (!when) return true
  return when.split('||').some((alt) =>
    alt
      .split('&&')
      .map((t) => t.trim())
      .filter(Boolean)
      .every((t) => (t.startsWith('!') ? !ctx[t.slice(1).trim()] : !!ctx[t]))
  )
}

/** ctrl/cmd/alt combos and function keys – the only keys that work inside text fields. */
export function isCombo(spec: string): boolean {
  return /(^|\+)(ctrl|cmd|alt)\+/.test(spec) || /^(shift\+)?f\d+$/.test(spec)
}

/** The command a key press runs (first match whose `when` holds). In a text field only the
 * combos of `global` commands count (typing '/' or 'n' there is text). */
export function commandForKey(spec: string, platform: Platform, ctx: Ctx, inInput = false): CommandDef | undefined {
  if (!spec) return undefined
  for (const c of COMMANDS) {
    if (!keysFor(c, platform).includes(spec)) continue
    if (inInput && (!c.global || !isCombo(spec))) continue
    if (evalWhen(c.when, ctx)) return c
  }
  return undefined
}

// ---------------------------------------------------------------------- display / menu

const MAC_SYM: Record<string, string> = { ctrl: '⌃', alt: '⌥', shift: '⇧', cmd: '⌘' }
const OTHER_NAME: Record<string, string> = { ctrl: 'Strg', alt: 'Alt', shift: 'Umschalt', cmd: 'Super' }
const KEY_NAME: Record<string, [string, string]> = {
  esc: ['Esc', 'Esc'],
  enter: ['↩', 'Enter'],
  tab: ['⇥', 'Tab'],
  space: ['Leertaste', 'Leertaste'],
  up: ['↑', '↑'],
  down: ['↓', '↓'],
  left: ['←', '←'],
  right: ['→', '→'],
  pgup: ['Bild↑', 'Bild↑'],
  pgdown: ['Bild↓', 'Bild↓'],
  home: ['Pos1', 'Pos1'],
  end: ['Ende', 'Ende'],
  delete: ['⌦', 'Entf'],
  backspace: ['⌫', 'Rück']
}

export function splitSpec(spec: string): { mods: string[]; key: string } {
  if (spec === '+' || spec.endsWith('++')) {
    return { mods: spec.length > 1 ? spec.slice(0, -2).split('+') : [], key: '+' }
  }
  const parts = spec.split('+')
  return { mods: parts.slice(0, -1), key: parts[parts.length - 1] }
}

/** 'cmd+shift+p' → '⇧⌘P' (Mac) · 'ctrl+shift+p' → 'Strg+Umschalt+P'. */
export function formatKey(spec: string, platform: Platform): string {
  const { mods, key } = splitSpec(spec)
  const named = KEY_NAME[key]
  let k = named ? named[platform === 'mac' ? 0 : 1] : /^f\d+$/.test(key) ? key.toUpperCase() : key
  if (mods.length && k.length === 1) k = k.toUpperCase()
  if (platform === 'mac') {
    const order = ['ctrl', 'alt', 'shift', 'cmd']
    return order.filter((m) => mods.includes(m)).map((m) => MAC_SYM[m]).join('') + k
  }
  return [...mods.map((m) => OTHER_NAME[m] ?? m), k].join('+')
}

/** Shortcut hint for buttons / tooltips: the first key of the command. */
export function shortcutHint(id: string, platform: Platform): string {
  const c = COMMAND_BY_ID[id]
  if (!c) return ''
  const keys = keysFor(c, platform)
  // global commands show their combo (⌘K / Strg+K), the others the TUI key (r, f, n …)
  const combo = platform === 'mac' ? keys.find((k) => k.includes('cmd+')) : keys.find(isCombo)
  const pick = (c.global ? combo : undefined) ?? keys[0]
  return pick ? formatKey(pick, platform) : ''
}

const ACCEL_KEY: Record<string, string> = {
  esc: 'Escape',
  enter: 'Enter',
  tab: 'Tab',
  space: 'Space',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  pgup: 'PageUp',
  pgdown: 'PageDown',
  home: 'Home',
  end: 'End',
  delete: 'Delete',
  backspace: 'Backspace',
  '+': 'Plus',
  ',': ',',
  '[': '[',
  ']': ']',
  '/': '/'
}

/** Electron accelerator of a spec, or '' if it has none that is safe on every layout. */
export function toAccelerator(spec: string): string {
  const { mods, key } = splitSpec(spec)
  let k = ACCEL_KEY[key]
  if (!k) {
    if (/^[a-z0-9]$/.test(key)) k = key.toUpperCase()
    else if (/^[A-Z]$/.test(key)) {
      k = key
      if (!mods.includes('shift')) mods.push('shift')
    } else if (/^f\d+$/.test(key)) k = key.toUpperCase()
    else return ''
  }
  const name: Record<string, string> = { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', cmd: 'Command' }
  const order = ['cmd', 'ctrl', 'alt', 'shift']
  return [...order.filter((m) => mods.includes(m)).map((m) => name[m]), k].join('+')
}

/** Accelerator for the native menu: on the Mac only ⌘/⌃/function-key combos are registered
 * (a plain-letter key equivalent could fire while typing); elsewhere the first key is shown
 * (registered = false for plain keys, the renderer handles those). */
export function menuAccelerator(id: string, platform: Platform): { accelerator: string; register: boolean } | null {
  const c = COMMAND_BY_ID[id]
  if (!c) return null
  const keys = keysFor(c, platform)
  const strong = isCombo
  const pick = platform === 'mac' ? (keys.find((s) => s.includes('cmd+')) ?? keys.find(strong)) : (keys.find(strong) ?? keys[0])
  if (!pick) return null
  const accelerator = toAccelerator(pick)
  if (!accelerator) return null
  return { accelerator, register: strong(pick) }
}
