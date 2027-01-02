import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, UpdateStatus } from '@cc/protocol'
import { MockPlatform } from '@cc/platform/mock'
import { appliedVersionsText, messagesToChat, useStore } from './store.js'
import { computeInbox, inboxCounts, numberOnIcon } from './inbox.js'
import { holdList, resetStore, sessionInfo } from './store.test-helpers.js'

beforeEach(resetStore)

describe('a store listener that throws during a conversation event (#2070)', () => {
  it('leaves the other listeners and the event\'s own steps after it running: the card is raised', async () => {
    const s = 'throwing-listener'
    const mock = new MockPlatform()
    mock.heldSessions.set(s, { ...sessionInfo(s), state: 'working' })
    await useStore.getState().attach(mock)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const later: (() => void)[] = []
    vi.spyOn(globalThis, 'queueMicrotask').mockImplementation((f) => void later.push(f))
    const seen: string[] = []
    const stops = [
      useStore.subscribe(() => {
        throw new Error('a view failed')
      }),
      useStore.subscribe((st) => void seen.push(st.sessions[s]!.state)),
    ]
    try {
      useStore.getState().dispatchEvent({ sessionId: s, type: 'approval_request', requestId: 'r1', detail: { kind: 'command', command: 'make', cwd: '/' } })
    } finally {
      for (const stop of stops) stop()
      vi.restoreAllMocks()
    }
    expect(seen).toContain('waiting_approval')
    expect(useStore.getState().raised).toEqual([{ id: s, line: expect.stringContaining('asks for approval') }])
    const thrown = later.flatMap((f) => {
      try {
        f()
        return []
      } catch (err) {
        return [err instanceof Error ? err.message : String(err)]
      }
    })
    expect(thrown).toContain('a view failed')
  })
})

