// Free/Pro cut (docs/PRICING.md, launch plan 3.2) – the one place that declares it.
// Used by the renderer (desktop and web) for the friendly hint; the web server enforces the same
// cut (ris_core/licensing.py: PRO_OPS, PRO_KINDS – tests/test_licensing.py compares both lists).

export type Tier = 'free' | 'pro'

export interface Plan {
  tier: Tier
  /** true while the cut is switched off (beta): everybody has Pro */
  beta: boolean
  pro_until: number | null
  canceled: boolean
  /** Pro by a 14-day trial (ends without grace period) */
  trial: boolean
}

export const PRO_ID = [
  'judikatur',
  'versions',
  'law_at',
  'watch',
  'marks',
  'griff',
  'findok',
  'eu',
] as const
export type FeatureId = (typeof PRO_ID)[number]

interface Feature {
  /** shown in the hint: "<label> ist eine Pro-Funktion." */
  label: string
  /** 'write': existing data stays readable and exportable in Free, only adding/editing is Pro */
  mode: 'use' | 'write'
}

export const FEATURES: Record<FeatureId, Feature> = {
  judikatur: { label: 'Judikatur zu einer Norm', mode: 'use' },
  versions: { label: 'Fassungen und Fassungsvergleich', mode: 'use' },
  law_at: { label: 'Gesetz zum Stichtag', mode: 'use' },
  watch: { label: 'Die Watchlist', mode: 'write' },
  marks: { label: 'Markieren', mode: 'write' },
  griff: { label: 'Projekte und Griffband', mode: 'write' },
  findok: { label: 'Findok', mode: 'use' },
  eu: { label: 'EU-Recht', mode: 'use' },
}

// What the server refuses to a Free account (mirrored in licensing.py).
export const SERVER_OPS = [
  'norm_version',
  'norm_diff',
  'law_at',
  'judikatur',
  'watch_add',
  'watch_toggle',
  'watch_check',
  'watch_seen',
  'marks_add',
  'project_add_current',
  'item_copy',
  'item_move',
  'projects:new',
]
export const SERVER_KINDS = ['findok', 'eu']

export const BETA_PLAN: Plan = { tier: 'pro', beta: true, pro_until: null, canceled: false, trial: false }

export function allowed(plan: Plan | null | undefined, _feature: FeatureId): boolean {
  return (plan ?? BETA_PLAN).tier === 'pro'
}

export function proHint(feature: FeatureId): string {
  const f = FEATURES[feature]
  return f.mode === 'write'
    ? `${f.label} ist eine Pro-Funktion. Deine vorhandenen Einträge bleiben sichtbar und exportierbar.`
    : `${f.label} ist eine Pro-Funktion. Suchen und Lesen bleiben frei.`
}
