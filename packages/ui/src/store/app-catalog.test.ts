import { describe, expect, it } from 'vitest'
import type { ProjectMiniapp } from './appKeys.js'
import { UNTRUSTED_REASON, appStatus, buildCatalog, viewMustClose } from './app-catalog.js'

const info = (appId: string, over: Partial<ProjectMiniapp> = {}): ProjectMiniapp => ({
  appId, projectId: 'p1', dir: `/x/${appId}`, name: `App ${appId}`, version: '1', description: null, home: null,
  trusted: true, status: 'stopped', error: null, warnings: [], ...over,
})

describe('the registry', () => {
  it('external apps stand in one registry, alphabetical within each project', () => {
    const c = buildCatalog([
      info('zeta', { name: 'Zeta' }),
      info('alpha', { name: 'Alpha' }),
      info('notes', { projectId: 'p2', name: null, status: 'invalid', error: 'bad json' }),
    ])
    expect(c.byProject['p1']?.map((a) => a.title)).toEqual(['Alpha', 'Zeta'])
    expect(c.byProject['p2']?.map((a) => [a.title, a.key])).toEqual([['notes', 'p2/notes']])
    expect(new Set(c.external.map((a) => a.key)).size).toBe(3)
  })
})

describe('an app waiting on review (#1172)', () => {
  it('reads as never enabled only for an import not enabled yet; changed after enabling, or held with no import mark, it needs review', () => {
    const reason = 'This mini app changed what it runs or what it uses since you enabled it. Review it and enable it again'
    expect(appStatus(info('a', { status: 'unconfirmed', imported: { source: '/s', at: 1, confirmedAt: null } }))).toMatchObject({ label: 'Not enabled', runnable: false })
    expect(appStatus(info('a', { status: 'unconfirmed', imported: { source: '/s', at: 1, confirmedAt: 2 }, error: reason }))).toMatchObject({ label: 'Needs review', reason })
    expect(appStatus(info('a', { status: 'unconfirmed', error: reason }))).toMatchObject({ label: 'Needs review', reason, runnable: false })
  })
})

describe('apps of a linked machine (#82)', () => {
  it('open like this computer’s: their status is read the same way', () => {
    expect(appStatus(info('board', { projectId: 'm1.p1', machine: 'm1', status: 'running' }))).toMatchObject({ label: 'Running', runnable: true })
    expect(appStatus(info('board', { projectId: 'm1.p1', machine: 'm1', status: 'untrusted' }))).toMatchObject({ runnable: false, reason: UNTRUSTED_REASON })
  })
})

describe('a stopped app of a linked machine', () => {
  it('stands with its project and says nothing of a switch, unless that computer turned it off', () => {
    const over = { projectId: 'm1.p1', machine: 'm1', status: 'stopped' } as const
    const [idle, off] = buildCatalog([info('board', over), info('off', { ...over, name: 'Off', off: true })], { m1: { name: 'Studio' } }).byProject['m1.p1']!
    expect(idle).toMatchObject({ key: 'm1.p1/board', status: { label: 'Stopped', reason: null, runnable: true } })
    expect(off).toMatchObject({ status: { label: 'Off', runnable: false } })
  })
})

describe('the rule for reading status', () => {
  it('an app that is running, stopped, or starting, and one that had crashed, can all be opened — a crashed one carries a reason', () => {
    expect(appStatus(info('a', { status: 'running' }))).toMatchObject({ label: 'Running', runnable: true, reason: null })
    expect(appStatus(info('a', { status: 'stopped' }))).toMatchObject({ label: 'Stopped', runnable: true })
    expect(appStatus(info('a', { status: 'starting' }))).toMatchObject({ label: 'Starting', runnable: true, tone: 'busy' })
    expect(appStatus(info('a', { status: 'crashed', error: 'exited (code 7)' }))).toMatchObject({
      label: 'Crashed',
      runnable: true,
      reason: 'exited (code 7)',
      tone: 'alert',
    })
  })

  it('a failed app, an app in an untrusted project, and a broken app cannot be opened, and each carries a reason', () => {
    expect(appStatus(info('a', { status: 'failed', error: 'cannot open the thing' }))).toMatchObject({
      label: 'Failed',
      runnable: false,
      reason: 'cannot open the thing',
    })
    expect(appStatus(info('a', { status: 'untrusted', trusted: false }))).toMatchObject({
      label: 'Not trusted',
      runnable: false,
      reason: UNTRUSTED_REASON,
    })
    expect(appStatus(info('a', { status: 'invalid', error: 'server.command is missing' }))).toMatchObject({
      label: 'Invalid',
      runnable: false,
      reason: 'server.command is missing',
    })
  })

  it('an app turned off on its computer (#1938) reads Off when that is what stops it, and cannot be opened', () => {
    expect(appStatus(info('a', { status: 'stopped', off: true }))).toEqual({
      label: 'Off',
      reason: 'It is turned off on this computer, so it does not start here. Turn it on in Settings → Mini apps.',
      runnable: false,
      tone: 'quiet',
    })
    const remote = info('board', { projectId: 'm1.p1', machine: 'm1', status: 'stopped', off: true })
    expect(buildCatalog([remote], { m1: { name: 'Studio' } }).external[0]?.status).toMatchObject({
      label: 'Off',
      reason: 'It is turned off on Studio, so it does not start there. Turn it on in Settings → Mini apps.',
      runnable: false,
    })
    expect(appStatus(info('a', { status: 'stopped', off: false }))).toMatchObject({ label: 'Stopped', runnable: true })
    expect(appStatus(info('a', { status: 'untrusted', trusted: false, off: true }))).toMatchObject({ label: 'Not trusted', reason: UNTRUSTED_REASON })
    expect(appStatus(info('a', { status: 'invalid', error: 'server.command is missing', off: true }))).toMatchObject({ label: 'Invalid', reason: 'server.command is missing' })
  })
})

describe('an open view of an app that can no longer run comes down', () => {
  it('for an untrusted project, a broken manifest, an import waiting on review, and an app turned off (#1938); not for one that failed or crashed', () => {
    expect(viewMustClose(info('a', { status: 'stopped', off: true }))).toBe(true)
    expect(viewMustClose(info('a', { status: 'untrusted', trusted: false }))).toBe(true)
    expect(viewMustClose(info('a', { status: 'invalid' }))).toBe(true)
    expect(viewMustClose(info('a', { status: 'unconfirmed' }))).toBe(true)
    expect(viewMustClose(info('a', { status: 'failed' }))).toBe(false)
    expect(viewMustClose(info('a', { status: 'crashed' }))).toBe(false)
    expect(viewMustClose(info('a', { status: 'running' }))).toBe(false)
  })
})