describe('update status (#43)', () => {
  const status = {
    current: '0.1.0-beta.2', latest: '9999.0.0', newer: true, auto: true, autoApply: false,
    phase: 'idle' as const, error: null, checkedAt: 1,
  }

  it('an event with no session also reaches the store', () => {
    useStore.getState().dispatchEvent({ type: 'update_status', status })
    expect(useStore.getState().update?.latest).toBe('9999.0.0')
  })

  it.each(['check', 'install'] as const)('ignores a late %s response from a host swapped mid-install (#635)', async (action) => {
    const platform = new MockPlatform()
    let resolve!: (value: typeof status) => void
    const gate = new Promise<typeof status>((r) => { resolve = r })
    const spy = action === 'check'
      ? vi.spyOn(platform.updates, 'status').mockReturnValueOnce(gate)
      : vi.spyOn(platform.updates, 'apply').mockReturnValueOnce(gate)
    useStore.setState({ platform, update: { ...status, phase: 'updating' }, hostResyncs: 0 })
    const pending = action === 'check' ? useStore.getState().checkUpdate(true) : useStore.getState().applyUpdate()
    const replacement = { ...status, current: '9999.0.0', newer: false }
    useStore.setState({ update: replacement, hostResyncs: 1 })
    resolve(status)
    await pending
    expect(useStore.getState().update).toEqual(replacement)
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })

  describe('an answer older than the one on screen (#2155)', () => {
    function heldAnswers(platform: MockPlatform, method: 'status' | 'apply') {
      const answers: Array<(value: UpdateStatus) => void> = []
      const spy = vi.spyOn(platform.updates, method).mockImplementation(() => new Promise<UpdateStatus>((r) => answers.push(r)))
      return { answers, spy }
    }

    it('drops the answer to the earlier of two checks when it arrives last', async () => {
      const platform = new MockPlatform()
      const { answers, spy } = heldAnswers(platform, 'status')
      useStore.setState({ platform, update: null, hostResyncs: 0, toast: null })
      const earlier = useStore.getState().checkUpdate(false)
      const later = useStore.getState().checkUpdate(true)
      const older = { ...status, latest: '9999.0.0', checkedAt: 1 }
      const newer = { ...status, latest: '9999.0.1', checkedAt: 2 }
      answers[1]!(newer)
      await later
      answers[0]!(older)
      await earlier
      expect(useStore.getState().update).toEqual(newer)
      spy.mockRestore()
    })

    it('drops a check answer older than the install answer on screen, so "Update to" does not come back', async () => {
      const platform = new MockPlatform()
      const check = heldAnswers(platform, 'status')
      const install = heldAnswers(platform, 'apply')
      useStore.setState({ platform, update: null, hostResyncs: 0, toast: null })
      const checking = useStore.getState().checkUpdate(false)
      const installing = useStore.getState().applyUpdate()
      const updating = { ...status, phase: 'updating' as const, checkedAt: 2 }
      install.answers[0]!(updating)
      await installing
      check.answers[0]!({ ...status, phase: 'idle', checkedAt: 1 })
      await checking
      expect(useStore.getState().update).toEqual(updating)
      check.spy.mockRestore()
      install.spy.mockRestore()
    })

    it("drops a switch's answer that comes back after the host connection it was asked on is gone", async () => {
      const platform = new MockPlatform()
      const answers: Array<(value: UpdateStatus) => void> = []
      const spy = vi.spyOn(platform.updates, 'setAuto').mockImplementation(() => new Promise<UpdateStatus>((r) => answers.push(r)))
      useStore.setState({ platform, update: null, hostResyncs: 0, toast: null })
      const saving = useStore.getState().setUpdateAuto(false)
      const resynced = { ...status, auto: true, checkedAt: 2 }
      useStore.setState({ hostResyncs: 1, update: resynced })
      answers[0]!({ ...status, auto: false, checkedAt: 1 })
      await saving
      expect(useStore.getState().update).toEqual(resynced)
      spy.mockRestore()
    })

    it('says nothing of an earlier check that failed after a later one was answered', async () => {
      const platform = new MockPlatform()
      const failures: Array<(e: Error) => void> = []
      let call = 0
      const spy = vi.spyOn(platform.updates, 'status').mockImplementation(() => {
        if (call++ === 0) return new Promise<typeof status>((_, reject) => failures.push(reject))
        return Promise.resolve(status)
      })
      useStore.setState({ platform, update: null, hostResyncs: 0, toast: null })
      const earlier = useStore.getState().checkUpdate(false)
      await useStore.getState().checkUpdate(true)
      failures[0]!(new Error('registry timed out'))
      await earlier
      expect(useStore.getState().update).toEqual(status)
      expect(useStore.getState().toast).toBeNull()
      spy.mockRestore()
    })
  })

  it('re-reads update status after reconnect without replaying an install (#635)', async () => {
    const platform = new MockPlatform()
    platform.registryVersion = '9999.0.2'
    const apply = vi.spyOn(platform.updates, 'apply')
    useStore.setState({ platform, update: { ...status, phase: 'updating' }, sessions: {}, chat: {}, connection: 'connected' })
    await useStore.getState().recoverAfterReconnect(true)
    await vi.waitFor(() => expect(useStore.getState().update?.latest).toBe('9999.0.2'))
    expect(useStore.getState().update?.phase).toBe('idle')
    expect(apply).not.toHaveBeenCalled()
    apply.mockRestore()
  })

  describe('an agent applying the installed update (#665)', () => {
    const installed = { ...status, current: '0.0.1', latest: '9999.0.0', phase: 'restart_required' as const }
    function windowOf(platform: MockPlatform) {
      useStore.setState({ platform, update: installed })
      return platform.events.subscribe((e) => useStore.getState().dispatchEvent(e))
    }

    it('a request reaches the window, which relaunches through applyUpdateNow once', async () => {
      const platform = new MockPlatform()
      platform.relaunchCheck = { ready: true, version: '9999.0.0' }
      const stop = windowOf(platform)
      const applyNow = vi.fn(useStore.getState().applyUpdateNow)
      useStore.setState({ applyUpdateNow: applyNow })
      const relaunch = platform.relaunch.relaunch
      let heardBefore: unknown[] = []
      platform.relaunch.relaunch = async () => {
        heardBefore = [...platform.applyReports]
        await relaunch()
      }
      expect(await platform.agentApply()).toEqual({ ok: true })
      expect(applyNow).toHaveBeenCalledTimes(1)
      expect(platform.relaunches).toBe(1)
      expect(platform.applyAnswers).toEqual([expect.objectContaining({ ready: true, version: '9999.0.0' })])
      expect(heardBefore).toEqual([expect.objectContaining({ started: true })])
      expect(platform.applyReports).toEqual([expect.objectContaining({ started: true }), expect.not.objectContaining({ error: expect.anything() })])
      stop()
    })

    it("a go for another window's ticket, or replayed, relaunches nothing", async () => {
      const platform = new MockPlatform()
      platform.relaunchCheck = { ready: true, version: '9999.0.0' }
      const stop = windowOf(platform)
      useStore.getState().dispatchEvent({ type: 'update_apply_go', requestId: 'r', ticket: 'someone-else' })
      expect(await platform.agentApply()).toEqual({ ok: true })
      useStore.getState().dispatchEvent({ type: 'update_apply_go', requestId: 'apply-1', ticket: 'ticket-apply-1' })
      await Promise.resolve()
      expect(platform.relaunches).toBe(1)
      stop()
    })

    it('nothing installed: the window says so and nothing relaunches', async () => {
      const platform = new MockPlatform()
      platform.relaunchCheck = { ready: false, reason: 'not replaced' }
      const stop = windowOf(platform)
      useStore.setState({ update: { ...status, phase: 'idle' } })
      expect(await platform.agentApply()).toEqual({ ok: false, error: expect.stringContaining('No update is installed') })
      expect(platform.relaunches).toBe(0)
      stop()
    })

    it("the shell's refusal at the go reaches the host", async () => {
      const platform = new MockPlatform()
      platform.relaunchCheck = { ready: true, version: '9999.0.0' }
      platform.relaunchFails = 'Not relaunched: the keeper is too old.'
      const stop = windowOf(platform)
      expect(await platform.agentApply()).toEqual({ ok: false, error: 'Not relaunched: the keeper is too old.' })
      stop()
    })
  })

  it('merely learning of a new version installs nothing on its own', async () => {
    const platform = new MockPlatform()
    platform.registryVersion = '9999.0.0'
    useStore.setState({ platform })
    await useStore.getState().checkUpdate(true)
    expect(useStore.getState().update?.newer).toBe(true)
    expect(useStore.getState().update?.phase).toBe('idle')
  })
})

