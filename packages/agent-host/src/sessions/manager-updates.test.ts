import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import type { NormalizedEvent } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import type { TestHost } from '../test-host.js'
import { createRpcHandler } from '../rpc.js'
import { isolatedUpdateService } from '../updates/updates.test-helpers.js'
import { UpdateApplyBroker } from '../updates/updates.test-helpers.js'
import { FakeAdapter, managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import { centraluOutcome, answersGolden } from './assistant-commands.test-helpers.js'

let store: Store
let adapter: FakeAdapter
let mgr: TestHost
let rpc: ReturnType<typeof createRpcHandler>

beforeEach(() => {
  ;({ store, adapter, mgr, rpc } = managerWorld())
})

const addProject = () => trustedProject(rpc, tmpdir())

describe('the launch settings a session runs with, when its project is given trust (#589, #663)', () => {
  const started = async () => {
    const project = await addProject()
    const session = await mgr.starts.createSession({ projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'ask' })
    return { id: session.id, old: adapter.handleOf(session.id)!, giveTrust: () => mgr.projects.registry.setProjectTrusted(project.id, true) }
  }

  it('restart an idle session when they changed, and are kept as they are now', async () => {
    const { id, old, giveTrust } = await started()
    adapter.launchFingerprint = 'v2'

    await giveTrust()

    expect(old.disposed).toBe(true)
    expect(adapter.handleOf(id)).not.toBe(old)
    expect(store.settings.appSetting(`launch_settings:${id}`)).toContain('v2')
  })

  it.each(['idle', 'working'] as const)('restart a session whose own were never recorded once, and report their own cause (%s)', async (state) => {
    const { id, old, giveTrust } = await started()
    old.emitEvent({ type: 'usage_update', sessionId: id, tokens: { inputTokens: 5, outputTokens: 1, cacheReadTokens: 30_000, cacheCreationTokens: 0 }, request: { inputTokens: 5, cacheReadTokens: 30_000, cacheCreationTokens: 0 } })
    store.settings.deleteAppSetting(`launch_settings:${id}`)
    if (state === 'working') await rpc('agents.send', { sessionId: id, text: 'work' })
    const restart = vi.spyOn(mgr.processes, 'restartSession')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})

    await giveTrust()
    if (state === 'working') {
      expect(old.disposed).toBe(false)
      old.finishTurn()
      await vi.waitFor(() => expect(adapter.handleOf(id)).not.toBe(old))
    }
    expect(old.disposed).toBe(true)
    expect(restart).toHaveBeenCalledWith(id, 'launch_settings')
    expect(log).toHaveBeenCalledWith(expect.stringContaining('launch settings changed or previously unrecorded'))
    expect(store.settings.appSetting(`launch_settings:${id}`)).toContain('v1')
    const current = adapter.handleOf(id)!
    current.emitEvent({ type: 'usage_update', sessionId: id, tokens: { inputTokens: 5, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 30_000 }, request: { inputTokens: 5, cacheReadTokens: 0, cacheCreationTokens: 30_000 } })
    const usage = await rpc('agents.usage', { tool: 'claude' }) as { cache: { windows: { rebuildCauses: Record<string, number> }[] } }
    expect(usage.cache.windows[0]!.rebuildCauses).toEqual({ launch_settings: 1 })

    await giveTrust()
    expect(adapter.handleOf(id)).toBe(current)
    expect(restart).toHaveBeenCalledTimes(1)
    restart.mockRestore()
    log.mockRestore()
  })

  it('leave the session running when they are the same', async () => {
    const { id, old, giveTrust } = await started()

    await giveTrust()

    expect(old.disposed).toBe(false)
    expect(adapter.handleOf(id)).toBe(old)
  })

  it('wait for a working turn and its card before they restart it, and the conversation goes on', async () => {
    const { id, old, giveTrust } = await started()
    await rpc('agents.send', { sessionId: id, text: 'work' })
    void mgr.cards.hostCards.askHost(id, { kind: 'other', raw: 'May I?' }, undefined, { requestId: 'held-card' })
    adapter.launchFingerprint = 'v2'

    await giveTrust()
    expect(old.disposed).toBe(false)
    await rpc('agents.respondApproval', { sessionId: id, requestId: 'held-card', decision: 'allow' })
    expect(old.disposed).toBe(false)

    old.finishTurn()
    await vi.waitFor(() => expect(adapter.handleOf(id)).not.toBe(old))
    expect(old.disposed).toBe(true)
    expect(adapter.lastOpts?.resumeExternalId).toBe('ext-1')
  })
})

