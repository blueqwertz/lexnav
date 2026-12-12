// Optional Claude routing used by RIS_NAVIGATOR_AI=claude.
import { Q, isKind, type Query } from './models.ts'
import type { FetchFn } from './net.ts'
import { requestSignal } from './pyre.ts'
import { USER_AGENT } from './useragent.ts'

const SYSTEM = `Du übersetzt Suchanfragen zum österreichischen Recht in präzise RIS-Suchparameter.
Antworte ausschließlich mit JSON nach Schema. Felder, die nicht passen, auf null setzen.

kind:
- "norm": konkrete Bestimmung (law = Abkürzung wie ABGB, StGB, B-VG, KSchG; section = Nummer
  wie "1295" oder "17a"; section_type "Paragraph" | "Artikel" | "Anlage").
- "law": ganzes Gesetz (nur law).
- "decision": Gerichtsentscheidung. court = "Justiz" (OGH/OLG/LG/BG), "Vfgh", "Vwgh", "Bvwg",
  "Lvwg", "Dsk". gz = Geschäftszahl, falls bekannt; sonst text = Suchworte oder Norm
  (z.B. "1295 ABGB").
- "bgbl": Bundesgesetzblatt (bgbl_teil I|II|III, bgbl_nr, bgbl_jahr).
- "regv": Regierungsvorlage (text = Titel/Stichwort des Gesetzes).
- "search": Volltextsuche im Bundesrecht (text = wenige, präzise Suchworte).

Nutze dein Wissen: "Gewährleistung Verbraucher" -> norm VGG; "Notwehr" -> norm StGB 3;
"Kündigungsschutz Mieter" -> norm MRG 30; "Gleichheitssatz" -> norm B-VG Art 7.
Erfinde keine Geschäftszahlen.`
const QUERY_KINDS = ['norm', 'law', 'decision', 'bgbl', 'regv', 'search']
const TEXT_FIELDS = ['law', 'section', 'court', 'gz', 'text', 'bgbl_teil', 'bgbl_nr', 'bgbl_jahr']
const SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: QUERY_KINDS },
    section_type: { type: ['string', 'null'], enum: ['Paragraph', 'Artikel', 'Anlage', null] },
    explanation: { type: 'string' },
    ...Object.fromEntries(TEXT_FIELDS.map((field) => [field, { type: ['string', 'null'] }]))
  },
  required: ['kind', 'section_type', 'explanation', ...TEXT_FIELDS],
  additionalProperties: false
}

export class ClaudeInterpreter {
  readonly name = 'Claude'
  error: string | null = null
  private readonly model: string
  private readonly headers: Record<string, string>
  private readonly fetch: FetchFn

  constructor(env: NodeJS.ProcessEnv, fetchImpl: FetchFn = fetch) {
    this.fetch = fetchImpl
    this.model = env.RIS_NAVIGATOR_MODEL || 'claude-opus-5-5'
    this.headers = {
      'anthropic-version': '2023-06-01', 'anthropic-beta': 'server-side-fallback-2026-07-01',
      'content-type': 'application/json', 'user-agent': USER_AGENT
    }
    const key = env.ANTHROPIC_API_KEY?.trim()
    const token = env.ANTHROPIC_AUTH_TOKEN?.trim()
    if (key) this.headers['x-api-key'] = key
    else if (token) this.headers.authorization = `Bearer ${token}`
    else this.error = 'Keine Anthropic-Zugangsdaten (ANTHROPIC_API_KEY oder ANTHROPIC_AUTH_TOKEN)'
  }

  get available(): boolean {
    return this.error === null
  }

  async interpret(text: string): Promise<Query | null> {
    if (!this.available) return null
    const request = requestSignal()
    const timeout = AbortSignal.timeout(30_000)
    try {
      const response = await this.fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: this.headers,
        signal: request ? AbortSignal.any([request, timeout]) : timeout,
        body: JSON.stringify({
          model: this.model, system: SYSTEM, messages: [{ role: 'user', content: text }], max_tokens: 1024,
          output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
          fallbacks: 'default'
        })
      })
      if (!response.ok) {
        this.error = response.status === 401 || response.status === 403
          ? 'Anthropic-Zugangsdaten ungültig'
          : `KI-Fehler ${response.status}`
        await response.body?.cancel()
        return null
      }
      const result = await response.json() as { stop_reason: string; content: { type: string; text?: string }[] }
      if (result.stop_reason === 'refusal') return null
      const json = result.content.find((block) => block.type === 'text')?.text
      if (!json) return null
      const { kind, explanation, section_type, ...fields } = JSON.parse(json) as Partial<Query> & { explanation?: string }
      if (!isKind(kind)) return null
      return Q(kind, { ...fields, section_type: section_type || 'Paragraph', note: `KI: ${explanation || ''}` })
    } catch {
      request?.throwIfAborted()
      this.error = 'KI nicht erreichbar'
      return null
    }
  }
}