describe('agent CLI versions (#297)', () => {
  it('the installed versions reach the store though they belong to no session', () => {
    useStore.getState().dispatchEvent({ type: 'agent_versions', status: { installed: { claude: '2.1.290' }, autoApply: true, checkedAt: 1, notUpdated: {} } })
    expect(useStore.getState().agentVersions?.installed.claude).toBe('2.1.290')
  })

  it('coming back to the window asks the host to read the installed versions again', async () => {
    const platform = new MockPlatform()
    platform.setInstalledVersions({ claude: '2.1.291' })
    useStore.setState({ platform, appFocused: false, agentVersions: null })
    useStore.getState().setAppFocused(true)
    await vi.waitFor(() => expect(useStore.getState().agentVersions?.installed.claude).toBe('2.1.291'))
  })

  it('an older host that does not know the call leaves the reading, the sleep policy and the waiting requests as they were, and nothing throws', async () => {
    const platform = new MockPlatform()
    const unknown = () => Promise.reject(new Error('Unknown method'))
    platform.agents.versions = unknown
    platform.agents.sleepPolicy = unknown
    platform.requests.list = unknown
    useStore.setState({ platform, agentVersions: null, sleepPolicy: null, hostRequests: [] })
    await expect(useStore.getState().checkAgentVersions(true)).resolves.toBeUndefined()
    await expect(useStore.getState().loadSleepPolicy()).resolves.toBeUndefined()
    await expect(useStore.getState().refreshHostRequests()).resolves.toBeUndefined()
    expect(useStore.getState()).toMatchObject({ agentVersions: null, sleepPolicy: null, hostRequests: [] })
  })

  it('a program’s request waits for the person without being a row of the Inbox (#3650)', async () => {
    const platform = new MockPlatform()
    platform.raiseHostRequest('Delete it?')
    useStore.setState({ platform })
    await useStore.getState().refreshHostRequests()
    expect(inboxCounts(useStore.getState()).total).toBe(0)
    expect(numberOnIcon(useStore.getState())).toBe(1)
  })

  it('a request heard while the list is read takes neither itself nor the others off it', async () => {
    const platform = new MockPlatform()
    platform.raiseHostRequest('Missed?')
    useStore.setState({ platform })
    const now = platform.requests.list
    vi.spyOn(platform.requests, 'list').mockImplementationOnce(async () => {
      const before = await now()
      platform.events.subscribe((e) => useStore.getState().dispatchEvent(e))
      platform.raiseHostRequest('Heard?')
      return before
    })
    await useStore.getState().refreshHostRequests()
    expect(useStore.getState().hostRequests.map((r) => r.question)).toEqual(['Missed?', 'Heard?'])
  })

  it('a second answer to a program’s request while the first is under way sends nothing, and one that failed can be given again', async () => {
    const platform = new MockPlatform()
    const requestId = platform.raiseHostRequest('Delete it?')
    let fail = (_: Error): void => {}
    const answer = vi.spyOn(platform.requests, 'answer').mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
    useStore.setState({ platform })
    const first = useStore.getState().answerHostRequest(requestId, 'allow')
    await useStore.getState().answerHostRequest(requestId, 'deny')
    expect(answer).toHaveBeenCalledTimes(1)
    fail(new Error('gone'))
    await first
    await useStore.getState().answerHostRequest(requestId, 'deny')
    expect(platform.hostRequestAnswers).toEqual([{ requestId, decision: 'deny' }])
  })

  it('the header action’s line says how many moved and how many were busy', () => {
    expect(appliedVersionsText(2, 0)).toBe('Restarted 2 sessions on the installed version')
    expect(appliedVersionsText(1, 1)).toBe('Restarted 1 session on the installed version; 1 keeps its version for now')
    expect(appliedVersionsText(0, 2)).toBe('No session moved: 2 sessions keep their version for now')
    expect(appliedVersionsText(0, 0)).toBe('Every session already runs the installed version')
  })
})

