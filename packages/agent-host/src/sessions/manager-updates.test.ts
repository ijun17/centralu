/**
 * SessionManager through RPC with an in-memory adapter: agent updates and host switches.
 * Shared fakes and the world each test starts from are in manager.test-helpers.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import type { NormalizedEvent } from '@cc/protocol'
import { CENTRALU_APPLY, CENTRALU_APPLY_QUESTION } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { SessionManager } from './manager.js'
import { createRpcHandler } from '../rpc.js'
import { isolatedUpdateService } from '../updates.test-helpers.js'
import { UpdateApplyBroker } from '../update-apply.js'
import { FakeAdapter, managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import { centraluOutcome } from './assistant-commands.test-helpers.js'

let store: Store
let adapter: FakeAdapter
let mgr: SessionManager
let rpc: ReturnType<typeof createRpcHandler>

beforeEach(() => {
  ;({ store, adapter, mgr, rpc } = managerWorld())
})

const addProject = () => trustedProject(rpc, tmpdir())

describe('tool definitions after a host switch (#581)', () => {
  it('restarts a live idle session when its served prefix hash changed', async () => {
    const project = await addProject()
    const session = await mgr.createSession({ projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'normal' })
    const old = adapter.handleOf(session.id)!
    store.settings.setAppSetting(`tool_prefix:${session.id}`, 'old-prefix')
    await mgr.launches.refreshToolDefinitions()
    expect(old.disposed).toBe(true)
    expect(adapter.handleOf(session.id)).not.toBe(old)
  })

  it('keeps a process whose served prefix is unchanged', async () => {
    const project = await addProject()
    const session = await mgr.createSession({ projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'normal' })
    const old = adapter.handleOf(session.id)!
    await mgr.launches.refreshToolDefinitions()
    expect(old.disposed).toBe(false)
    expect(adapter.handleOf(session.id)).toBe(old)
  })

  it('lets a working turn and its approval finish before refreshing the definitions', async () => {
    const project = await addProject()
    const session = await mgr.createSession({ projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'normal' })
    const old = adapter.handleOf(session.id)!
    await rpc('agents.send', { sessionId: session.id, text: 'work' })
    const restart = vi.spyOn(mgr.processes, 'restartSession')
    old.emitApproval('held-card')
    store.settings.setAppSetting(`tool_prefix:${session.id}`, 'old-prefix')
    await mgr.launches.refreshToolDefinitions()
    expect(old.disposed).toBe(false)
    await rpc('agents.respondApproval', { sessionId: session.id, requestId: 'held-card', decision: 'allow' })
    expect(old.disposed).toBe(false)
    old.finishTurn()
    await vi.waitFor(() => expect(adapter.handleOf(session.id)).not.toBe(old))
    expect(old.disposed).toBe(true)
    expect(adapter.lastOpts?.resumeExternalId).toBe('ext-1')
    expect(restart).toHaveBeenCalledWith(session.id, 'instructions')
  })
})

describe('adapter launch settings after a host switch (#589)', () => {
  it('restarts a kept idle process when its adapter launch fingerprint changed', async () => {
    const project = await addProject()
    const session = await mgr.createSession({ projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'normal' })
    const old = adapter.handleOf(session.id)!
    adapter.launchFingerprint = 'v2'

    await mgr.launches.refreshToolDefinitions()

    expect(old.disposed).toBe(true)
    expect(adapter.handleOf(session.id)).not.toBe(old)
    expect(store.settings.appSetting(`launch_settings:${session.id}`)).toContain('v2')
  })

  it.each(['idle', 'working'] as const)('restarts a kept %s process with unrecorded launch settings once and reports its own cause', async (state) => {
    const project = await addProject()
    const session = await mgr.createSession({ projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'normal' })
    const old = adapter.handleOf(session.id)!
    // A request before the handoff consumes the newly-created session's cold-start note.
    old.emitEvent({ type: 'usage_update', sessionId: session.id, tokens: { inputTokens: 5, outputTokens: 1, cacheReadTokens: 30_000, cacheCreationTokens: 0 }, request: { inputTokens: 5, cacheReadTokens: 30_000, cacheCreationTokens: 0 } })
    store.settings.deleteAppSetting(`launch_settings:${session.id}`)
    store.settings.deleteAppSetting(`tool_prefix:${session.id}`)
    if (state === 'working') await rpc('agents.send', { sessionId: session.id, text: 'work' })
    const restart = vi.spyOn(mgr.processes, 'restartSession')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})

    await mgr.launches.refreshToolDefinitions()
    if (state === 'working') {
      expect(old.disposed).toBe(false)
      old.finishTurn()
      await vi.waitFor(() => expect(adapter.handleOf(session.id)).not.toBe(old))
    }
    expect(old.disposed).toBe(true)
    expect(restart).toHaveBeenCalledWith(session.id, 'launch_settings')
    expect(log).toHaveBeenCalledWith(expect.stringContaining('launch settings changed or previously unrecorded'))
    expect(store.settings.appSetting(`launch_settings:${session.id}`)).toContain('v1')
    const current = adapter.handleOf(session.id)!
    current.emitEvent({ type: 'usage_update', sessionId: session.id, tokens: { inputTokens: 5, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 30_000 }, request: { inputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 30_000 } })
    const usage = await rpc('agents.usage', { tool: 'claude' }) as { cache: { windows: { rebuildCauses: Record<string, number> }[] } }
    expect(usage.cache.windows[0]!.rebuildCauses).toEqual({ launch_settings: 1 })

    await mgr.launches.refreshToolDefinitions()
    expect(adapter.handleOf(session.id)).toBe(current)
    expect(restart).toHaveBeenCalledTimes(1)
    restart.mockRestore()
    log.mockRestore()
  })

  it('keeps a retained process when its adapter launch fingerprint is unchanged', async () => {
    const project = await addProject()
    const session = await mgr.createSession({ projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'normal' })
    const old = adapter.handleOf(session.id)!

    await mgr.launches.refreshToolDefinitions()

    expect(old.disposed).toBe(false)
    expect(adapter.handleOf(session.id)).toBe(old)
  })

  it('waits for a working retained process before applying changed adapter launch settings', async () => {
    const project = await addProject()
    const session = await mgr.createSession({ projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'normal' })
    const old = adapter.handleOf(session.id)!
    await rpc('agents.send', { sessionId: session.id, text: 'work' })
    adapter.launchFingerprint = 'v2'

    await mgr.launches.refreshToolDefinitions()
    expect(old.disposed).toBe(false)

    old.finishTurn()
    await vi.waitFor(() => expect(adapter.handleOf(session.id)).not.toBe(old))
    expect(old.disposed).toBe(true)
  })
})

/** The Assistant at `preset`: only its `centralu` tool runs update_centralu */
async function assistantAt(preset: 'auto' | 'normal' | 'safe') {
  const orc = await mgr.assistant()
  await mgr.updateSettings(orc.id, { permissionPreset: preset })
  return orc
}

