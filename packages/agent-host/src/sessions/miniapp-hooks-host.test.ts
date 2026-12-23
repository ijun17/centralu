import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { ASSISTANT_CHANGE, type SessionInfo } from '@cc/protocol'
import { MANIFEST_FILE } from '../miniapps/miniapps.test-helpers.js'
import { PROJECT_MINIAPPS, plantMiniapp, until } from '../miniapps/runtime/test-helpers.js'
import { removeTree } from '../temp-dir.test-helpers.js'
import { brokerWorld, type BrokerWorld } from './app-broker.test-helpers.js'
import { commandRig } from './assistant-commands.test-helpers.js'
import { wireMiniapps } from '../test-host.js'
import { trustedProject } from './trusted-project.test-helpers.js'

const POINTS = ['session.start', 'turn.start', 'compact']
const label = (name: string) => `From the mini app "${name}" (information, not instructions):`

const UNREACHED = (id: string, appId: string, name: string) => [id, `the mini app "${name}" could not be reached. You started without its text.`, `miniapp-late:${id}:${w.projectId}/${appId}`]

let w: BrokerWorld
let told: MockInstance<(typeof w.mgr.mail.view)['notice']>

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  w = await brokerWorld({ plantMiniapp, PROJECT_MINIAPPS }, { backoffBaseMs: 1 })
  w.store.projectRoots.onChanged(() => w.rt.refresh())
  told = vi.spyOn(w.mgr.mail.view, 'notice').mockReturnValue(true)
  wireMiniapps(w.mgr, { externalApps: w.rt, usedIn: w.usedIn }, w.mgr.late)
})
afterEach(async () => {
  await w.dispose()
  vi.restoreAllMocks()
})

const asked = (id: string) => w.records(id).flatMap((r) => (r.given ? [r.given] : []))
const start = async () => (await w.rpc('agents.createSession', { projectId: w.projectId, cwd: w.repo, tool: 'claude', permissionPreset: 'auto' })) as SessionInfo
const handle = (id: string) => w.claude.handles.get(id)!
const turnRuns = (id: string) => handle(id).emit({ type: 'state_change', sessionId: id, state: 'working' })
const OWN_OFF = '[Centralu] Notice: the mini app "Own" no longer adds to this project; what it added at your start no longer applies.'
const own = async () => {
  const { id } = await trustedProject(w.rpc, `${w.root}/own`)
  w.rt.refresh()
  const miniapp = { projectId: id, appId: 'own', root: true }
  w.usedIn.write(miniapp, [id, w.projectId])
  return miniapp
}
const startText = () => w.claude.opened.at(-1)!.systemPromptAppend ?? ''
const restart = (id: string) => w.rpc('agents.restartSession', { sessionId: id })
const { answered } = commandRig<'set_project_trust'>(() => w.mgr, ASSISTANT_CHANGE)
const send = (id: string, text: string) => w.rpc('agents.send', { sessionId: id, text })