describe('MCP server suggestions', () => {
  it('the card appears when the host saves the proposal after the tool_call arrived (#703)', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('mcp-s1', sessionInfo('mcp-s1'))
    await useStore.getState().attach(mock)

    mock.emit({
      type: 'tool_call', sessionId: 'mcp-s1', callId: 'c1',
      summary: { tool: 'mcp__centralu__propose_mcp_server', title: 'playwright', paths: [] },
    } as NormalizedEvent)
    await Promise.resolve()
    expect(useStore.getState().mcpProposals).toEqual([])
    mock.saveProposal({ mcp: { name: 'playwright', command: 'npx', args: ['-y', '@playwright/mcp'], why: 'browser' } })

    await vi.waitFor(() => {
      expect(useStore.getState().mcpProposals).toEqual([
        { name: 'playwright', command: 'npx', args: ['-y', '@playwright/mcp'], why: 'browser', at: expect.any(Number) },
      ])
    })
  })

  it('a tool_call alone does not read the lists: the host broadcast is the signal', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('mcp-s2', sessionInfo('mcp-s2'))
    await useStore.getState().attach(mock)
    const read = vi.spyOn(mock.agents, 'mcpProposals')

    for (const tool of ['mcp__centralu__propose_mcp_server', 'mcp__centralu__propose_skill', 'centralu_run']) {
      mock.emit({
        type: 'tool_call', sessionId: 'mcp-s2', callId: tool,
        summary: { tool, title: tool, paths: [] },
      } as NormalizedEvent)
    }
    await Promise.resolve()
    expect(read).not.toHaveBeenCalled()
  })

  it('the tool_result of a proposal call re-reads both lists, for a host that does not broadcast', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('mcp-s3', sessionInfo('mcp-s3'))
    await useStore.getState().attach(mock)
    mock.heldSessions.set('mcp-s3b', sessionInfo('mcp-s3b'))
    const call = (tool: string, callId: string, sessionId = 'mcp-s3') =>
      mock.emit({ type: 'tool_call', sessionId, callId, summary: { tool, title: tool, paths: [] } } as NormalizedEvent)
    const result = (callId: string, sessionId = 'mcp-s3') => mock.emit({ type: 'tool_result', sessionId, callId, ok: true, summary: '' } as NormalizedEvent)
    const read = vi.spyOn(mock.agents, 'mcpProposals')

    call('Bash', 'other')
    result('other')
    await Promise.resolve()
    expect(read).not.toHaveBeenCalled()

    call('centralu_run', 'same-id')
    result('same-id', 'mcp-s3b')
    await Promise.resolve()
    expect(read).not.toHaveBeenCalled()
    result('same-id')
    await vi.waitFor(() => expect(read).toHaveBeenCalled())
    read.mockClear()

    call('centralu_run', 'run-1')
    mock.mcpProposalList.push({ name: 'playwright', command: 'npx', args: [] })
    mock.skillProposalList.push({ name: 'weekly-report', content: 'a summary every Friday' })
    expect(useStore.getState().mcpProposals).toEqual([])
    result('run-1')
    await vi.waitFor(() => {
      expect(useStore.getState().mcpProposals.map((p) => p.name)).toEqual(['playwright'])
      expect(useStore.getState().skillProposals.map((p) => p.name)).toEqual(['weekly-report'])
    })
  })

  it('a reconnect re-reads both lists: a broadcast lost in the gap leaves no stale card or count', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    mock.saveProposal({ mcp: { name: 'playwright', command: 'npx', args: [] } })
    await vi.waitFor(() => expect(useStore.getState().mcpProposals).toHaveLength(1))
    expect(inboxCounts(useStore.getState()).total).toBe(1)

    mock.mcpProposalList.splice(0)
    mock.skillProposalList.push({ name: 'weekly-report', content: 'a summary every Friday' })
    expect(useStore.getState().mcpProposals).toHaveLength(1)

    await useStore.getState().recoverAfterReconnect(true)

    await vi.waitFor(() => {
      expect(useStore.getState().mcpProposals).toEqual([])
      expect(useStore.getState().skillProposals.map((p) => p.name)).toEqual(['weekly-report'])
      expect(computeInbox(useStore.getState()).map((i) => i.proposal?.name)).toEqual(['weekly-report'])
    })
    expect(inboxCounts(useStore.getState()).total).toBe(1)
  })

  it('one broadcast re-reads both lists, whichever tool or command made the change', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    mock.mcpProposalList.push({ name: 'playwright', command: 'npx', args: [] })
    mock.skillProposalList.push({ name: 'weekly-report', content: 'a summary every Friday' })

    mock.emit({ type: 'assistant_proposals_changed' })

    await vi.waitFor(() => {
      expect(useStore.getState().mcpProposals.map((p) => p.name)).toEqual(['playwright'])
      expect(useStore.getState().skillProposals.map((p) => p.name)).toEqual(['weekly-report'])
    })
  })

  it('a proposal answered elsewhere (another window) leaves the list without a reload', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    mock.saveProposal({ mcp: { name: 'playwright', command: 'npx', args: [] } })
    await vi.waitFor(() => expect(useStore.getState().mcpProposals).toHaveLength(1))

    mock.mcpProposalList.splice(0)
    mock.emit({ type: 'assistant_proposals_changed' })

    await vi.waitFor(() => expect(useStore.getState().mcpProposals).toEqual([]))
  })

  it('clicking approve is passed to the host and empties the list', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    mock.mcpProposalList.push({ name: 'playwright', command: 'npx', args: [] })
    await useStore.getState().refreshMcpProposals()

    await useStore.getState().resolveProposal({ kind: 'mcp', name: 'playwright' }, true)

    expect(mock.mcpApproved).toContain('playwright')
    expect(useStore.getState().mcpProposals).toEqual([])
    expect(useStore.getState().toast).toBe('Installed playwright')
  })

  it('a second press while the install runs asks for nothing more, and the card takes a press again once it failed', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    mock.mcpProposalList.push({ name: 'playwright', command: 'npx', args: [] })
    await useStore.getState().refreshMcpProposals()
    let fail = (_: Error) => {}
    const install = vi.spyOn(mock.agents, 'resolveMcpProposal').mockImplementationOnce(() => new Promise((_, no) => (fail = no)))
    const playwright = { kind: 'mcp', name: 'playwright' } as const

    const first = useStore.getState().resolveProposal(playwright, true)
    await useStore.getState().resolveProposal(playwright, false)
    expect(install).toHaveBeenCalledTimes(1)

    fail(new Error('npx is not there'))
    await first
    expect(useStore.getState().toast).toBe('Could not resolve the proposal: npx is not there')
    await useStore.getState().resolveProposal(playwright, true)
    expect(mock.mcpApproved).toEqual(['playwright'])
    expect(useStore.getState().approvalsInFlight).toEqual({})
  })
})