const update = (sessionId: string, action: 'check' | 'install' | 'apply') => centraluOutcome(mgr, sessionId, { action: 'update_centralu', args: { action } })

describe('update_centralu: check and install (#581)', () => {
  it('reach the update service for the Assistant without a card or changing update preferences; an ordinary session is not shown the command', async () => {
    const updates = isolatedUpdateService(() => {}, { fetchLatest: async () => ({ ok: true as const, version: '9999.0.0' }) })
    const check = vi.spyOn(updates, 'check')
    const apply = vi.spyOn(updates, 'apply').mockImplementation(async () => ({ ...updates.current(), phase: 'updating' as const }))
    const autoApply = vi.spyOn(updates, 'setAutoApply')
    mgr.useUpdates(updates)
    const project = await addProject()
    const session = await mgr.createSession({ projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'auto' })
    for (const action of ['check', 'install'] as const) {
      expect(await update(session.id, action)).toMatchObject({ isError: true, text: expect.stringContaining('No tool "centralu" in Centralu') })
    }
    expect(check).not.toHaveBeenCalled()
    expect(apply).not.toHaveBeenCalled()

    const orc = await assistantAt('normal')
    expect((await update(orc.id, 'check')).isError).toBeFalsy()
    expect((await update(orc.id, 'install')).isError).toBeFalsy()
    expect(check).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(autoApply).not.toHaveBeenCalled()
    expect(mgr.listSessions().find((s) => s.id === orc.id)?.pendingApproval).toBeFalsy()
    expect(store.permissions.listProjectConsents()).toEqual([])
  })
})

