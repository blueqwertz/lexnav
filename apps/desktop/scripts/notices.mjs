// Collect licenses for the desktop bundle from Rollup's manifest and packaged npm dependencies.
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = fileURLToPath(new URL('../', import.meta.url))
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
const allowed = new Set([
  'MIT', 'MIT-0', 'ISC', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0',
  'BlueOak-1.0.0', 'MPL-2.0', 'CC0-1.0', 'CC-BY-4.0', 'WTFPL', 'Unlicense'
])
const licenseFile = /^(licen[cs]e|copying|notice)(\.(md|txt|markdown|rst))?$|^licen[cs]e[-_.]/i
const separator = '='.repeat(78)
const rule = '-'.repeat(78)

function licenseText(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && licenseFile.test(entry.name))
    .map((entry) => entry.name).sort()
    .map((name) => readFileSync(join(directory, name), 'utf8').trim()).join('\n\n')
}

function isAllowed(expression) {
  return expression.replace(/[()]/g, '').split(' OR ').some((alternative) =>
    alternative.split(' AND ').every((identifier) => allowed.has(identifier.trim())))
}

function npmNotice(directory) {
  const pkg = readJson(join(directory, 'package.json'))
  const license = pkg.license?.type ?? pkg.license ?? pkg.licenses?.map((row) => row.type).join(' OR ') ?? ''
  if (!isAllowed(license)) throw new Error(`Lizenz nicht erlaubt/unbekannt: ${pkg.name} ${pkg.version}: ${license}`)
  let text = licenseText(directory)
  if (!text && license === 'MIT') {
    // Some packages in MIT monorepos only publish the SPDX identifier.
    const author = pkg.author?.name ?? pkg.author ?? `the ${pkg.name} authors`
    const mit = readFileSync(join(desktop, '../../LICENSE'), 'utf8')
    text = mit.replace(/^Copyright.*$/m, `Copyright (c) ${author}`).trim()
  }
  return { name: pkg.name, version: pkg.version, license, text }
}

function section(title, rows) {
  return ['', separator, title, separator, ...rows.flatMap(({ name, version, license, text }) =>
    ['', rule, `${name} ${version} – ${license}`, rule, text || `(kein Lizenztext im Paket; Lizenz: ${license})`])]
}

const manifest = readJson(join(desktop, 'out/bundled-packages.json'))
const dependencies = Object.keys(readJson(join(desktop, 'package.json')).dependencies ?? {})
const roots = new Set([
  ...Object.values(manifest).flat(),
  ...dependencies.map((name) => join(desktop, 'node_modules', name))
].map((directory) => realpathSync(directory)))
const npm = new Map()
for (const root of roots) {
  const notice = npmNotice(root)
  npm.set(`${notice.name}@${notice.version}`, notice)
}

const electron = join(desktop, 'node_modules/electron')
const dist = join(electron, 'dist')
const electronText = (existsSync(dist) && licenseText(dist)) || licenseText(electron)
const electronNotice = { name: 'electron', version: readJson(join(electron, 'package.json')).version, license: 'MIT', text: electronText }
const lines = [
  'LexNav – Lizenzen von Drittkomponenten',
  '',
  'LexNav enthält die folgenden Komponenten Dritter. Sie stehen unter ihren eigenen Lizenzen.',
  'Die Lizenzen von Chromium (Teil von Electron) stehen in der beiliegenden LICENSES.chromium.html.',
  ...section('Electron', [electronNotice]),
  ...section('npm-Pakete (Desktop-App)', [...npm.keys()].sort().map((key) => npm.get(key)))
]
const build = join(desktop, 'build')
mkdirSync(build, { recursive: true })
writeFileSync(join(build, 'THIRD_PARTY_NOTICES.txt'), lines.join('\n') + '\n')
console.log(`THIRD_PARTY_NOTICES.txt – ${npm.size} npm-Pakete und Electron geprüft`)