describe('skill suggestions', () => {
  it('the card appears when the host saves the proposal after the tool_call, and approving leads to a save', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('sk-s1', sessionInfo('sk-s1'))
    await useStore.getState().attach(mock)

    mock.emit({
      type: 'tool_call', sessionId: 'sk-s1', callId: 'c1',
      summary: { tool: 'mcp__centralu__propose_skill', title: 'weekly-report', paths: [] },
    } as NormalizedEvent)
    await Promise.resolve()
    mock.saveProposal({ skill: { name: 'weekly-report', content: 'a summary every Friday', why: 'a recurring request' } })
    await vi.waitFor(() => {
      expect(useStore.getState().skillProposals).toEqual([
        { name: 'weekly-report', content: 'a summary every Friday', why: 'a recurring request', at: expect.any(Number) },
      ])
    })

    await useStore.getState().resolveProposal({ kind: 'skill', name: 'weekly-report' }, true)
    expect(mock.skillList).toEqual([{ name: 'weekly-report', content: 'a summary every Friday' }])
    expect(useStore.getState().skillProposals).toEqual([])
    expect(useStore.getState().toast).toMatch(/Skill saved/)
  })
})

describe('pending proposals wait on the person', () => {
  it('count and list with the approvals, and a jump lands on the Assistant screen', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('pw-s1', sessionInfo('pw-s1'))
    await useStore.getState().attach(mock)
    expect(computeInbox(useStore.getState())).toEqual([])

    mock.saveProposal({ mcp: { name: 'playwright', command: 'npx', args: [] } })
    mock.saveProposal({ skill: { name: 'weekly-report', content: 'a summary every Friday' } })
    await vi.waitFor(() => expect(computeInbox(useStore.getState())).toHaveLength(2))

    const items = computeInbox(useStore.getState())
    expect(items.map((i) => [i.state, i.proposal?.name]).sort()).toEqual([
      ['waiting_approval', 'playwright'],
      ['waiting_approval', 'weekly-report'],
    ])
    expect(inboxCounts(useStore.getState())).toEqual({ total: 2, answers: 2, stops: 0 })

    await useStore.getState().openWaiting(items[0]!.id)
    await vi.waitFor(() => expect(useStore.getState().view).toBe('assistant'))
  })

  it('leave the list when answered', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    mock.saveProposal({ mcp: { name: 'playwright', command: 'npx', args: [] } })
    await vi.waitFor(() => expect(computeInbox(useStore.getState())).toHaveLength(1))

    await useStore.getState().resolveProposal({ kind: 'mcp', name: 'playwright' }, false)

    expect(computeInbox(useStore.getState())).toEqual([])
    expect(inboxCounts(useStore.getState()).total).toBe(0)
  })
})

describe('the settings-change toast (#164)', () => {
  it.each([
    ['after_turn', 'Effort: high (applies when this turn ends)'],
    ['restarted', 'Effort: high (agent restarted)'],
    ['saved', 'Effort: high (from next turn)'],
  ] as const)('%s → %s', async (applied, toast) => {
    const platform = new MockPlatform()
    const s = await platform.agents.createSession({ projectId: 'p1', cwd: '/tmp/p1', tool: 'claude' })
    vi.spyOn(platform.agents, 'updateSettings').mockResolvedValue({ ...s, effort: 'high', applied })
    useStore.setState({ platform, sessions: { [s.id]: { ...s } as never } })

    await useStore.getState().updateSessionSettings(s.id, { effort: 'high' })
    expect(useStore.getState().toast).toBe(toast)
  })
})

