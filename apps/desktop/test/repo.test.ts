import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { argValue, findRepo, resolveRepo } from '../src/main/repo'

describe('repo resolution (same order as the TUI)', () => {
  const root = mkdtempSync(join(tmpdir(), 'risrepo-'))
  mkdirSync(join(root, 'packages', 'ris_core'), { recursive: true })
  const deep = join(root, 'apps', 'desktop', 'out', 'main')
  mkdirSync(deep, { recursive: true })

  it('finds packages/ris_core upwards', () => {
    expect(findRepo(deep)).toBe(root)
    expect(findRepo(tmpdir(), 1)).toBe('')
  })
  it('--repo > RIS_NAVIGATOR_REPO > app path > remembered', () => {
    expect(resolveRepo({ argv: ['x', '--repo', '/a'], env: { RIS_NAVIGATOR_REPO: '/b' }, starts: [deep] }).repo).toBe(resolve('/a'))
    expect(resolveRepo({ argv: ['x', '--repo=/a'], env: {}, starts: [] }).repo).toBe(resolve('/a'))
    expect(resolveRepo({ argv: [], env: { RIS_NAVIGATOR_REPO: '/b' }, starts: [deep] }).from).toBe('RIS_NAVIGATOR_REPO')
    expect(resolveRepo({ argv: [], env: {}, starts: ['/nope', deep] }).repo).toBe(root)
    expect(resolveRepo({ argv: [], env: {}, starts: [], remembered: root })).toEqual({ repo: root, from: 'gemerkt' })
    expect(resolveRepo({ argv: [], env: {}, starts: [] }).repo).toBe('')
  })
  it('argValue', () => {
    expect(argValue(['--bridge', 'py -m x'], 'bridge')).toBe('py -m x')
    expect(argValue(['--bridge=py'], 'bridge')).toBe('py')
    expect(argValue([], 'bridge')).toBe('')
  })
})