describe('applying an installed update for the Assistant (#665)', () => {
  /**
   * One window, played by the test: it answers each request the way the store does (ready or not) and, told to go,
   * counts a relaunch and reports it started. `ready: false` with a reason stands for "nothing installed".
   */
  function windowWith(verdict: { ready: true; version?: string } | { ready: false; reason: string }, failGo?: string) {
    const relaunches: string[] = []
    const asked: NormalizedEvent[] = []
    const tickets = new Map<string, string>()
    const broker: UpdateApplyBroker = new UpdateApplyBroker({
      windows: () => 1,
      answerMs: 2_000,
      push: (e) => {
        asked.push(e)
        queueMicrotask(() => {
          if (e.type === 'update_apply_request') {
            const { ticket } = broker.answer(1, { requestId: e.requestId, ...verdict })
            if (ticket) tickets.set(e.requestId, ticket)
          }
          if (e.type === 'update_apply_go' && tickets.get(e.requestId) === e.ticket) {
            relaunches.push(e.ticket)
            broker.report(1, { requestId: e.requestId, ticket: e.ticket, ...(failGo ? { error: failGo } : {}) })
          }
        })
      },
    })
    mgr.useUpdateApply(broker)
    return { relaunches, asked }
  }
  const card = (id: string) => mgr.listSessions().find((s) => s.id === id)?.pendingApproval ?? undefined
  const applyCard = { kind: 'other', raw: CENTRALU_APPLY_QUESTION, about: CENTRALU_APPLY }

  it('auto: reaches a window, which relaunches, with no card', async () => {
    const w = windowWith({ ready: true, version: '9.9.9' })
    const orc = await assistantAt('auto')
    const out = await update(orc.id, 'apply')
    expect(out.isError).toBeUndefined()
    expect(out.text).toContain('relaunching into 9.9.9')
    expect(w.relaunches).toHaveLength(1)
    expect(card(orc.id)).toBeUndefined()
  })

  it('normal: raises a card first, and relaunches only after the person allows; "always" covers the next apply', async () => {
    const w = windowWith({ ready: true })
    const orc = await assistantAt('normal')

    // Denied: nothing goes to the window, and the agent is told not to ask again
    const denied = update(orc.id, 'apply')
    await vi.waitFor(() => expect(card(orc.id)?.detail).toEqual(applyCard))
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    expect(await denied).toMatchObject({ isError: true, text: expect.stringContaining('did not allow') })
    expect(w.relaunches).toEqual([])

    const call = update(orc.id, 'apply')
    await vi.waitFor(() => expect(card(orc.id)?.detail).toEqual(applyCard))
    expect(w.relaunches).toEqual([])
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'allow')
    expect((await call).isError).toBeFalsy()
    expect(w.relaunches).toHaveLength(1)

    // "Always" on the apply card covers the next apply of this session, with no card
    const always = update(orc.id, 'apply')
    await vi.waitFor(() => expect(card(orc.id)).toBeTruthy())
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'always', 'project')
    expect((await always).isError).toBeFalsy()
    expect((await update(orc.id, 'apply')).isError).toBeUndefined()
    expect(card(orc.id)).toBeUndefined()
    expect(store.permissions.listProjectConsents()).toEqual([])
    expect(w.relaunches).toHaveLength(3)
    expect(w.asked.filter((e) => e.type === 'update_apply_go')).toHaveLength(3)
  })

  it("normal: an earlier install's always does not cover applying", async () => {
    windowWith({ ready: true })
    const updates = isolatedUpdateService(() => {}, { fetchLatest: async () => ({ ok: true as const, version: '9999.0.0' }) })
    vi.spyOn(updates, 'apply').mockImplementation(async () => ({ ...updates.current(), phase: 'updating' as const }))
    mgr.useUpdates(updates)
    const orc = await assistantAt('normal')
    expect((await update(orc.id, 'install')).isError).toBeFalsy()
    const apply = update(orc.id, 'apply')
    await vi.waitFor(() => expect(card(orc.id)?.detail).toEqual(applyCard))
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    expect((await apply).isError).toBe(true)
  })

  // #1509 (owner, 2026-10-24): with Automatic updates on and nothing else running, the window would relaunch by itself, so no card
  it('normal: with Automatic updates on and the host at rest, relaunches with no card, apart from the asking session', async () => {
    const w = windowWith({ ready: true, version: '9.9.9' })
    const asked: string[] = []
    mgr.useUpdateAtRest((besides) => (asked.push(besides), true))
    const orc = await assistantAt('normal')
    const out = await update(orc.id, 'apply')
    expect(out.isError).toBeUndefined()
    expect(out.text).toContain('relaunching into 9.9.9')
    expect(w.relaunches).toHaveLength(1)
    expect(card(orc.id)).toBeUndefined()
    // The caller's own turn is not "busy": the host's answer is asked for this session, at the consent and again right before the relaunch
    expect(asked).toEqual([orc.id, orc.id])
    // Nothing is remembered: it is judged at each apply
    expect(mgr['updatesAsked'].updateApplyConsents.has(orc.id)).toBe(false)
  })

  it('normal: something that starts while the windows are asked stops the card-free relaunch', async () => {
    const w = windowWith({ ready: true })
    let looks = 0
    mgr.useUpdateAtRest(() => ++looks === 1)
    const orc = await assistantAt('normal')
    const out = await update(orc.id, 'apply')
    expect(out).toMatchObject({ isError: true, text: expect.stringContaining('Something started running') })
    expect(w.relaunches).toEqual([])
    expect(card(orc.id)).toBeUndefined()
  })

  it('normal: once a card-free relaunch failed, the next apply asks the person, so an agent cannot retry it in a loop', async () => {
    const w = windowWith({ ready: true }, 'The shell refused to relaunch.')
    mgr.useUpdateAtRest(() => true)
    const orc = await assistantAt('normal')
    const first = await update(orc.id, 'apply')
    expect(first).toMatchObject({ isError: true, text: expect.stringContaining('The shell refused to relaunch.') })
    expect(card(orc.id)).toBeUndefined()
    // The host is still at rest, yet the second call is carded
    const again = update(orc.id, 'apply')
    await vi.waitFor(() => expect(card(orc.id)?.detail).toEqual(applyCard))
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    expect((await again).isError).toBe(true)
    expect(w.relaunches).toHaveLength(1)
  })

  it('normal: a card-free relaunch that was refused before it was sent (something started) does not bring the card back', async () => {
    windowWith({ ready: true })
    let looks = 0
    mgr.useUpdateAtRest(() => ++looks % 2 === 1)
    const orc = await assistantAt('normal')
    expect((await update(orc.id, 'apply')).isError).toBe(true)
    expect((await update(orc.id, 'apply')).isError).toBe(true)
    expect(card(orc.id)).toBeUndefined()
  })

  it('normal: the go it sends with no card says so, for the window to wait out typing', async () => {
    const w = windowWith({ ready: true })
    mgr.useUpdateAtRest(() => true)
    const orc = await assistantAt('normal')
    await update(orc.id, 'apply')
    expect(w.asked.find((e) => e.type === 'update_apply_go')).toMatchObject({ unasked: true })
  })

  it('normal: asks as before when the setting is off or something else is running', async () => {
    const w = windowWith({ ready: true })
    let atRest = false
    mgr.useUpdateAtRest(() => atRest)
    const orc = await assistantAt('normal')
    const call = update(orc.id, 'apply')
    await vi.waitFor(() => expect(card(orc.id)?.detail).toEqual(applyCard))
    expect(w.relaunches).toEqual([])
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    expect((await call).isError).toBe(true)
    // At rest from now on: the same session is not asked
    atRest = true
    expect((await update(orc.id, 'apply')).isError).toBeUndefined()
    expect(w.relaunches).toHaveLength(1)
  })

  it('at rest, safe is still refused', async () => {
    const w = windowWith({ ready: true })
    mgr.useUpdateAtRest(() => true)
    const orc = await assistantAt('safe')
    expect(await update(orc.id, 'apply')).toMatchObject({ isError: true, text: expect.stringContaining('preset is safe') })
    expect(w.asked).toEqual([])
  })

  it('at rest, nothing installed still says so and relaunches nothing', async () => {
    const w = windowWith({ ready: false, reason: 'No update is installed to apply.' })
    mgr.useUpdateAtRest(() => true)
    const orc = await assistantAt('normal')
    expect(await update(orc.id, 'apply')).toMatchObject({ isError: true, text: expect.stringContaining('No update is installed to apply.') })
    expect(w.relaunches).toEqual([])
  })

  it('safe: refused without asking the windows or the person', async () => {
    const w = windowWith({ ready: true })
    const orc = await assistantAt('safe')
    const out = await update(orc.id, 'apply')
    expect(out).toMatchObject({ isError: true, text: expect.stringContaining('preset is safe') })
    expect(w.asked).toEqual([])
    expect(card(orc.id)).toBeUndefined()
  })

  it('an agent an app started is not shown the command, whatever its preset', async () => {
    const w = windowWith({ ready: true })
    const project = await addProject()
    const agent = await mgr.createSession({ projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'auto', appId: 'agent', appAgent: {} })
    expect(await update(agent.id, 'apply')).toMatchObject({ isError: true, text: expect.stringContaining('No tool "centralu" in Centralu') })
    expect(w.asked).toEqual([])
  })

  it('nothing installed: says so, and never raises a card', async () => {
    const w = windowWith({ ready: false, reason: 'No update is installed to apply.' })
    const orc = await assistantAt('normal')
    const out = await update(orc.id, 'apply')
    expect(out).toMatchObject({ isError: true, text: expect.stringContaining('No update is installed to apply.') })
    expect(card(orc.id)).toBeUndefined()
    expect(w.relaunches).toEqual([])
  })
})
