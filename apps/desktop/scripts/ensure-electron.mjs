#!/usr/bin/env node
// postinstall: make sure the Electron binary is really there.
//
// electron's own install.js extracts its zip with `extract-zip`, which on newer Node versions
// (seen with Node 26) exits 0 without extracting anything. electron-vite then fails with
// "Error: Electron uninstall". This script checks the result and, if the binary is missing,
// fetches the same zip via @electron/get (cache + checksums, like install.js) and extracts it
// with the platform's own tool.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)

if (process.env.ELECTRON_SKIP_BINARY_DOWNLOAD) process.exit(0)

let electronDir
try {
  electronDir = path.dirname(require.resolve('electron/package.json'))
} catch {
  process.exit(0) // electron not installed (e.g. production install) – nothing to do
}

const { version } = JSON.parse(fs.readFileSync(path.join(electronDir, 'package.json'), 'utf8'))
const platform = process.env.npm_config_platform || process.platform
const arch = process.env.npm_config_arch || process.arch
const exe = { darwin: 'Electron.app/Contents/MacOS/Electron', win32: 'electron.exe' }[platform] ?? 'electron'
const dist = path.join(electronDir, 'dist')

function installed() {
  try {
    const v = fs.readFileSync(path.join(dist, 'version'), 'utf8').trim().replace(/^v/, '')
    return v === version && fs.existsSync(path.join(dist, exe)) && fs.existsSync(path.join(electronDir, 'path.txt'))
  } catch {
    return false
  }
}

if (installed()) process.exit(0)

console.log(`ensure-electron: Electron ${version} binary missing – extracting it`)
const electronRequire = createRequire(path.join(electronDir, 'package.json'))
const { downloadArtifact } = electronRequire('@electron/get')
const zip = await downloadArtifact({
  version,
  artifactName: 'electron',
  platform,
  arch,
  cacheRoot: process.env.electron_config_cache,
  checksums: electronRequire('./checksums.json')
})

fs.rmSync(dist, { recursive: true, force: true })
fs.mkdirSync(dist, { recursive: true })
if (process.platform === 'darwin') {
  execFileSync('ditto', ['-x', '-k', zip, dist], { stdio: 'inherit' }) // keeps symlinks/xattrs of the .app
} else if (process.platform === 'win32') {
  execFileSync('tar', ['-xf', zip, '-C', dist], { stdio: 'inherit' })
} else {
  execFileSync('unzip', ['-q', '-o', zip, '-d', dist], { stdio: 'inherit' })
}
fs.writeFileSync(path.join(electronDir, 'path.txt'), exe)

if (!installed()) {
  console.error('ensure-electron: extraction finished but the binary is still missing')
  process.exit(1)
}
console.log('ensure-electron: ok')