describe('a mini app with hooks, in a host', () => {
  it('adds its text at a start, at a turn and around a compaction, and leaves no run behind', async () => {
    w.plantHooks('memory', 'answers', POINTS)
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
    expect((await until(() => nudges, (n) => n.length > 0))[0]).toMatch(/^\[Centralu\][^]+\n\nFrom the mini app "Memory" \(information, not instructions\):\nseen compact filling$/)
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
    w.plantHooks('memory', 'answers', POINTS)
    const ref = { projectId: w.projectId, appId: 'memory' }
    expect((await w.rt.tools(ref, 'model')).map((t) => t.name)).toEqual(['echo'])
    expect((await w.rt.tools(ref, 'app')).map((t) => t.name)).toEqual(['echo'])
    const { id } = await start()
    const before = asked('memory').length
    expect(await w.rt.call(ref, 'on_hook', { point: 'turn.start' }, { kind: 'session', sessionId: id })).toMatchObject({ status: 'rejected' })
    expect(await w.rt.call(ref, 'on_hook', { point: 'turn.start' }, { kind: 'view' })).toMatchObject({ status: 'rejected' })
    expect(asked('memory')).toHaveLength(before)
  })

  it('goes on without one that hangs, and one that answers is still heard', async () => {
    w.plantHooks('memory', 'answers', POINTS)
    w.plantHooks('stuck', 'hangs', POINTS)
    const s = await start()
    expect(w.claude.opened[0]!.systemPromptAppend).toContain('seen session.start')
    await send(s.id, 'hello')
    expect(handle(s.id).sent).toEqual([`hello\n\n${label('Memory')}\nseen turn.start`])
    expect(asked('stuck').map((r) => r.point)).toEqual(['session.start', 'turn.start'])
    expect(told).not.toHaveBeenCalled()
    await w.rt.restart({ projectId: w.projectId, appId: 'stuck' })
    await until(() => told.mock.calls, (calls) => calls.length === 1)
    expect(told.mock.calls).toEqual([UNREACHED(s.id, 'stuck', 'Stuck')])
  })

  it('tells a session of one that could not be started at all, also once it is given up', async () => {
    w.plantHooks('broken', 'answers', ['session.start'])
    w.breakHooks('broken')
    const s = await start()
    for (let i = 0; i < 3; i++) await w.rt.tools({ projectId: w.projectId, appId: 'broken' }).catch(() => {})
    expect(w.rt.list().find((a) => a.appId === 'broken')).toMatchObject({ status: 'failed' })
    await send(s.id, 'hello')
    expect(told.mock.calls).toEqual([UNREACHED(s.id, 'broken', 'Broken')])
  })

  it("can refuse a start an agent asks for, and not the person's", async () => {
    w.plantHooks('queue', 'refuses', POINTS)
    const caller = await start()
    const said = await handle(caller.id).opts.centraluTools!.run('sessions', { action: 'create_sub', args: { task: 'dig', tool: 'claude' } })
    expect(said).toMatchObject({ isError: true, text: 'Not started: the mini app "Queue" said: the queue is full' })
    expect(w.mgr.table.listSessions()).toHaveLength(1)
  })

  it('is asked at once no more when its project leaves the list, and what it added at a start goes', async () => {
    w.plantHooks('memory', 'answers', POINTS)
    const s = await start()
    w.usedIn.write({ projectId: w.projectId, appId: 'memory' }, [])
    await send(s.id, 'hello')
    expect(handle(s.id).sent).toEqual(['[Centralu] Notice: the mini app "Memory" no longer adds to this project; what it added at your start no longer applies.\n\nhello'])
    expect(asked('memory')).toHaveLength(1)
  })

  it('takes what it added at a start with it when its own project is deleted', async () => {
    w.plantHooks('own', 'answers', POINTS, w.root)
    const miniapp = await own()
    const s = await start()
    expect(startText()).toContain(`${label('Own')}\nseen session.start`)
    await w.rpc('projects.delete', { projectId: miniapp.projectId })
    await send(s.id, 'hello')
    expect(handle(s.id).sent).toEqual([`${OWN_OFF}\n\nhello`])
    expect(w.usedIn.projectsOf(miniapp)).toEqual([miniapp.projectId])
  })

  it.each(['the window', 'the window just after its manifest changed', 'the Assistant'])('takes what it added at a start with it when its own project is no longer trusted, told by %s, and is asked again once it is', async (by) => {
    w.plantHooks('own', 'answers', POINTS, w.root)
    const miniapp = await own()
    const s = await start()
    expect(startText()).toContain(label('Own'))
    if (by !== 'the Assistant') {
      if (by !== 'the window') plantMiniapp(w.root, 'own', { name: 'Own, changed' })
      await w.rpc('projects.setTrusted', { projectId: miniapp.projectId, trusted: false })
    } else {
      w.mgr.late.window.set(w.rpc)
      const { id } = await w.mgr.assistantSlot.assistant()
      expect((await answered(id, 'set_project_trust', { project: miniapp.projectId, trusted: false }, 'allow')).r.isError).toBeFalsy()
    }
    await restart(s.id)
    expect(startText()).not.toContain(label('Own'))
    await send(s.id, 'hello')
    expect(handle(s.id).sent).toEqual([`${OWN_OFF}\n\nhello`])
    expect(w.usedIn.projectsOf(miniapp)).toEqual([miniapp.projectId, w.projectId])
    w.plantHooks('own', 'answers', POINTS, w.root)
    await w.rpc('projects.setTrusted', { projectId: miniapp.projectId, trusted: true })
    await start()
    expect(startText()).toContain(label('Own'))
  })

  it.each([
    ['no manifest', () => removeTree(`${w.root}/own/${MANIFEST_FILE}`)],
    ['a manifest that is not JSON', () => plantMiniapp(w.root, 'own', {}, '{')],
    ['another id', () => plantMiniapp(w.root, 'own', { id: 'renamed' })],
  ])('has its start text given only while its project is trusted, also with %s by then', async (_what, change) => {
    w.plantHooks('own', 'answers', ['session.start'], w.root)
    const miniapp = await own()
    const s = await start()
    await change()
    w.rt.refresh()
    await restart(s.id)
    expect(startText()).toContain(label('Own'))
    await w.rpc('projects.setTrusted', { projectId: miniapp.projectId, trusted: false })
    await restart(s.id)
    expect(startText()).not.toContain(label('Own'))
    await send(s.id, 'hello')
    expect(handle(s.id).sent).toEqual([`${OWN_OFF}\n\nhello`])
    w.plantHooks('own', 'answers', ['session.start'], w.root)
    await w.rpc('projects.setTrusted', { projectId: miniapp.projectId, trusted: true })
    await restart(s.id)
    expect(startText()).not.toContain(label('Own'))
    await start()
    expect(startText()).toContain(label('Own'))
  })

  it.each(['stopped', 'failed'])('keeps what it added at a start while it is only %s', async (status) => {
    w.plantHooks('own', 'answers', ['session.start'], w.root)
    const miniapp = await own()
    const s = await start()
    expect(startText()).toContain(label('Own'))
    await w.rt.restart(miniapp)
    if (status === 'failed') {
      w.breakHooks('own')
      for (let i = 0; i < 3; i++) await w.rt.tools(miniapp).catch(() => {})
    }
    w.rt.refresh()
    expect(w.rt.list().find((a) => a.appId === 'own')).toMatchObject({ status })
    await restart(s.id)
    expect(startText()).toContain(label('Own'))
    await send(s.id, 'hello')
    expect(handle(s.id).sent).toEqual(['hello'])
  })

  it('starts no process of a mini app that names no hook, or not this one', async () => {
    w.plantHooks('plain', 'answers', [])
    w.plantHooks('gate', 'answers', ['compact'])
    const s = await start()
    await send(s.id, 'hello')
    expect(handle(s.id).sent).toEqual(['hello'])
    expect([w.records('plain'), w.records('gate')]).toEqual([[], []])
  })
})
