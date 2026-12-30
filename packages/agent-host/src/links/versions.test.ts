import { describe, expect, it } from 'vitest'
import { MIN_SUPPORTED_VERSION } from '@cc/protocol'
import { acceptanceKey, compareVersions } from './versions.js'

const side = (version: string, protocolVersion = 1, dev = false) => ({ version, protocolVersion, dev })

describe('the version check before a link connects', () => {
  it('connects when both sides run the same version', () => {
    const v = compareVersions(side('0.1.0-beta.171'), side('0.1.0-beta.171'), false)
    expect(v).toMatchObject({ older: null, compatible: true })
    expect(v.compatible).toBe(true)
  })

  it('connects on one protocol whatever the app versions, and names the older side so an update is offered (#689)', () => {
    const remoteOlder = compareVersions(side('0.1.0-beta.201'), side('0.1.0-beta.200'), false)
    expect(remoteOlder.older).toBe('remote')
    expect(remoteOlder.compatible).toBe(true)
    const hubOlder = compareVersions(side('0.1.0-beta.200'), side('0.1.0-beta.201'), false)
    expect(hubOlder.older).toBe('hub')
    expect(hubOlder.compatible).toBe(true)
  })

  it('compares a local build as the release it was cut from, so the base release is not "older"', () => {
    expect(compareVersions(side('0.3.0-beta.7.local.2'), side('0.3.0-beta.7'), false).older).toBeNull()
    expect(compareVersions(side('0.3.0-beta.7.local.2'), side('0.3.0-beta.6'), false).older).toBe('remote')
    expect(compareVersions(side('0.3.0-beta.7.local.2'), side('0.3.0-beta.7'), false).compatible).toBe(true)
  })

  it('compares a remote running a dev build (`pnpm remote-dev`, #1036) as its release too: the hub on that release is not "older"', () => {
    expect(compareVersions(side('0.3.0-beta.7'), side('0.3.0-beta.7.local.3'), false).older).toBeNull()
    expect(compareVersions(side('0.3.0-beta.8'), side('0.3.0-beta.7.local.3'), false).older).toBe('remote')
    expect(compareVersions(side('0.3.0-beta.6'), side('0.3.0-beta.7.local.3'), false).older).toBe('hub')
  })

  it('never connects across protocols, accepted or not', () => {
    const v = compareVersions(side('0.2.0', 2), side('0.1.0', 1), true)
    expect(v).toMatchObject({ compatible: false, accepted: false, older: 'remote' })
    expect(v.compatible).toBe(false)
  })

  it('a dev build has no newer; it connects on one protocol', () => {
    const v = compareVersions(side('0.1.0-beta.170', 1, true), side('0.1.0-beta.171'), false)
    expect(v.older).toBeNull()
    expect(v.compatible).toBe(true)
    expect(compareVersions(side('0.1.0', 1, true), side('0.1.0', 2), false).compatible).toBe(false)
  })

  const upOnly = { compatible: true, older: null }
  const updateThere = { compatible: true, older: 'remote' }
  const updateHere = { compatible: true, older: 'hub' }
  const heldFor = (older: 'remote' | null) => ({ compatible: false, older })
  it('one minimum and plain version order for a hub and a computer, whatever the channel (#3337)', () => {
    const pairs = [
      ['0.1.0-beta.117', '0.1.0-beta.114', heldFor('remote')],
      ['0.1.0-beta.117', '0.1.0-beta.115', updateThere],
      ['0.1.0-beta.117', '0.1.0-beta.200', updateHere],
      ['0.1.0-beta.117', '1.0.0', updateHere],
      ['0.1.0-beta.117', '0.0.0-dev', upOnly],
      ['1.0.0', '0.1.0-beta.114', heldFor('remote')],
      ['1.0.0', '0.1.0-beta.114.local.2', heldFor('remote')],
      ['1.0.0', '0.1.0-beta.115', updateThere],
      ['1.0.0', '1.1.0-beta.1', updateHere],
      ['1.0.0', '0.0.0-dev', upOnly],
      ['1.0.0', 'unknown', upOnly],
      ['1.1.0-beta.1', '1.0.0', updateThere],
      ['0.0.0-dev', '0.1.0-beta.114', heldFor(null)],
      ['0.0.0-dev', '0.1.0-beta.114.local.2', heldFor(null)],
      ['0.0.0-dev', '0.1.0-beta.115', upOnly],
      ['0.0.0-dev', '1.0.0', upOnly],
    ] as const
    const said = (dev: boolean) => pairs.map(([hub, remote]) => {
      const { compatible, older } = compareVersions(side(hub, 1, dev && hub === '0.0.0-dev'), side(remote), false)
      return [hub, remote, { compatible, older }]
    })
    expect(said(true)).toEqual(pairs)
    expect(said(false)).toEqual(pairs)
  })

  it('does not connect a remote older than the minimum supported version, and names it as the side to update (#1143)', () => {
    const old = compareVersions(side('0.1.0-beta.70'), side('0.1.0-beta.44'), true)
    expect(old).toMatchObject({ compatible: false, accepted: false, older: 'remote' })
    expect(old.compatible).toBe(false)
    expect(compareVersions(side('0.1.0-beta.116'), side(MIN_SUPPORTED_VERSION), false).compatible).toBe(true)
    expect(MIN_SUPPORTED_VERSION).toBe('0.1.0-beta.115')
    expect(compareVersions(side('0.1.0-beta.116'), side('0.1.0-beta.114'), true).compatible).toBe(false)
    expect(compareVersions(side('0.1.0-beta.116'), side('0.1.0-beta.115'), false).compatible).toBe(true)
    expect(compareVersions(side('0.1.0-beta.116'), side(`${MIN_SUPPORTED_VERSION}.local.1`), false).compatible).toBe(true)
    expect(compareVersions(side('0.1.0-beta.116'), side('0.1.0-beta.44', 1, true), false).compatible).toBe(false)
    expect(compareVersions(side('0.1.0-beta.70'), side('0.0.0-dev'), false).compatible).toBe(true)
  })

  it('holds this hub at the oldest version the computer names, by the same rule; a computer that names none is as before (#3355)', () => {
    const at = (hub: string, oldest?: string) => compareVersions(side(hub), { ...side('0.1.0-beta.300'), oldest }, false)
    expect(at('0.1.0-beta.200', '0.1.0-beta.201')).toMatchObject({ compatible: false, older: 'hub' })
    expect(at('0.1.0-beta.200.local.3', '0.1.0-beta.201').compatible).toBe(false)
    expect(at('0.1.0-beta.201', '0.1.0-beta.201')).toMatchObject({ compatible: true, older: 'hub' })
    expect(at('1.0.0', '0.1.0-beta.201')).toMatchObject({ compatible: true, older: 'remote' })
    expect(at('0.0.0-dev', '0.1.0-beta.201').compatible).toBe(true)
    expect(at('0.1.0-beta.200', 'not a version').compatible).toBe(true)
    expect(at('0.1.0-beta.200').compatible).toBe(true)
  })

  it('keeps what the person accepted per pair: either side moving asks again', () => {
    expect(acceptanceKey(side('0.1.0-beta.70'), side('0.1.0-beta.71'))).not.toBe(acceptanceKey(side('0.1.0-beta.70'), side('0.1.0-beta.72')))
  })
})
