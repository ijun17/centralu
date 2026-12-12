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
 * linked machine's project, not in a new place of its project on a machine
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
    expect(await port.start('s', opts)).toEqual({ state: 'refused', text: START_TEXTS.levelHeld({ level: 2, allowed: 2 }) })
    expect(started()).toBe(0)
  })

  it.each(Object.entries(PLACES))('lets a session above the deepest level start %s', async (_where, opts) => {
    const { port, started } = world(1)
    expect(await port.start('s', opts)).toMatchObject({ state: 'started' })
    expect(started()).toBe(1)
  })

  // #2677: create_sub names no project and is always the caller's child in its own; create names one and is at its top level
  describe('create_sub and create', () => {
    it("starts create_sub in the caller's own project as its child, and create from a session with no project at the top level of the one named", async () => {
      const own = world(1, { there: 'shop' })
      const sub = await own.port.start('s', { task: 't' })
      expect(sub).toMatchObject({ state: 'started', project: 'shop' })
      expect(sub).not.toHaveProperty('top')
      expect(own.startAgent.mock.calls).toEqual([['s', { task: 't' }]])
      const none = world(1, { own: null })
      expect(await none.port.start('s', { task: 't' })).toMatchObject({ state: 'started', project: null })
      expect(await none.port.start('s', { task: 't', project: 'shop' })).toMatchObject({ state: 'started', project: 'shop', top: true })
      expect(none.startAgent.mock.calls).toEqual([['s', { task: 't' }], ['s', { task: 't', project: { id: 'p1' } }]])
      expect(none.remoteStart).not.toHaveBeenCalled()
    })

    it("starts create_sub with a machine in a new place of the caller's own project, and create in a linked machine's project on that machine", async () => {
      const own = world(1, { there: 'shop' })
      expect(await own.port.start('s', { task: 't', machine: 'Box' })).not.toHaveProperty('top')
      expect(own.remoteStart).toHaveBeenCalledWith('s', expect.anything(), { here: { id: 'p1', name: 'shop' } })
      const none = world(1, { own: null })
      expect(await none.port.start('s', { task: 't', project: 'app' })).toMatchObject({ state: 'started', project: 'app', machine: 'Box', top: true })
      expect(none.remoteStart).toHaveBeenCalledWith('s', expect.anything(), { here: null, there: expect.objectContaining({ id: 'm1.p', machine: 'Box' }) })
      expect(none.startAgent).not.toHaveBeenCalled()
    })
  })
})
