import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_UI_PREFERENCES } from '@cc/protocol'
import type { LinkedSessions } from '../../kernel/linked-sessions.js'
import { START_TEXTS } from '../../tools/start-texts.js'
import { PROJECT_LOOKUP_TEXTS } from '../../tools/project-texts.js'
import type { LocalPortsHost } from '../local-ports.js'
import { sessionsAcross, type AcrossHost } from './sessions-across.js'
import { PROJECT_HELPERS } from '../../projects/projects.test-helpers.js'
import { modulesOver } from '../other-modules.test-helpers.js'

/**
 * The one start every start goes through (design §10): the caller's level is checked there once, whichever implementation the start then
 * goes to. A session at the deepest level starts none anywhere (design §6 [12-05], owner 12-05 Q1): not in its own project, not in a
 * linked machine's project, not on a machine with its own project's checkout
 */
describe('a start through the sessions port', () => {
  const world = (level: number, o: { there?: string; own?: string | null } = {}) => {
    const startAgent = vi.fn(async () => ({ ok: true as const, state: 'working' as const, sessionId: 'c', sessionName: 'c', tool: 'claude', taskMail: 'mail-1' }))
    const remoteStart = vi.fn(async () => ({ ok: true as const, state: 'working' as const, sessionId: 'm1.c', sessionName: 'c', tool: 'claude', taskMail: 'mail-1' }))
    // Typed by the members it fakes, so a change to one of them breaks the build here
    const reader: Pick<LinkedSessions, 'projects' | 'machineOf'> = {
      projects: async () => ({ projects: [{ id: 'm1.p', machineId: 'm1', machine: 'Box', name: o.there ?? 'app', path: '/app', defaultTool: null }], away: [], machines: [{ machine: 'Box', machineId: 'm1' }] }),
      machineOf: () => null,
    }
    const host = {
      meta: new Map([['s', { projectId: o.own === undefined ? 'p1' : o.own, level }]]),
      store: { projects: { listProjects: () => [{ id: 'p1', name: 'shop' }] } },
      linkedReader: reader as LinkedSessions,
      projectLookupTexts: PROJECT_LOOKUP_TEXTS,
      startTexts: START_TEXTS,
      startAgent,
    } as unknown as AcrossHost & LocalPortsHost
    const port = sessionsAcross(host, modulesOver({ projects: PROJECT_HELPERS, preferences: { store: { uiPreferences: () => DEFAULT_UI_PREFERENCES } } }), { reader: () => reader as LinkedSessions, remote: () => ({ start: remoteStart, archived: vi.fn(), of: () => undefined }), sessionTexts: { notReadable: () => '', notTrusted: '' }, noLinks: 'no links', address: () => undefined, emit: () => {} })
    return { port, startAgent, remoteStart, started: () => startAgent.mock.calls.length + remoteStart.mock.calls.length }
  }
  const PLACES = {
    'in its own project': { task: 't' },
    "in a linked machine's project": { task: 't', project: 'app' },
    'on a machine, in its own project there': { task: 't', machine: 'Box' },
  }

  it.each(Object.entries(PLACES))('refuses a session at the deepest level %s, before anything starts', async (_where, opts) => {
    const { port, started } = world(2)
    expect(await port.start('s', opts, false)).toEqual({ state: 'refused', text: START_TEXTS.levelHeld({ level: 2, allowed: 2 }) })
    expect(started()).toBe(0)
  })

  it.each(Object.entries(PLACES))('lets a session above the deepest level start %s', async (_where, opts) => {
    const { port, started } = world(1)
    expect(await port.start('s', opts, false)).toMatchObject({ state: 'started' })
    expect(started()).toBe(1)
  })

  // Owner 12-06: a session that names its own project never fails because of it, though a linked machine has a project of that name
  describe('naming its own project, as naming none', () => {
    it.each(['shop', 'SHOP', 'p1'])('starts here with %s', async (project) => {
      const { port, startAgent, remoteStart } = world(1, { there: 'shop' })
      expect(await port.start('s', { task: 't', project }, false)).toMatchObject({ state: 'started' })
      expect(startAgent.mock.calls).toEqual([['s', { task: 't' }]])
      expect(remoteStart).not.toHaveBeenCalled()
    })

    it('starts on a machine in its own project there, as with none named', async () => {
      const { port, remoteStart } = world(1, { there: 'shop' })
      await port.start('s', { task: 't', project: 'shop', machine: 'Box' }, false)
      expect(remoteStart).toHaveBeenCalledWith('s', expect.anything(), { here: { id: 'p1', name: 'shop' }, anywhere: false })
    })

    it('starts a projectless child for a session with no project that names none, and refuses it a project', async () => {
      const { port, startAgent } = world(1, { own: null })
      expect(await port.start('s', { task: 't' }, false)).toMatchObject({ state: 'started' })
      expect(startAgent.mock.calls).toEqual([['s', { task: 't' }]])
      expect(await port.start('s', { task: 't', project: 'shop' }, false)).toEqual({ state: 'refused', text: START_TEXTS.otherProject('shop') })
    })
  })
})
