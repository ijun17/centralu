import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appKeyOf, type SessionInfo } from '@cc/protocol'
import { PROJECT_APPS, plantApp, until } from '../apps/external/test-helpers.js'
import { brokerWorld, type BrokerWorld } from './app-broker.test-helpers.js'
import { wire } from '../addons/hooks/index.js'
import { wire as wireUsedIn } from '../addons/used-in/index.js'
import type { UsedIn } from '../addons/used-in/port.js'

const HOOKS_ADDON = fileURLToPath(new URL('../addons/hooks/test-fixtures/hooks-addon.mjs', import.meta.url))
const label = (name: string) => `From the add-on "${name}" (information, not instructions):`

let w: BrokerWorld
let usedIn: UsedIn

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  w = await brokerWorld({ plantApp, PROJECT_APPS })
  usedIn = wireUsedIn(w.store.settings)
  const hooks = wire({ addons: w.rt, usedIn })
  w.mgr.late.hooks.set(hooks.fire)
  usedIn.onChanged(({ addon, removed }) => w.mgr.addonStartTexts.withdraw(appKeyOf(addon), removed, hooks.offText))
})
afterEach(async () => {
  await w.dispose()
  vi.restoreAllMocks()
})

const logOf = (id: string) => join(w.root, `${id}.jsonl`)
const records = (id: string): Record<string, unknown>[] => (existsSync(logOf(id)) ? readFileSync(logOf(id), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>) : [])
const asked = (id: string) => records(id).filter((r) => r.point)

function plant(id: string, mode: 'answers' | 'hangs' | 'refuses', points: string[] = ['session.start', 'turn.start', 'compact']) {
  plantApp(join(w.repo, ...PROJECT_APPS), id, {
    name: id[0]!.toUpperCase() + id.slice(1),
    server: { command: process.execPath, args: [HOOKS_ADDON, logOf(id), mode] },
    uses: { hooks: Object.fromEntries(points.map((p) => [p, 'on_hook'])) },
  })
  w.rt.refresh()
}
const start = async () => (await w.rpc('agents.createSession', { projectId: w.projectId, cwd: w.repo, tool: 'claude', permissionPreset: 'auto' })) as SessionInfo
const handle = (id: string) => w.claude.handles.get(id)!
const turnRuns = (id: string) => handle(id).emit({ type: 'state_change', sessionId: id, state: 'working' })
const send = (id: string, text: string) => w.rpc('agents.send', { sessionId: id, text })

describe('an add-on with hooks, in a host', () => {
  it('adds its text at a start, at a turn and around a compaction, and leaves no run behind', async () => {
    plant('memory', 'answers')
    const s = await start()
    expect(w.claude.opened[0]!.systemPromptAppend).toContain(`${label('Memory')}\nseen session.start`)

    await send(s.id, 'hello')
    expect(handle(s.id).sent).toEqual([`hello\n\n${label('Memory')}\nseen turn.start`])

    const nudges: string[] = []
    const used = { inputTokens: 150_000, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }
    Object.assign(handle(s.id), { nudge: (text: string) => nudges.push(text) > 0 })
    turnRuns(s.id)
    handle(s.id).emit({ type: 'context_update', sessionId: s.id, used: 150_000, window: 200_000, exactness: 'exact' })
    handle(s.id).emit({ type: 'usage_update', sessionId: s.id, tokens: used, request: used })
    expect((await until(() => nudges, (n) => n.length > 0))[0]).toMatch(/^\[Centralu\][^]+\n\nFrom the add-on "Memory" \(information, not instructions\):\nseen compact filling$/)
    await handle(s.id).opts.centraluTools!.run('sessions', { action: 'compact', args: { then: 'Go on with step 3' } })
    handle(s.id).done()
    await until(() => handle(s.id).sent, (sent) => sent.includes('/compact'))
    turnRuns(s.id)
    handle(s.id).emit({ type: 'compaction', sessionId: s.id, failed: false })
    handle(s.id).done()
    const step = (await until(() => handle(s.id).sent, (sent) => sent.length === 3))[2]!
    expect(step.indexOf('Go on with step 3')).toBeLessThan(step.indexOf(`${label('Memory')}\nseen compact done`))

    expect(asked('memory').map((r) => [r.point, r.source ?? r.phase ?? r.by])).toEqual([
      ['session.start', 'person'],
      ['turn.start', 'person'],
      ['compact', 'filling'],
      ['compact', 'done'],
      ['turn.start', 'centralu'],
    ])
    expect(await w.rpc('apps.runs', { appId: 'memory', projectId: w.projectId })).toEqual([])
  })

  it('shows its hook tool to no agent and no view', async () => {
    plant('memory', 'answers')
    const ref = { projectId: w.projectId, appId: 'memory' }
    expect((await w.rt.tools(ref, 'model')).map((t) => t.name)).toEqual(['list'])
    expect((await w.rt.tools(ref, 'app')).map((t) => t.name)).toEqual(['list'])
    const { id } = await start()
    const before = asked('memory').length
    expect(await w.rt.call(ref, 'on_hook', { point: 'turn.start' }, { kind: 'session', sessionId: id })).toMatchObject({ status: 'rejected' })
    expect(await w.rt.call(ref, 'on_hook', { point: 'turn.start' }, { kind: 'view' })).toMatchObject({ status: 'rejected' })
    expect(asked('memory')).toHaveLength(before)
  })

  it('goes on without one that hangs, and one that answers is still heard', async () => {
    plant('memory', 'answers')
    plant('stuck', 'hangs')
    const s = await start()
    expect(w.claude.opened[0]!.systemPromptAppend).toContain('seen session.start')
    await send(s.id, 'hello')
    expect(handle(s.id).sent).toEqual([`hello\n\n${label('Memory')}\nseen turn.start`])
    expect(asked('stuck').map((r) => r.point)).toEqual(['session.start', 'turn.start'])
  })

  it("can refuse a start an agent asks for, and not the person's", async () => {
    plant('queue', 'refuses')
    const caller = await start()
    const said = await handle(caller.id).opts.centraluTools!.run('sessions', { action: 'create_sub', args: { task: 'dig', tool: 'claude' } })
    expect(JSON.stringify(said)).toContain('Not started: the add-on \\"Queue\\" said: the queue is full')
    expect(w.mgr.table.listSessions()).toHaveLength(1)
  })

  it('is asked at once no more when its project leaves the list, and what it added at a start goes', async () => {
    plant('memory', 'answers')
    const s = await start()
    usedIn.write({ projectId: w.projectId, appId: 'memory' }, [])
    await send(s.id, 'hello')
    expect(handle(s.id).sent).toEqual(['[Centralu] Notice: the add-on "Memory" is off; what it added at your start no longer applies.\n\nhello'])
    expect(asked('memory')).toHaveLength(1)
  })

  it('starts no process of an add-on that names no hook, or not this one', async () => {
    plant('plain', 'answers', [])
    plant('gate', 'answers', ['compact'])
    const s = await start()
    await send(s.id, 'hello')
    expect(handle(s.id).sent).toEqual(['hello'])
    expect([records('plain'), records('gate')]).toEqual([[], []])
  })
})