describe('an answered approval', () => {
  it.each([[true, 1], [false, 0]])('reads the project git again only when the host used the answer (used: %s) (#3349)', async (used, refreshes) => {
    const platform = new MockPlatform()
    const s = await platform.agents.createSession({ projectId: 'p1', cwd: '/tmp/p1', tool: 'claude' })
    vi.spyOn(platform.agents, 'respondApproval').mockResolvedValue({ ok: true, used })
    const refreshProjectGit = vi.fn()
    const detail = { kind: 'file_edit', path: '/x/a.ts', diffPreview: '', multi: false }
    useStore.setState({ platform, toast: null, refreshProjectGit, sessions: { [s.id]: { ...s, pendingApproval: { requestId: 'r1', detail } } as never } })
    await useStore.getState().respondApproval(s.id, 'r1', 'allow')
    expect(refreshProjectGit).toHaveBeenCalledTimes(refreshes)
    expect(useStore.getState().toast).toBeNull()
  })
})

describe('resets, notices and switches the tool made (#304)', () => {
  const HOOK =
    'UserPromptSubmit operation blocked by hook:\n[node block-hook.mjs]: Prompts containing BLOCKME are not allowed here.'

  it('a reset and a notice each stand as one line, and the reset empties the context gauge', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('n-1', sessionInfo('n-1'))
    await useStore.getState().attach(mock)

    mock.emit({ type: 'context_update', sessionId: 'n-1', used: 15967, window: 200000, exactness: 'exact' })
    mock.emit({ type: 'conversation_reset', sessionId: 'n-1', trigger: 'clear' })
    mock.emit({ type: 'notice', sessionId: 'n-1', level: 'warning', text: HOOK })

    const marks = (useStore.getState().chat['n-1'] ?? []).filter((i) => i.kind === 'mark').map((i) => (i as { text: string }).text)
    expect(marks).toEqual(['Conversation cleared — the agent remembers nothing above this line', HOOK])
    expect(useStore.getState().sessions['n-1']?.context).toBeNull()
  })

  it('the same lines come back after reopening — both are stored as markers', () => {
    const items = messagesToChat([
      { sessionId: 'n-2', seq: 3, role: 'system', kind: 'marker', ts: 1, payload: { type: 'conversation_reset', sessionId: 'n-2', trigger: 'clear' } },
      { sessionId: 'n-2', seq: 4, role: 'system', kind: 'marker', ts: 2, payload: { type: 'conversation_reset', sessionId: 'n-2', trigger: 'plan_exit' } },
      { sessionId: 'n-2', seq: 5, role: 'system', kind: 'marker', ts: 3, payload: { type: 'notice', sessionId: 'n-2', level: 'warning', text: HOOK } },
    ])
    expect(items.map((i) => (i as { text: string }).text)).toEqual([
      'Conversation cleared — the agent remembers nothing above this line',
      'The agent started a new conversation here — it remembers nothing above this line',
      HOOK,
    ])
  })

  it("a line's kind comes from its event, live and restored alike, never from its words (#2338)", async () => {
    const events: NormalizedEvent[] = [
      { type: 'compaction', sessionId: 'n-6', failed: false },
      { type: 'compaction', sessionId: 'n-6', failed: true, reason: 'the tool timed out' },
      { type: 'handoff', sessionId: 'n-6', from: 'Earlier', note: 'n' },
      { type: 'conversation_reset', sessionId: 'n-6', trigger: 'clear' },
      { type: 'notice', sessionId: 'n-6', level: 'warning', text: 'The agent could not finish this turn' },
      { type: 'error', sessionId: 'n-6', error: { code: 'internal', message: 'compacted', retryable: false } },
    ]
    const kinds = ['compaction', 'failed', 'reset', 'notice', 'failed']
    const mock = new MockPlatform()
    mock.heldSessions.set('n-6', sessionInfo('n-6'))
    await useStore.getState().attach(mock)
    events.forEach((e) => mock.emit(e))
    const live = (useStore.getState().chat['n-6'] ?? []).filter((i) => i.kind === 'mark')
    expect(live.map((i) => i.mark)).toEqual(kinds)
    const restored = messagesToChat(events.map((payload, k) => ({ sessionId: 'n-6', seq: k + 1, role: 'system', kind: 'marker', ts: k, payload })))
    expect(restored.map((i) => (i.kind === 'mark' ? i.mark : i.kind))).toEqual(kinds)
  })

  it('a marker kind this build does not know is left out, not drawn as a compaction', () => {
    const items = messagesToChat([
      { sessionId: 'n-4', seq: 1, role: 'system', kind: 'marker', ts: 1, payload: { type: 'from_a_newer_host', text: 'x' } },
      { sessionId: 'n-4', seq: 2, role: 'system', kind: 'marker', ts: 2, payload: { type: 'compaction', failed: false } },
      { sessionId: 'n-4', seq: 3, role: 'system', kind: 'marker', ts: 3, payload: { type: 7, text: 'x' } },
    ])
    expect(items.map((i) => (i as { text: string }).text)).toEqual(['Earlier messages were compacted here'])
  })

  it('a readable notice (#342) leads with who, what kind and whose it is, live and restored alike', async () => {
    const CONFIG =
      'Codex is ignoring 2 unrecognized configuration settings. Check for typos or deprecated settings.\n' +
      '  user (~/.codex/config.toml): `a.b` is ignored.\n  user (~/.codex/config.toml): `c` is ignored.'
    const notice = {
      type: 'notice' as const,
      sessionId: 'n-5',
      level: 'warning' as const,
      text: CONFIG,
      oncePerSession: true,
      from: 'Codex',
      label: 'config warning',
      audience: 'you' as const,
      summary: 'Codex ignored 2 settings in `~/.codex/config.toml`',
      items: ['a.b', 'c'],
      hint: 'Codex already runs without them; removing them from the file only silences this notice.',
    }
    const expected = {
      text: 'Codex · config warning · for you: Codex ignored 2 settings in `~/.codex/config.toml`',
      notice: {
        head: 'Codex · config warning',
        from: 'Codex',
        audience: 'you',
        summary: 'Codex ignored 2 settings in `~/.codex/config.toml`',
        original: CONFIG,
        items: ['a.b', 'c'],
        hint: 'Codex already runs without them; removing them from the file only silences this notice.',
      },
    }
    const mock = new MockPlatform()
    mock.heldSessions.set('n-5', sessionInfo('n-5'))
    await useStore.getState().attach(mock)
    mock.emit(notice)
    const live = (useStore.getState().chat['n-5'] ?? []).filter((i) => i.kind === 'mark')
    expect(live).toMatchObject([expected])

    const restored = messagesToChat([{ sessionId: 'n-5', seq: 1, role: 'system', kind: 'marker', ts: 1, payload: notice }])
    expect(restored).toMatchObject([expected])
  })

  it("an unknown readable notice keeps the tool's text as its line, and one from before #342 reads as before", () => {
    const items = messagesToChat([
      {
        sessionId: 'n-6', seq: 1, role: 'system', kind: 'marker', ts: 1,
        payload: { type: 'notice', sessionId: 'n-6', level: 'warning', text: 'Exceeded skills context budget.', from: 'Codex', label: 'warning' },
      },
      {
        sessionId: 'n-6', seq: 2, role: 'system', kind: 'marker', ts: 2,
        payload: { type: 'notice', sessionId: 'n-6', level: 'warning', text: 'Full-history hydration is deprecated.', from: 'Codex', label: 'deprecation', audience: 'centralu' },
      },
      { sessionId: 'n-6', seq: 3, role: 'system', kind: 'marker', ts: 3, payload: { type: 'notice', sessionId: 'n-6', level: 'warning', text: HOOK } },
      {
        sessionId: 'n-6', seq: 4, role: 'system', kind: 'marker', ts: 4,
        payload: { type: 'notice', sessionId: 'n-6', level: 'info', text: 'Centralu sent the agent its next step after the compaction', from: 'Centralu', label: 'next step after compaction', audience: 'centralu' },
      },
    ])
    expect(items.map((i) => (i as { text: string }).text)).toEqual([
      'Codex · warning: Exceeded skills context budget.',
      'Codex · deprecation · for Centralu: Full-history hydration is deprecated.',
      HOOK,
      'Centralu · next step after compaction: Centralu sent the agent its next step after the compaction',
    ])
    expect(items[0]).toMatchObject({ notice: { head: 'Codex · warning', from: 'Codex' } })
    expect((items[0] as { notice?: { original?: string } }).notice?.original).toBeUndefined()
    expect((items[2] as { notice?: unknown }).notice).toBeUndefined()
  })

  it("a mail line is drawn as the mail capsule with no head, and one stored before #2332 loses only its leading ✉", () => {
    const items = messagesToChat([
      { sessionId: 'n-7', seq: 1, role: 'system', kind: 'marker', ts: 1, payload: { type: 'notice', sessionId: 'n-7', level: 'info', from: 'Centralu', label: 'mail', text: '2 messages from a session of your project and Centralu', mail: [{ threadId: 't1', messageId: 'm1' }] } },
      { sessionId: 'n-7', seq: 2, role: 'system', kind: 'marker', ts: 2, payload: { type: 'notice', sessionId: 'n-7', level: 'info', from: 'Centralu', label: 'mail', text: '✉ 1 message, from Centralu' } },
    ])
    expect(items).toMatchObject([
      { text: '2 messages from a session of your project and Centralu', notice: { head: '', body: '2 messages from a session of your project and Centralu', mail: true, delivered: [{ threadId: 't1', messageId: 'm1' }] } },
      { text: '1 message, from Centralu', notice: { head: '', body: '1 message, from Centralu', mail: true } },
    ])
    expect((items[1] as { notice?: { delivered?: unknown } }).notice?.delivered).toBeUndefined()
  })

  it('a model switch the tool made updates the model shown without a toast; the Assistant still raises one', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('n-3', sessionInfo('n-3', { model: 'opus' }))
    await useStore.getState().attach(mock)
    useStore.setState({ toast: null })

    mock.emit({ type: 'settings_changed', sessionId: 'n-3', model: 'claude-sonnet-4-6', effort: null, verbosity: null, serviceTier: null, by: 'tool' })
    expect(useStore.getState().sessions['n-3']?.model).toBe('claude-sonnet-4-6')
    expect(useStore.getState().toast).toBeNull()

    mock.emit({ type: 'settings_changed', sessionId: 'n-3', model: 'haiku', effort: null, verbosity: null, serviceTier: null })
    expect(useStore.getState().toast).toMatch(/Assistant changed/)
  })

  it('a change a session above it made names that session; one this window does not list is "A session" (#2749)', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('n-5', sessionInfo('n-5', { model: 'opus' }))
    mock.heldSessions.set('n-6', sessionInfo('n-6', { name: 'Release lead' }))
    await useStore.getState().attach(mock)
    useStore.setState({ toast: null })

    mock.emit({ type: 'settings_changed', sessionId: 'n-5', model: 'haiku', effort: null, verbosity: null, serviceTier: null, bySession: 'n-6' })
    expect(useStore.getState().toast).toMatch(/^Release lead changed .*: model haiku$/)

    mock.emit({ type: 'settings_changed', sessionId: 'n-5', model: 'sonnet', effort: null, verbosity: null, serviceTier: null, bySession: 'gone-1' })
    expect(useStore.getState().toast).toMatch(/^A session changed .*: model sonnet$/)
  })

  it('a settings change another client made shows the new model and permission preset, without the Assistant toast (#659)', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('n-4', sessionInfo('n-4', { model: 'fable' }))
    await useStore.getState().attach(mock)
    useStore.setState({ toast: null })

    await mock.agents.updateSettings({ sessionId: 'n-4', model: 'opus' })

    expect(useStore.getState().sessions['n-4']).toMatchObject({ model: 'opus' })
    expect(useStore.getState().toast).toBeNull()
  })

  it('a settings change that lands back on the value a pending list was asked with is kept over the list (#642, #659)', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('n-5', sessionInfo('n-5', { model: 'fable' }))
    await useStore.getState().attach(mock)
    mock.setConnectionState('disconnected')
    const list = holdList(mock)
    const recovery = useStore.getState().recoverAfterReconnect(true)
    await list.asked
    const set = (model: string) =>
      mock.emit({ type: 'settings_changed', sessionId: 'n-5', model, effort: null, verbosity: null, serviceTier: null, person: true })
    set('opus')
    set('fable')
    list.release()
    await recovery
    expect(useStore.getState().sessions['n-5']).toMatchObject({ model: 'fable' })
  })
})