async function assistantAt(preset: 'auto' | 'ask') {
  const orc = await mgr.assistantSlot.assistant()
  await mgr.sessionSettings.updateSettings(orc.id, { permissionPreset: preset })
  return orc
}

const update = (sessionId: string, action: 'check' | 'install' | 'apply') => centraluOutcome(mgr, sessionId, { action: 'update_centralu', args: { action } })

describe('update_centralu: check and install (#581)', () => {
  it('reach the update service for the Assistant without a card or changing update preferences; an ordinary session is not shown the command', async () => {
    const updates = isolatedUpdateService(() => {}, { fetchLatest: async () => ({ ok: true as const, version: '9999.0.0' }) })
    const check = vi.spyOn(updates, 'check')
    const apply = vi.spyOn(updates, 'apply').mockImplementation(async () => ({ ...updates.current(), phase: 'updating' as const }))
    const autoApply = vi.spyOn(updates, 'setAutoApply')
    mgr.updates.asked.updates.set(updates)
    const project = await addProject()
    const session = await mgr.starts.createSession({ projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'auto' })
    for (const action of ['check', 'install'] as const) {
      expect(await update(session.id, action)).toMatchObject({ isError: true, text: expect.stringContaining('No tool "centralu" in Centralu') })
    }
    expect(check).not.toHaveBeenCalled()
    expect(apply).not.toHaveBeenCalled()

    const orc = await assistantAt('ask')
    expect((await update(orc.id, 'check')).isError).toBeFalsy()
    expect((await update(orc.id, 'install')).isError).toBeFalsy()
    expect(check).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(autoApply).not.toHaveBeenCalled()
    expect(mgr.table.listSessions().find((s) => s.id === orc.id)?.pendingApproval).toBeFalsy()
  })
})

describe('applying an installed update for the Assistant (#665)', () => {
  function windowWith(verdict: { ready: true; version?: string } | { ready: false; reason: string }) {
    const relaunches: string[] = []
    const asked: NormalizedEvent[] = []
    const tickets = new Map<string, string>()
    const broker: UpdateApplyBroker = new UpdateApplyBroker({
      status: () => ({ current: '0.1.0', latest: '0.2.0', newer: true, auto: true, autoApply: false, phase: 'restart_required', error: null, checkedAt: 1 }),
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
            broker.report(1, { requestId: e.requestId, ticket: e.ticket })
          }
        })
      },
    })
    mgr.updates.asked.updateApply.set(broker)
    return { relaunches, asked }
  }
  const card = (id: string) => mgr.table.listSessions().find((s) => s.id === id)?.pendingApproval ?? undefined

  it('reaches a window, which relaunches, with no card and says so, for the window to wait out typing', async () => {
    const w = windowWith({ ready: true, version: '9.9.9' })
    const orc = await assistantAt('auto')
    const out = await update(orc.id, 'apply')
    expect(out.isError).toBeUndefined()
    expect(out.text).toContain('relaunching into 9.9.9')
    expect(w.relaunches).toHaveLength(1)
    expect(w.asked.find((e) => e.type === 'update_apply_go')).toMatchObject({ unasked: true })
    expect(card(orc.id)).toBeUndefined()
  })

  it('an agent an app started is not shown the command', async () => {
    const w = windowWith({ ready: true })
    const project = await addProject()
    const agent = await mgr.starts.createSession({ projectId: project.id, cwd: project.path, tool: 'claude', permissionPreset: 'auto', appId: 'agent' })
    expect(await update(agent.id, 'apply')).toMatchObject({ isError: true, text: expect.stringContaining('No tool "centralu" in Centralu') })
    expect(w.asked).toEqual([])
  })

  it('nothing installed: says so, and never raises a card', async () => {
    const w = windowWith({ ready: false, reason: 'No update is installed to apply.' })
    const orc = await assistantAt('ask')
    const out = await update(orc.id, 'apply')
    expect(out).toMatchObject({ isError: true, text: expect.stringContaining('No update is installed to apply.') })
    expect(card(orc.id)).toBeUndefined()
    expect(w.relaunches).toEqual([])
  })
})

answersGolden(() => mgr, './manager-updates.answers.golden.txt')
