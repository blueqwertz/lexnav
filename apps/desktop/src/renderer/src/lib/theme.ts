// Colours shared with the TUI theme (apps/tui/internal/ui/theme.go): badges, markers, register.

export const BADGE_BG: Record<string, string> = {
  'badge-law': '#1864ab',
  'badge-dec': '#26773a',
  'badge-rs': '#4f7a0a',
  'badge-bgbl': '#b34700',
  'badge-rv': '#862e9c',
  'badge-findok': '#0b7285',
  'badge-bfg': '#086070',
  'badge-eu': '#364fc7',
  'badge-eucase': '#4c5fd5',
  'badge-ga': '#5c6bc0',
  'badge-com': '#5f3dc4',
  'badge-text': '#495057',
  'badge-project': '#c2410c',
  'badge-watch': '#a61e4d'
}

const BADGE_KEY: Record<string, string> = {
  Gesetz: 'badge-law',
  '§': 'badge-law',
  'Art.': 'badge-law',
  'Anl.': 'badge-law',
  'Entsch.': 'badge-dec',
  RS: 'badge-rs',
  BGBl: 'badge-bgbl',
  RV: 'badge-rv',
  Findok: 'badge-findok',
  BFG: 'badge-bfg',
  'Richtl.': 'badge-findok',
  EU: 'badge-eu',
  'EU-VO': 'badge-eu',
  'EU-RL': 'badge-eu',
  'Beschl.': 'badge-eu',
  'EU-Vtr': 'badge-eu',
  'EU-Empf': 'badge-eu',
  'EU-kons': 'badge-eu',
  EuGH: 'badge-eucase',
  EuG: 'badge-eucase',
  GA: 'badge-ga',
  COM: 'badge-com',
  Volltext: 'badge-text',
  Projekt: 'badge-project',
  Fassung: 'badge-text',
  Watch: 'badge-watch',
  Gliederung: 'badge-rv',
  'Überschrift': 'badge-rv',
  Rz: 'badge-findok',
  Rn: 'badge-eucase',
  Text: 'badge-text'
}

export function badgeColor(label: string): string {
  return BADGE_BG[BADGE_KEY[label] ?? 'badge-text']
}

export const HL_NAMES = ['', 'gelb', 'grün', 'blau', 'rosa']

export const TABS_DARK = ['#ff6b6b', '#4dabf7', '#51cf66', '#fcc419', '#cc5de8', '#22b8cf', '#ff922b', '#94d82d', '#f06595', '#748ffc']
export const TABS_LIGHT = ['#c92a2a', '#1864ab', '#2b8a3e', '#8f6300', '#862e9c', '#0b7285', '#c2410c', '#4f7a0a', '#a61e4d', '#364fc7']

export function tabColor(i: number, dark: boolean): string {
  const t = dark ? TABS_DARK : TABS_LIGHT
  return t[((i % 10) + 10) % 10]
}

/** WCAG contrast ratio of two hex colours (tests: marker/badge readability). */
export function contrast(a: string, b: string): number {
  const lum = (h: string) => {
    const v = parseInt(h.replace('#', ''), 16)
    const ch = (c: number) => {
      const x = c / 255
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)
    }
    return 0.2126 * ch((v >> 16) & 255) + 0.7152 * ch((v >> 8) & 255) + 0.0722 * ch(v & 255)
  }
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

/** Marker backgrounds (text on them is always #101010, like the TUI). */
export const HL_DARK = ['', '#ffd43b', '#69db7c', '#74c0fc', '#f783ac']
export const HL_LIGHT = ['', '#ffe066', '#b2f2bb', '#a5d8ff', '#fcc2d7']
