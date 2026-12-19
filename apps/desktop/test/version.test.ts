import { describe, expect, it } from 'vitest'
import { isNewerVersion } from '@shared/version'

describe('isNewerVersion', () => {
  it('compares major, minor and patch numerically', () => {
    expect(isNewerVersion('0.4.1', '0.4.0')).toBe(true)
    expect(isNewerVersion('v0.10.0', '0.9.9')).toBe(true)
    expect(isNewerVersion('1.0.0', '0.99.99')).toBe(true)
    expect(isNewerVersion('0.4.0', '0.4.0')).toBe(false)
    expect(isNewerVersion('0.3.9', '0.4.0')).toBe(false)
  })

  it('never offers a pre-release, but offers the release over its pre-release', () => {
    expect(isNewerVersion('0.5.0-beta.1', '0.4.0')).toBe(false)
    expect(isNewerVersion('0.5.0', '0.5.0-beta.1')).toBe(true)
  })

  it('ignores tags that are not versions', () => {
    expect(isNewerVersion('nightly', '0.4.0')).toBe(false)
    expect(isNewerVersion('', '0.4.0')).toBe(false)
    expect(isNewerVersion('0.5.0', 'dev')).toBe(false)
  })
})
