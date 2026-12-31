import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_UI_PREFERENCES } from '@cc/protocol'
import type { LinkedSessions } from '../../kernel/linked-sessions.js'
import { START_TEXTS } from '../../tools/start-texts.js'
import { PROJECT_LOOKUP_TEXTS } from '../../tools/project-texts.js'
import type { HookPort } from '../hooks.js'
import type { LocalPortsHost } from '../local-ports.js'
import { sessionsAcross, type AcrossHost, type AcrossOwn } from './sessions-across.js'
import { PROJECT_HELPERS } from '../../projects/projects.test-helpers.js'
import { modulesOver } from '../other-modules.test-helpers.js'

describe('a start through the sessions port', () => {
  const world = (level: number, o: { there?: string; own?: string | null; hook?: HookPort; places?: string[] } = {}) => {
    const startAgent = vi.fn(async () => ({ ok: true as const, state: 'working' as const, sessionId: 'c', sessionName: 'c', tool: 'claude', taskMail: 'mail-1' }))
    const remoteStart = vi.fn(async () => ({ ok: true as const, state: 'working' as const, sessionId: 'm1.c', sessionName: 'c', tool: 'claude', taskMail: 'mail-1' }))
    const reader: Pick<LinkedSessions, 'projects' | 'machineOf'> = {
      projects: async () => ({ projects: [{ id: 'm1.p', machineId: 'm1', machine: 'Box', name: o.there ?? 'app', path: '/app', defaultTool: null }], away: [], machines: [{ machine: 'Box', machineId: 'm1' }] }),
      machineOf: () => null,
    }
    const host = {
      meta: new Map([['s', { projectId: o.own === undefined ? 'p1' : o.own, level }]]),
      store: { projects: { listProjects: () => [{ id: 'p1', name: 'shop' }, ...(o.places ?? []).map((id) => ({ id, name: 'site' }))], placeOf: (id: string) => (o.places?.includes(id) ? { hubId: 'h', projectId: 'on-the-hub' } : undefined) } },
      linkedReader: () => reader as LinkedSessions,
      projectLookupTexts: PROJECT_LOOKUP_TEXTS,
      startTexts: START_TEXTS,
      hook: o.hook ?? (() => null),
    } as unknown as AcrossHost & LocalPortsHost
    const wait = vi.fn()
    const own = (() => ({ children: { start: startAgent }, apps: { lateTexts: { wait } } })) as unknown as () => AcrossOwn
    const port = sessionsAcross(host, own, modulesOver({ projects: PROJECT_HELPERS, preferences: { store: { uiPreferences: () => DEFAULT_UI_PREFERENCES } } }), { reader: () => reader as LinkedSessions, remote: () => ({ start: remoteStart, archived: vi.fn(), of: () => undefined }), sessionTexts: { notReadable: () => '', notTrusted: '' }, noLinks: 'no links', address: () => undefined, emit: () => {} })
    return { port, startAgent, remoteStart, wait, started: () => startAgent.mock.calls.length + remoteStart.mock.calls.length }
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

  describe('a start a mini app is asked about', () => {
    const part = { miniapp: 'p1/memory', name: 'Memory', text: 'note' }

    it.each(Object.entries(PLACES))('does not start %s when one says no', async (_where, opts) => {
      const { port, started } = world(1, { hook: async () => ({ parts: [], refused: 'no', missed: [], late: [] }) })
      expect(await port.start('s', opts)).toEqual({ state: 'refused', text: 'no' })
      expect(started()).toBe(0)
    })

    it.each(Object.entries(PLACES))('hands on what was added %s, and says which mini app was not asked', async (_where, opts) => {
      const hook = vi.fn(async () => ({ parts: [part], refused: null, missed: ['Queue was not asked.'], late: [] }))
      const { port, startAgent, remoteStart } = world(1, { hook: hook as unknown as HookPort })
      expect(await port.start('s', opts)).toMatchObject({ state: 'started', note: expect.stringContaining('Queue was not asked.') })
      expect([...startAgent.mock.calls, ...remoteStart.mock.calls]).toEqual([expect.arrayContaining([expect.objectContaining({ startTexts: [part] })])])
      expect(hook.mock.calls).toEqual([
        ['session.start', { id: null, project: 'project' in opts ? 'm1.p' : 'p1', kind: 'worker', tool: null }, { by: 'agent', askedBy: 's', worktree: false, machine: 'task' in opts && Object.keys(opts).length > 1 ? 'Box' : null }],
      ])
    })

    it.each(Object.entries(PLACES))('waits for a late one %s once the session is there, which has its task by then', async (_where, opts) => {
      const late = [{ miniapp: 'p1/memory', name: 'Memory', asked: { session: { id: null, project: 'p1', kind: 'worker' as const, tool: null }, given: { by: 'agent' as const, askedBy: 's', worktree: false, machine: null } }, answer: Promise.resolve(null) }]
      const { port, wait } = world(1, { hook: async () => ({ parts: [], refused: null, missed: [], late }) })
      const said = await port.start('s', opts)
      expect(wait.mock.calls).toEqual([[said.state === 'started' && said.session.id, late, { project: 'project' in opts ? 'm1.p' : 'p1', hadInput: true }]])
    })
  })

  describe('create_sub and create', () => {
    it("starts create_sub in the caller's own project as its child, and create from a session with no project at the top level of the one named", async () => {
      const own = world(1, { there: 'shop' })
      const sub = await own.port.start('s', { task: 't' })
      expect(sub).toMatchObject({ state: 'started', project: 'shop' })
      expect(sub).not.toHaveProperty('top')
      expect(own.startAgent.mock.calls).toEqual([['s', { task: 't', startTexts: [] }]])
      const none = world(1, { own: null })
      expect(await none.port.start('s', { task: 't' })).toMatchObject({ state: 'started', project: null })
      expect(await none.port.start('s', { task: 't', project: 'shop' })).toMatchObject({ state: 'started', project: 'shop', top: true })
      expect(none.startAgent.mock.calls).toEqual([['s', { task: 't', startTexts: [] }], ['s', { task: 't', startTexts: [], project: { id: 'p1' } }]])
      expect(none.remoteStart).not.toHaveBeenCalled()
    })

    it('starts create in the first place of a hub’s project by the name find lists it under, on the computer that holds them (#2825)', async () => {
      const none = world(1, { own: null, places: ['pl1', 'pl2'] })
      expect(await none.port.start('s', { task: 't', project: 'site' })).toMatchObject({ state: 'started', project: 'site' })
      expect(none.startAgent).toHaveBeenCalledWith('s', { task: 't', startTexts: [], project: { id: 'pl1' } })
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
