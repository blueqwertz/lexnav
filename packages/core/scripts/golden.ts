// Golden cases against the TypeScript core (launch plan K.1, docs/TS-CORE.md):
//
//   pnpm golden                       all cases; exit 1 if one is red
//   pnpm golden --allow-red           report only (CI until K.4: the ops are not ported yet)
//   pnpm golden law_session search    only these cases
//   pnpm golden --verbose             every red step with the first difference

import { OPS } from '../src/protocol/ops.ts'
import { createCore } from '../src/core.ts'
import { caseNames, loadCase } from '../test/golden/case.ts'
import { opStatus, runCase, type CaseResult } from '../test/golden/run.ts'

const args = process.argv.slice(2)
const allowRed = args.includes('--allow-red')
const verbose = args.includes('--verbose')
const wanted = args.filter((a) => !a.startsWith('--'))
const names = caseNames().filter((n) => !wanted.length || wanted.includes(n))
const missing = wanted.filter((n) => !names.includes(n))
if (missing.length) {
  console.error(`Unbekannte Fälle: ${missing.join(', ')}`)
  process.exit(2)
}

const short = (v: unknown) => {
  const s = JSON.stringify(v) ?? 'undefined'
  return s.length > 160 ? `${s.slice(0, 160)} …` : s
}

const results: CaseResult[] = []
for (const name of names) {
  const r = await runCase(loadCase(name), createCore)
  results.push(r)
  const green = r.steps.filter((s) => s.ok).length
  console.log(`${r.ok ? 'grün' : 'rot '}  ${name.padEnd(16)} ${green}/${r.steps.length} Schritte`)
  const red = r.steps.filter((s) => !s.ok)
  for (const s of verbose ? red : red.slice(0, 1)) {
    const why = s.timedOut ? 'Zeitüberschreitung' : s.difference ? `${s.difference.path}: erwartet ${short(s.difference.want)}, erhalten ${short(s.difference.got)}` : ''
    console.log(`        Schritt ${s.index} (${s.ops.join(', ') || 'Zeile'}): ${why}`)
  }
  if (r.unknown.length) console.log(`        ${r.unknown.length} Anfragen ohne Aufnahme, z. B. ${r.unknown[0]}`)
}

const ops = opStatus(results)
const greenOps = OPS.filter((op) => {
  const s = ops.get(op)
  return s && s.green === s.total
})
const uncovered = OPS.filter((op) => !ops.has(op))
const greenCases = results.filter((r) => r.ok).length
console.log(`\n${greenCases}/${results.length} Fälle grün · Ops vollständig grün: ${greenOps.length}/${OPS.length}`)
if (greenOps.length) console.log(`grün: ${greenOps.join(', ')}`)
if (uncovered.length && !wanted.length) console.log(`ohne goldenen Fall: ${uncovered.join(', ')}`)

if (uncovered.length && !wanted.length) process.exitCode = 1
if (greenCases < results.length) {
  if (allowRed) console.log('(--allow-red: rote Fälle sind bis K.4 erlaubt)')
  else process.exitCode = 1
}
