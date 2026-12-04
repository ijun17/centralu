import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionPreset } from '@cc/protocol'
import { ASK_WAIT_MS } from './ask-project.js'
import { crossWorld, type CrossWorld } from './cross-project.test-helpers.js'
import { wireHostMail } from './host-mail.test-helpers.js'

describe("auto observes another caller's delegation without consuming it", () => {
  let w: CrossWorld
  beforeEach(async () => {
    w = await crossWorld()
    wireHostMail(w.mgr, w.store)
  })
  afterEach(async () => {
    vi.useRealTimers()
    await w.dispose()
  })
  const session = async (permissionPreset: PermissionPreset, project = w.caller) =>
    (
      await w.mgr.createSession({
        projectId: project.id,
        cwd: project.path,
        tool: 'claude',
        permissionPreset,
      })
    ).id
  const handle = (id: string) => w.adapters.get('claude')!.handles.get(id)!
  const start = async () => {
    const owner = await session('normal')
    const observer = await session('auto')
    w.store.permissions.setProjectConsent(w.caller.id, w.caller.id, 'agents')
    const result = await w.mgr.startAgent(owner, { task: 'owner work', wait: false })
    if (!result.ok) throw new Error(result.error)
    return { owner, observer, child: result.sessionId }
  }

  // #1186: "working" said nothing of where the turn was, so a child at work and one stuck read the same
  it("status on a working child says how long it has been quiet and its last step", async () => {
    const { owner, child } = await start()
    handle(child).event({ type: 'tool_call', sessionId: child, callId: 'c1', summary: { tool: 'Bash', title: 'pnpm build', paths: [] } })
    const r = await w.mgr.agentSession(owner, { sessionId: child, action: 'status' })
    expect(r).toMatchObject({ ok: true, state: 'working', progress: { quietFor: expect.stringMatching(/^\d+ (?:milliseconds?|seconds?)$/), lastStep: 'Bash: pnpm build' } })
  })

  it.each(['wait', 'stop'] as const)(
    '%s preserves an ask_project delegation owned by a session in another project',
    async (action) => {
      w.mgr.setProjectTrusted(w.target.id, true)
      const owner = await session('normal', w.target)
      const observer = await session('auto')
      w.store.permissions.setProjectConsent(w.target.id, w.caller.id, 'delegate')
      const child = await session('normal')
      const asking = w.mgr.askProject(owner, { project: w.caller.id, session: child, task: 'other project work' })
      await w.until(() => !!handle(child)?.sent.length)
      const observed = w.mgr.agentSession(observer, { sessionId: child, action })
      if (action === 'wait') handle(child).answer('cross-project answer')
      expect(await observed).toMatchObject({ ok: true, state: action === 'wait' ? 'done' : 'stopped' })
      expect(await asking).toMatchObject(
        action === 'wait'
          ? { ok: true, state: 'done', answer: 'cross-project answer' }
          : { ok: false, error: expect.stringContaining('stopped') },
      )
      expect(handle(observer).sent).toEqual([])
    },
  )

  it.each(['wait', 'stop'] as const)(
    '%s leaves a bounded ask_project result under its original key',
    async (action) => {
      w.mgr.setProjectTrusted(w.target.id, true)
      const owner = await session('normal', w.target)
      const observer = await session('auto')
      w.store.permissions.setProjectConsent(w.target.id, w.caller.id, 'delegate')
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const child = await session('normal')
      const asking = w.mgr.askProject(owner, { project: w.caller.id, session: child, task: 'other project work' })
      for (let n = 0; n < 50 && !handle(child)?.sent.length; n++)
        await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(ASK_WAIT_MS)
      expect(await asking).toMatchObject({ ok: true, state: 'working' })
      vi.useRealTimers()
      const observation = w.mgr.agentSession(observer, { sessionId: child, action })
      if (action === 'wait') handle(child).answer('retained answer')
      expect(await observation).toMatchObject({ ok: true, state: action === 'wait' ? 'done' : 'stopped' })
      expect(await w.mgr.askProject(owner, { project: w.caller.id })).toMatchObject(
        action === 'wait'
          ? { ok: true, state: 'done', answer: 'retained answer' }
          : { ok: false, error: expect.stringContaining('stopped') },
      )
      expect(await w.mgr.askProject(owner, { project: w.caller.id })).toMatchObject({
        ok: false,
        error: expect.stringContaining('Name a session'),
      })
      expect(handle(observer).sent).toEqual([])
    },
  )

  it.each(['safe', 'normal', 'auto'] as const)(
    '%s refuses self wait/stop/delete before changing the session',
    async (preset) => {
      const id = await session(preset)
      for (const action of ['wait', 'stop', 'delete'] as const) {
        expect(await w.mgr.agentSession(id, { sessionId: id, action })).toMatchObject({
          ok: false,
          error: 'A session cannot stop or archive itself this way.',
        })
      }
      expect(handle(id).sent).toEqual([])
      expect(handle(id).interrupted).toBe(0)
      expect(w.mgr.listSessions().some((s) => s.id === id)).toBe(true)
    },
  )
})