describe('the grid gives a composer the keyboard only to a person who came to reply (#2792)', () => {
  const onGrid = () => {
    useStore.setState({
      sessions: { g1: sessionInfo('g1') as never, g2: sessionInfo('g2') as never },
      gridPanels: [
        { kind: 'session', sessionId: 'g1' },
        { kind: 'session', sessionId: 'g2' },
      ],
      view: 'grid',
    })
  }

  it('a waiting session opened onto its grid panel asks its composer to take the keyboard', () => {
    onGrid()
    useStore.getState().openWaiting('g2', { preferGrid: true })
    expect(useStore.getState().view).toBe('grid')
    expect(useStore.getState().composerFocusFor).toEqual({ sessionId: 'g2' })
  })
})

describe('a session focus leaves is cut to its window only when no screen shows it (#2882)', () => {
  const rows = (id: string) =>
    messagesToChat(Array.from({ length: 120 }, (_, i) => ({ sessionId: id, seq: i + 1, role: 'user' as const, kind: 'text' as const, payload: { text: `row ${i}` }, ts: i })))
  const twoPanels = () =>
    useStore.setState({
      sessions: { g1: sessionInfo('g1') as never, g2: sessionInfo('g2') as never },
      gridPanels: [
        { kind: 'session', sessionId: 'g1' },
        { kind: 'session', sessionId: 'g2' },
      ],
      view: 'grid',
      focusedSessionId: 'g1',
      chat: { g1: rows('g1') },
    })

  it('moving focus to another grid panel keeps the panel left whole, and leaving it for the focus view then cuts it', () => {
    twoPanels()
    useStore.getState().focusSession('g2', { preferGrid: true })
    expect(useStore.getState().chat.g1).toHaveLength(120)
    useStore.setState({ view: 'focus', focusedSessionId: 'g1' })
    useStore.getState().focusSession('g2')
    expect(useStore.getState().chat.g1).toHaveLength(50)
  })
})
