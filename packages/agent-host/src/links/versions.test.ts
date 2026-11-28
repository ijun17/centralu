import { describe, expect, it } from 'vitest'
import { MIN_SUPPORTED_VERSION } from '@cc/protocol'
import { acceptanceKey, compareVersions, heldOnMinimum, mayConnect } from './versions.js'

const side = (version: string, protocolVersion = 1, dev = false) => ({ version, protocolVersion, dev })

describe('the version check before a link connects (docs/plans/remote-hub.md §4)', () => {
  it('connects when both sides run the same version', () => {
    const v = compareVersions(side('0.1.0-beta.71'), side('0.1.0-beta.71'), false)
    expect(v).toMatchObject({ older: null, compatible: true })
    expect(mayConnect(v)).toBe(true)
  })

  it('connects on one protocol whatever the app versions, and names the older side so an update is offered (#689)', () => {
    const remoteOlder = compareVersions(side('0.1.0-beta.71'), side('0.1.0-beta.70'), false)
    expect(remoteOlder.older).toBe('remote')
    expect(mayConnect(remoteOlder)).toBe(true)
    const hubOlder = compareVersions(side('0.1.0-beta.70'), side('0.1.0-beta.71'), false)
    expect(hubOlder.older).toBe('hub')
    expect(mayConnect(hubOlder)).toBe(true)
  })

  it('compares a local build as the release it was cut from, so the base release is not "older"', () => {
    expect(compareVersions(side('0.3.0-beta.7.local.2'), side('0.3.0-beta.7'), false).older).toBeNull()
    expect(compareVersions(side('0.3.0-beta.7.local.2'), side('0.3.0-beta.6'), false).older).toBe('remote')
    expect(mayConnect(compareVersions(side('0.3.0-beta.7.local.2'), side('0.3.0-beta.7'), false))).toBe(true)
  })

  it('compares a remote running a dev build (`pnpm remote-dev`, #1036) as its release too: the hub on that release is not "older"', () => {
    expect(compareVersions(side('0.3.0-beta.7'), side('0.3.0-beta.7.local.3'), false).older).toBeNull()
    expect(compareVersions(side('0.3.0-beta.8'), side('0.3.0-beta.7.local.3'), false).older).toBe('remote')
    expect(compareVersions(side('0.3.0-beta.6'), side('0.3.0-beta.7.local.3'), false).older).toBe('hub')
  })

  it('never connects across protocols, accepted or not', () => {
    const v = compareVersions(side('0.2.0', 2), side('0.1.0', 1), true)
    expect(v).toMatchObject({ compatible: false, accepted: false, older: 'remote' })
    expect(mayConnect(v)).toBe(false)
  })

  it('a dev build has no newer; it connects on one protocol', () => {
    const v = compareVersions(side('0.1.0-beta.70', 1, true), side('0.1.0-beta.71'), false)
    expect(v.older).toBeNull()
    expect(mayConnect(v)).toBe(true)
    expect(mayConnect(compareVersions(side('0.1.0', 1, true), side('0.1.0', 2), false))).toBe(false)
  })

  it('does not rank a beta against a stable release', () => {
    const v = compareVersions(side('0.1.0'), side('0.2.0-beta.1'), false)
    expect(v).toMatchObject({ sameChannel: false, older: null })
    expect(mayConnect(v)).toBe(true)
  })

  it('does not connect a remote older than the minimum supported version, and names it as the side to update (#1143)', () => {
    const old = compareVersions(side('0.1.0-beta.70'), side('0.1.0-beta.44'), true)
    expect(old).toMatchObject({ compatible: false, accepted: false, older: 'remote' })
    expect(mayConnect(old)).toBe(false)
    expect(mayConnect(compareVersions(side('0.1.0-beta.70'), side(MIN_SUPPORTED_VERSION), false))).toBe(true)
    // The cut-off itself (#2532): beta.57 is the first build that reads the Assistant's new names; beta.56 does not
    expect(MIN_SUPPORTED_VERSION).toBe('0.1.0-beta.57')
    expect(mayConnect(compareVersions(side('0.1.0-beta.85'), side('0.1.0-beta.56'), true))).toBe(false)
    expect(mayConnect(compareVersions(side('0.1.0-beta.85'), side('0.1.0-beta.57'), false))).toBe(true)
    // A local build of the minimum is the minimum; a remote run from source has no release to check
    expect(mayConnect(compareVersions(side('0.1.0-beta.70'), side(`${MIN_SUPPORTED_VERSION}.local.1`), false))).toBe(true)
    expect(mayConnect(compareVersions(side('0.1.0-beta.70'), side('0.1.0-beta.44', 1, true), false))).toBe(true)
    // A remote host from source says `0.0.0-dev` on its connection line, before its hello can say it is a dev build
    expect(mayConnect(compareVersions(side('0.1.0-beta.70'), side('0.0.0-dev'), false))).toBe(true)
    expect(heldOnMinimum(old)).toBe(true)
    expect(heldOnMinimum(compareVersions(side('0.2.0', 2), side('0.1.0', 1), false))).toBe(false)
  })

  it('connects a remote below the minimum as before where this hub names no update to lift it: a dev hub, a stable hub (#1143)', () => {
    const fromDev = compareVersions(side('0.0.0-dev', 1, true), side('0.1.0-beta.44'), false)
    expect(fromDev).toMatchObject({ older: null, compatible: true })
    const fromStable = compareVersions(side('0.1.0'), side('0.1.0-beta.44'), false)
    expect(fromStable).toMatchObject({ older: null, compatible: true })
    expect(mayConnect(fromDev) && mayConnect(fromStable)).toBe(true)
  })

  it('keeps what the person accepted per pair: either side moving asks again', () => {
    expect(acceptanceKey(side('0.1.0-beta.70'), side('0.1.0-beta.71'))).not.toBe(acceptanceKey(side('0.1.0-beta.70'), side('0.1.0-beta.72')))
  })
})
