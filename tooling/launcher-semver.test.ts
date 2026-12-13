import { describe, expect, it } from 'vitest'
import { copyDiffers, isNewer, keepsInstalledCopy as launcherKeepsInstalledCopy } from '../packaging/npm/centralu/bin/semver.mjs'
import { isNewerVersion, keepsInstalledCopy } from '../packages/protocol/src/semver.js'

describe('launcher version compare', () => {
  it('sees the next prerelease (the exact failure that shipped)', () => {
    expect(isNewer('0.1.0-beta.2', '0.1.0-beta.1')).toBe(true)
    expect(isNewer('0.1.0-beta.1', '0.1.0-beta.2')).toBe(false)
  })
  it('release outranks its own prereleases', () => {
    expect(isNewer('0.1.0', '0.1.0-beta.9')).toBe(true)
    expect(isNewer('0.1.0-beta.9', '0.1.0')).toBe(false)
  })
  it('numeric compare, not string compare (the case the old comment guarded)', () => {
    expect(isNewer('1.2.10', '1.2.9')).toBe(true)
    expect(isNewer('0.1.0-beta.10', '0.1.0-beta.9')).toBe(true)
  })
  it('equal is not newer', () => {
    expect(isNewer('0.1.0', '0.1.0')).toBe(false)
    expect(isNewer('0.1.0-beta.2', '0.1.0-beta.2')).toBe(false)
  })
})

describe('the app-side mirror and the launcher agree', () => {
  const VERSIONS = [
    '0.1.0-beta.1',
    '0.1.0-beta.2',
    '0.1.0-beta.10',
    '0.1.0-beta',
    '0.1.0-rc.1',
    '0.1.0',
    '0.1.1',
    '0.2.0',
    '1.0.0-alpha.1',
    '1.0.0-alpha.beta',
    '1.0.0',
    '1.2.9',
    '1.2.10',
    '10.0.0',
    '1.2.3+build5',
    '1.2.3+build-5',
    '1.2.4+sha.abc',
    '0.1.0-beta.2+exp.sha.5114f85',
    'v1.2.3',
    'v1.2.4',
  ]

  it('answers identically for every ordered pair', () => {
    const disagreements: string[] = []
    for (const a of VERSIONS) {
      for (const b of VERSIONS) {
        if (isNewerVersion(a, b) !== isNewer(a, b)) disagreements.push(`${a} vs ${b}`)
      }
    }
    expect(disagreements).toEqual([])
  })

  it('both copies ignore build metadata and a leading v', () => {
    for (const compare of [isNewerVersion, isNewer] as ((a: string, b: string) => boolean)[]) {
      expect(compare('1.2.4', '1.2.3+build5')).toBe(true)
      expect(compare('1.2.4+sha.abc', '1.2.3')).toBe(true)
      expect(compare('1.2.3', '1.2.3+build5')).toBe(false)
      expect(compare('1.2.3+build5', '1.2.3')).toBe(false)
      expect(compare('1.2.3+build-5', '1.2.3-beta.1')).toBe(true)
      expect(compare('0.1.0-beta.3', '0.1.0-beta.2+exp.sha.5114f85')).toBe(true)
      expect(compare('v1.2.4', '1.2.3')).toBe(true)
      expect(compare('1.2.4', 'v1.2.3')).toBe(true)
      expect(compare('v1.2.3', '1.2.3')).toBe(false)
    }
  })

  it('the app-side copy sees the next prerelease', () => {
    expect(isNewerVersion('0.1.0-beta.2', '0.1.0-beta.1')).toBe(true)
    expect(isNewerVersion('0.1.0-beta.1', '0.1.0-beta.2')).toBe(false)
  })
})

describe('launcher /Applications copy check', () => {
  it('says nothing when there is no copy to compare', () => {
    expect(copyDiffers('0.1.0-beta.3', null)).toBe(false)
    expect(copyDiffers('0.1.0-beta.3', undefined)).toBe(false)
    expect(copyDiffers('0.1.0-beta.3', '')).toBe(false)
  })

  it('says nothing when they match', () => {
    expect(copyDiffers('0.1.0-beta.3', '0.1.0-beta.3')).toBe(false)
  })

  it('speaks up on the drift that actually happened', () => {
    expect(copyDiffers('0.1.0-beta.3', '0.1.0-beta.1')).toBe(true)
  })

  it('speaks up when the copy is ahead too', () => {
    expect(copyDiffers('0.1.0-beta.1', '0.1.0-beta.3')).toBe(true)
  })
})

describe('keeping an installed copy only for a newer local build (#645)', () => {
  const CASES: [string, string | null | undefined, boolean][] = [
    ['0.2.0-beta.21', '0.2.0-beta.21.local.1', true],
    ['0.2.0-beta.21', '0.2.0-beta.21.local.128', true],
    ['0.2.0-beta.21', '0.2.0-rc.1.local.1', true],
    ['0.2.0-beta.21', '0.2.0-beta.20.local.9', false],
    ['0.2.0', '0.2.0-beta.21.local.1', false],
    ['0.2.0-beta.21', '0.2.0-beta.21', false],
    ['0.2.0-beta.21', '0.2.0-beta.22', false],
    ['0.2.0-beta.21', '0.3.0', false],
    ['0.2.0-beta.22', 'garbage', false],
    ['0.2.0-beta.22', '$(VERSION)', false],
    ['0.2.0-beta.21', '0.2.0-beta.21.local.0', false],
    ['0.2.0-beta.21', '0.2.0-beta.21.local.01', false],
    ['0.2.0-beta.21', '0.2.0-beta.21-local.1', false],
    ['0.2.0-beta.21', '0.2.0.local.1', false],
    ['0.2.0-beta.21', '02.0.0-beta.21.local.1', false],
    ['0.2.0-beta.21', '0.2.0-beta.21.local.1+build', false],
    ['0.2.0-beta.21', ' 0.2.0-beta.21.local.1', false],
    ['0.2.0-beta.21', null, false],
    ['0.2.0-beta.21', undefined, false],
    ['0.2.0-beta.21', '', false],
  ]
  it.each(CASES)('target %s over a copy at %s: kept=%s', (target, copy, kept) => {
    expect(launcherKeepsInstalledCopy(target, copy)).toBe(kept)
    expect(keepsInstalledCopy(target, copy)).toBe(kept)
  })
})
