import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isAway } from '@cc/core'
import { pausedOnBackground, RpcMethods, SessionState, type MachineInfo, type NormalizedEvent } from '@cc/protocol'
import { MockPlatform } from '@cc/platform/mock'
import { answerGuard } from '../features/approval/answerGuard.js'
import { PENDING_EVENTS_MAX, PENDING_EVENTS_MAX_AGE_MS, useStore } from './store.js'
import { computeInbox } from './inbox.js'
import { resyncsOf } from './machines.js'
import { readProjectGit } from './projects.js'
import { askAgain, RETRY_MS } from './retry.js'
import { sessionFromInfo } from './sessionList.js'
import { appInfo, delta, holdList, line, resetStore, sessionInfo, trustedProject } from './store.test-helpers.js'

beforeEach(resetStore)

describe('events arriving before session registration (U2)', () => {
  it('when attach registers the list, events held in the pen are replayed — a session that was already running before the app was opened', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('u2-s1', sessionInfo('u2-s1'))

    useStore.getState().dispatchEvent(delta('u2-s1', 'output that arrived first'))
    expect(useStore.getState().chat['u2-s1']).toBeUndefined()

    await useStore.getState().attach(mock)

    const chat = useStore.getState().chat['u2-s1']
    expect(chat).toHaveLength(1)
    expect(chat![0]).toMatchObject({ kind: 'assistant', text: 'output that arrived first' })
  })

  it('overlapping with the createSession path still applies it only once (cleared from the pen before replay)', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('u2-s2', sessionInfo('u2-s2'))
    useStore.getState().dispatchEvent(delta('u2-s2', 'once'))

    await useStore.getState().attach(mock)
    const p = await trustedProject(useStore,'/tmp/u2')
    await useStore.getState().createSession(p.id)

    expect(useStore.getState().chat['u2-s2']!.filter((i) => i.kind === 'assistant')).toHaveLength(1)
  })
})

describe('the first screen (#3188)', () => {
  const git = { branch: 'main', changedFiles: 3, isRepo: true }
  async function withProject() {
    const mock = new MockPlatform()
    const { id } = await trustedProject(mock, '/tmp/first')
    return { mock, id }
  }

  async function firstReadingFails(mock: MockPlatform) {
    void useStore.getState().attach(mock)
    await new Promise((done) => setTimeout(done, 0))
    expect(useStore.getState().workspaceReady).toBe(false)
  }

  it('shows the projects, the sessions and the names of the tools while no tool and no git has answered', async () => {
    const { mock, id } = await withProject()
    mock.heldSessions.set('first-s1', sessionInfo('first-s1'))
    vi.spyOn(mock.agents, 'detect').mockReturnValue(new Promise(() => {}))
    let answer!: (p: never) => void
    const gitAsked = vi.spyOn(mock.projects, 'gitStatus').mockReturnValue(new Promise((r) => (answer = r)))
    const history = vi.spyOn(mock.messages, 'load')
    mock.workspaceSnapshot = { focusedSessionId: 'first-s1' }
    await useStore.getState().attach(mock)
    expect(useStore.getState().focusedSessionId).toBe('first-s1')
    expect(history.mock.invocationCallOrder[0]).toBeLessThan(gitAsked.mock.invocationCallOrder[0]!)
    expect(useStore.getState().tools.map((t) => t.label)).toEqual(['Claude Code', 'Codex'])
    expect(useStore.getState().projects[id]).toMatchObject({ git: null, gitUnread: true })

    answer({ ...useStore.getState().projects[id], git, gitUnread: undefined } as never)
    await vi.waitFor(() => expect(useStore.getState().projects[id]!.git).toEqual(git))
    expect(useStore.getState().projects[id]).not.toHaveProperty('gitUnread')
  })

  it.each([{ view: 'assistant' }, { view: 'focus', focusedSessionId: 'first-gone' }])(
    'leaves open a session pressed as soon as its row is there, with the layout %o answered last',
    async (left) => {
      const { mock, id } = await withProject()
      mock.heldSessions.set('first-s1', sessionInfo('first-s1', { projectId: id }))
      mock.workspace.load = () => new Promise((r) => setTimeout(() => r(left), 0))
      const pressed = new Promise<void>((done) => {
        const off = useStore.subscribe((s) => {
          if (!s.sessions['first-s1']) return
          off()
          setTimeout(() => {
            useStore.getState().focusSession('first-s1')
            done()
          }, 0)
        })
      })
      await Promise.all([useStore.getState().attach(mock), pressed])
      expect(useStore.getState()).toMatchObject({ view: 'focus', focusedSessionId: 'first-s1', workspaceReady: true })
    },
  )

  async function openedWhileLoading(snap: object, open: () => void) {
    const mock = new MockPlatform()
    mock.heldSessions.set('first-s1', sessionInfo('first-s1'))
    mock.externalAppList = [appInfo('slider')]
    mock.workspaceSnapshot = { ...snap, sidebarHidden: true }
    const list = holdList(mock)
    const attaching = useStore.getState().attach(mock)
    await list.asked
    open()
    list.release()
    await attaching
    return mock
  }

  it.each([
    { left: 'a session', snap: { view: 'focus', focusedSessionId: 'first-s1' } },
    { left: 'a session that is gone', snap: { view: 'focus', focusedSessionId: 'first-gone' } },
    { left: 'the grid', snap: { view: 'grid', focusedSessionId: 'first-s1' } },
    { left: 'the Assistant', snap: { view: 'assistant' } },
    { left: 'a mini app', snap: { view: 'app', focusedApp: { projectId: 'p1', appId: 'slider' } } },
  ])('keeps the reports opened while the lists were on their way, not $left of last time, with the rest of the layout (#3248)', async ({ snap }) => {
    const mock = await openedWhileLoading(snap, () => useStore.getState().openReport(null))
    expect(useStore.getState()).toMatchObject({
      view: 'report', focusedSessionId: null, pinnedViews: [], sidebarHidden: true, nav: { entries: [{ kind: 'report', id: null }], index: 0 },
    })
    await vi.waitFor(() => expect(mock.workspaceSnapshot).toMatchObject({ view: 'report', sidebarHidden: true }))
  })

  it('puts the screen of last time back under the settings opened meanwhile (#3248)', async () => {
    await openedWhileLoading({ view: 'grid' }, () => useStore.getState().toggleSettings(true))
    expect(useStore.getState()).toMatchObject({ view: 'grid', settingsOpen: true, sidebarHidden: true })
    useStore.getState().toggleSettings(false)
  })

  it('takes a git state that could not be read for unknown, and the next answer in its place', async () => {
    const { mock, id } = await withProject()
    const asked = vi.spyOn(mock.projects, 'gitStatus').mockRejectedValue(new Error('RPC timed out'))
    await useStore.getState().attach(mock)
    await vi.waitFor(() => expect(useStore.getState().projects[id]!.git).toMatchObject({ unknown: true }))
    expect(useStore.getState().projects[id]).not.toHaveProperty('gitUnread')

    asked.mockRestore()
    const [listed] = await mock.projects.list()
    vi.spyOn(mock.projects, 'list').mockResolvedValue([{ ...listed!, git }])
    await useStore.getState().refreshProjects()
    expect(useStore.getState().projects[id]!.git).toEqual(git)
  })

  it('keeps the newer of two git answers when the first question is answered last, unless the newer could not say', async () => {
    const { mock, id } = await withProject()
    await useStore.getState().attach(mock)
    const shownAfter = async (newer: object, older: object) => {
      const answers: ((p: never) => void)[] = []
      vi.spyOn(mock.projects, 'gitStatus').mockImplementation(() => new Promise((r) => void answers.push(r)))
      const [first, second] = [1, 2].map(() => readProjectGit(id, useStore.setState, useStore.getState))
      answers[1]!({ git: newer } as never)
      await second
      answers[0]!({ git: older } as never)
      await first
      return useStore.getState().projects[id]!.git
    }
    expect(await shownAfter(git, { ...git, branch: 'older' })).toEqual(git)
    expect(await shownAfter({ ...git, branch: '', unknown: true }, { ...git, branch: 'slow' })).toMatchObject({ branch: 'slow' })
  })

  it('is ready on a host that answers only what starts no program, its login shell not having answered yet', async () => {
    const { mock } = await withProject()
    const answered = ['projects.list', 'sessions.list', 'grid.get', 'agents.known', 'prefs.get', 'apps.list', 'themes.list', 'machines.list', 'workspace.load']
    const calls = mock as unknown as Record<string, Record<string, () => Promise<unknown>> | undefined>
    for (const method of Object.keys(RpcMethods).filter((m) => !answered.includes(m))) {
      const [area, name] = method.split('.') as [string, string]
      const api = calls[area]
      if (typeof api?.[name] === 'function') vi.spyOn(api, name).mockReturnValue(new Promise(() => {}))
    }
    const listed = vi.spyOn(mock.projects, 'list')
    await useStore.getState().attach(mock)
    expect(useStore.getState()).toMatchObject({ workspaceReady: true, connection: 'connected', toast: null })
    expect(listed.mock.calls).toEqual([[{ withoutGit: true }]])
  })

  it('asks nothing twice when its first connection opens while it reads, and asks again after a later drop', async () => {
    const { mock } = await withProject()
    const listed = vi.spyOn(mock.projects, 'list')
    const sessions = vi.spyOn(mock.sessions, 'list')
    mock.workspace.load = async () => {
      mock.setConnectionState('connected')
      return {}
    }
    mock.setConnectionState('connecting')
    useStore.setState({ connection: 'connecting', workspaceReady: false })
    await useStore.getState().attach(mock)
    expect(useStore.getState()).toMatchObject({ workspaceReady: true, connection: 'connected' })
    expect([listed.mock.calls, sessions.mock.calls.length]).toEqual([[[{ withoutGit: true }]], 1])

    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(sessions).toHaveBeenCalledTimes(2))
    const withGit: Parameters<typeof mock.projects.list> = []
    expect(listed.mock.calls).toEqual([[{ withoutGit: true }], withGit])
  })

  it('shows its first screen on the next connection when the first one broke off before the lists were read (#3260)', async () => {
    const { mock } = await withProject()
    useStore.setState({ connection: 'connecting', workspaceReady: false })
    vi.spyOn(mock.sessions, 'list').mockRejectedValueOnce(new Error('Connection lost'))
    await firstReadingFails(mock)
    mock.heldSessions.set('first-s2', sessionInfo('first-s2'))
    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(useStore.getState().workspaceReady).toBe(true))
    expect(useStore.getState().sessions['first-s2']).toBeDefined()
  })

  it('keeps the reports opened before the first reading broke off, once the lists are read again (#3260)', async () => {
    const { mock } = await withProject()
    mock.workspaceSnapshot = { view: 'grid' }
    vi.spyOn(mock.sessions, 'list').mockRejectedValueOnce(new Error('Connection lost'))
    vi.spyOn(mock.reports, 'list').mockRejectedValueOnce(new Error('Connection lost'))
    useStore.setState({ connection: 'connecting', workspaceReady: false })
    const failed = firstReadingFails(mock)
    useStore.getState().openReport(null)
    await failed
    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(useStore.getState().workspaceReady).toBe(true))
    expect(useStore.getState().view).toBe('report')
    await vi.waitFor(() => expect(useStore.getState()).toMatchObject({ reportsTrouble: null, reports: expect.any(Array) }))
  })

  it.each(['agents', 'sessions', 'prefs', 'workspace'] as const)('reads its first screen once more on a new host when the old one ended while it asked for the %s (#3260)', async (left) => {
    const { mock } = await withProject()
    const detect = vi.spyOn(mock.agents, 'detect')
    const listed = vi.spyOn(mock.projects, 'list')
    const breaksOff = async () => {
      mock.setConnectionState('disconnected')
      throw Object.assign(new Error('Connection lost'), { code: 'connection_lost' })
    }
    if (left === 'agents') vi.spyOn(mock.agents, 'known').mockImplementationOnce(breaksOff)
    else if (left === 'sessions') vi.spyOn(mock.sessions, 'list').mockImplementationOnce(breaksOff)
    else if (left === 'prefs') vi.spyOn(mock.prefs, 'get').mockImplementationOnce(breaksOff)
    else {
      vi.spyOn(mock.prefs, 'get').mockResolvedValue(useStore.getState().prefs)
      vi.spyOn(mock.workspace, 'load').mockImplementationOnce(breaksOff)
    }
    useStore.setState({ connection: 'connected', workspaceReady: false })
    await firstReadingFails(mock)
    expect(detect).not.toHaveBeenCalled()
    mock.setConnectionState('connected')
    mock.setConnectionState('resync_required')
    await vi.waitFor(() => expect(useStore.getState().workspaceReady).toBe(true))
    expect(listed.mock.calls).toEqual([[{ withoutGit: true }], [{ withoutGit: true }]])
  })

  describe('a first list that answers with an error while the connection stands (#3266)', () => {
    beforeEach(() => {
      vi.useFakeTimers()
      useStore.setState({ connection: 'connected', workspaceReady: false, firstReadFailed: null })
    })
    afterEach(() => vi.useRealTimers())
    const shown = () => ({ ready: useStore.getState().workspaceReady, failed: useStore.getState().firstReadFailed })
    const after = (ms: number) => vi.advanceTimersByTimeAsync(ms)
    const broken = (code = 'internal') => Object.assign(new Error('disk I/O error'), { code })

    it('is read again on its own, and said from the second failure until the lists are there', async () => {
      const mock = new MockPlatform()
      mock.heldSessions.set('first-s1', sessionInfo('first-s1'))
      const listed = vi.spyOn(mock.sessions, 'list').mockRejectedValueOnce(broken()).mockRejectedValueOnce(broken())
      void useStore.getState().attach(mock)
      await after(RETRY_MS[0] - 1)
      expect(shown()).toEqual({ ready: false, failed: null })
      await after(1)
      expect(shown()).toEqual({ ready: false, failed: 'disk I/O error' })
      await after(RETRY_MS[1] - 1)
      expect([listed.mock.calls.length, shown().failed]).toEqual([2, 'disk I/O error'])
      await after(1)
      expect(shown()).toEqual({ ready: true, failed: null })
      expect(useStore.getState().sessions['first-s1']).toBeDefined()
      await after(RETRY_MS[2])
      expect(listed).toHaveBeenCalledTimes(3)
    })

    it('is said at once when no answer came in time', async () => {
      const mock = new MockPlatform()
      vi.spyOn(mock.projects, 'list').mockRejectedValue(broken('timeout'))
      void useStore.getState().attach(mock)
      await after(0)
      expect(shown()).toEqual({ ready: false, failed: 'no answer yet' })
    })

    it('is read at once when the person asks, and the line goes while it is asked', async () => {
      const mock = new MockPlatform()
      const listed = vi.spyOn(mock.projects, 'list').mockRejectedValue(broken())
      void useStore.getState().attach(mock)
      await after(RETRY_MS[0])
      listed.mockReturnValue(new Promise(() => {}))
      askAgain()
      await after(0)
      expect(shown()).toEqual({ ready: false, failed: null })
      expect(listed).toHaveBeenCalledTimes(3)
    })

    it('is read once, not twice, when the connection returns during the wait', async () => {
      const mock = new MockPlatform()
      const listed = vi.spyOn(mock.sessions, 'list').mockRejectedValueOnce(broken())
      void useStore.getState().attach(mock)
      await after(0)
      mock.setConnectionState('disconnected')
      mock.setConnectionState('connected')
      mock.setConnectionState('resync_required')
      await after(0)
      expect(shown()).toEqual({ ready: true, failed: null })
      await after(RETRY_MS[2])
      expect(listed).toHaveBeenCalledTimes(2)
    })

    it('is not asked again of a platform the window has left', async () => {
      const [left, next] = [new MockPlatform(), new MockPlatform()]
      const listed = vi.spyOn(left.projects, 'list').mockRejectedValue(broken())
      void useStore.getState().attach(left)
      await after(0)
      await useStore.getState().attach(next)
      await after(RETRY_MS[2])
      expect(listed).toHaveBeenCalledTimes(1)
      expect(useStore.getState()).toMatchObject({ platform: next, workspaceReady: true, firstReadFailed: null })
    })
  })

  it('asks the tools themselves on a host that does not know the shorter question', async () => {
    const { mock } = await withProject()
    vi.spyOn(mock.agents, 'known').mockRejectedValue(new Error('Unknown method: agents.known'))
    await useStore.getState().attach(mock)
    expect(useStore.getState().tools.map((t) => t.label)).toEqual(['Claude Code', 'Codex'])
  })
})

describe('handling resync_required (U3)', () => {
  it('marks the connection as connected and runs a full resync', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('u3-s1', sessionInfo('u3-s1'))
    await useStore.getState().attach(mock)

    mock.heldSessions.set('u3-s2', sessionInfo('u3-s2', { name: 'created during the disconnect' }))
    mock.setConnectionState('resync_required')

    expect(useStore.getState().connection).toBe('connected')
    await vi.waitFor(() => expect(useStore.getState().sessions['u3-s2']).toBeDefined())
    expect(useStore.getState().sessions['u3-s2']!.name).toBe('created during the disconnect')
  })

  it('a resync re-reads the conversation being viewed from the store (events from the gap never come again)', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('u3-s3', sessionInfo('u3-s3'))
    await useStore.getState().attach(mock)
    useStore.setState({ focusedSessionId: 'u3-s3' })

    const spy = vi.spyOn(useStore.getState(), 'loadHistory')
    mock.setConnectionState('resync_required')
    await vi.waitFor(() => expect(spy).toHaveBeenCalledWith('u3-s3', { rowsChanged: true }))
  })

  it('a resync also fills the gap from the store for other sessions holding a conversation', async () => {
    const mock = new MockPlatform()
    const rows = (id: string, from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, i) => ({
        sessionId: id, seq: from + i, role: 'user' as const, kind: 'text' as const, payload: { text: `L${from + i}` }, ts: from + i,
      }))
    mock.heldSessions.set('u3-f', sessionInfo('u3-f', { lastSeq: 5 }))
    mock.heldSessions.set('u3-g', sessionInfo('u3-g', { lastSeq: 5 }))
    mock.heldMessages.set('u3-f', rows('u3-f', 1, 5))
    mock.heldMessages.set('u3-g', rows('u3-g', 1, 5))
    await useStore.getState().attach(mock)
    await useStore.getState().loadHistory('u3-g')
    useStore.getState().focusSession('u3-f')
    await vi.waitFor(() => expect(useStore.getState().history['u3-f']).toBeDefined())
    expect(useStore.getState().chat['u3-g']!.map(line)).toEqual(['L1', 'L2', 'L3', 'L4', 'L5'])

    mock.heldMessages.get('u3-g')!.push(...rows('u3-g', 6, 8))
    mock.setConnectionState('resync_required')
    await vi.waitFor(() =>
      expect(useStore.getState().chat['u3-g']!.map(line)).toEqual(['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8']),
    )
  })
})

const settle = () => new Promise((r) => setTimeout(r, 0))

describe('what the window could not read is said', () => {
  it('a reconnect that cannot read the session list after its retries says so', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    await settle()
    mock.sessions.list = async () => {
      throw new Error('RPC timed out')
    }
    useStore.setState({ toast: null })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const done = useStore.getState().recoverAfterReconnect()
      await vi.advanceTimersByTimeAsync(1_000 + 5_000 + 30_000)
      await done
      expect(useStore.getState().toast).toBe('Could not catch up after reconnecting: the session list may be out of date until the next reconnect')
    } finally {
      vi.useRealTimers()
    }
  })

  it('startup reads that came up empty are named in one toast', async () => {
    const mock = new MockPlatform()
    mock.grid.get = async () => {
      throw new Error('no')
    }
    mock.apps.list = async () => {
      throw new Error('no')
    }
    useStore.setState({ toast: null })
    await useStore.getState().attach(mock)
    const toast = useStore.getState().toast ?? ''
    expect(toast).toMatch(/^Could not read .*; shown empty or as defaults until read again$/)
    expect(toast).toContain('the grid layout')
    expect(toast).toContain('the mini app list')
  })

  it('a machine list that could not be read is said (#841 item 10)', async () => {
    const mock = new MockPlatform()
    mock.machines.list = async () => {
      throw new Error('RPC timed out')
    }
    useStore.setState({ toast: null })
    await useStore.getState().attach(mock)
    expect(useStore.getState().toast).toBe('Could not read the linked machines; shown empty or as defaults until read again')
  })

  it('a folder watch the host refuses is said once, and again only after one worked (#841)', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    let refuse = true
    mock.fs.watch = async () => {
      if (refuse) throw new Error('too many open files')
      return { watched: 1 }
    }
    useStore.setState({ toast: null })
    await useStore.getState().watchProjectDirs('p-watch', [''])
    expect(useStore.getState().toast).toBe('The file tree will not follow changes made outside it: too many open files')
    useStore.setState({ toast: null })
    await useStore.getState().watchProjectDirs('p-watch', ['', 'src'])
    expect(useStore.getState().toast).toBeNull()
    refuse = false
    await useStore.getState().watchProjectDirs('p-watch', [''])
    refuse = true
    await useStore.getState().watchProjectDirs('p-watch', [''])
    expect(useStore.getState().toast).toBe('The file tree will not follow changes made outside it: too many open files')
  })

  it('a startup that read everything says nothing', async () => {
    useStore.setState({ toast: null })
    await useStore.getState().attach(new MockPlatform())
    expect(useStore.getState().toast).toBeNull()
  })
})

describe('reconnect recovery against live events', () => {
  it('a relaunched window keeps re-attachment events when recovery overtakes its initial list (#640)', async () => {
    const mock = new MockPlatform()
    const id = 'swap-relaunched'
    mock.heldSessions.set(id, sessionInfo(id, { tool: 'codex', state: 'idle', live: false }))
    const list = holdList(mock)
    const attaching = useStore.getState().attach(mock)
    await list.asked
    await useStore.getState().recoverAfterReconnect(true)
    mock.heldSessions.get(id)!.state = 'working'
    mock.emit({ type: 'session_live', sessionId: id, live: true })
    mock.emit({ type: 'state_change', sessionId: id, state: 'working', reason: 'reattached' })
    list.release()
    await attaching
    expect(useStore.getState().sessions[id]).toMatchObject({ state: 'working', live: true })
  })

  it.each(['reattached'] as const)('keeps a mid-turn Codex session %s during a host swap over the stale startup list (#640)', async (signal) => {
    const mock = new MockPlatform()
    const id = `swap-${signal}`
    mock.heldSessions.set(id, sessionInfo(id, { tool: 'codex', projectId: 'background', state: 'working', live: true }))
    await useStore.getState().attach(mock)
    useStore.setState({ focusedProjectId: 'another-project' })
    mock.setConnectionState('disconnected')
    mock.heldSessions.set(id, sessionInfo(id, { tool: 'codex', projectId: 'background', state: 'idle', live: false, name: 'renamed during swap' }))
    const list = holdList(mock)
    const recovery = useStore.getState().recoverAfterReconnect(true)
    await list.asked
    mock.heldSessions.get(id)!.state = 'working'
    mock.emit({ type: 'session_live', sessionId: id, live: true })
    mock.emit({ type: 'state_change', sessionId: id, state: 'working', reason: signal })
    expect(useStore.getState().sessions[id]).toMatchObject({ state: 'working', live: true })
    list.release()
    await recovery
    expect(useStore.getState().sessions[id]).toMatchObject({ state: 'working', live: true, name: 'renamed during swap' })
    expect(useStore.getState().workingSince[id]).toBeDefined()
    expect(mock.resumeCalls).toEqual([])
  })

  const rows = (id: string, from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => ({
      sessionId: id, seq: from + i, role: 'user' as const, kind: 'text' as const, payload: { text: `L${from + i}` }, ts: from + i,
    }))

  it('a session created by a live event while the list is out is not treated as deleted', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('rl-a', sessionInfo('rl-a'))
    await useStore.getState().attach(mock)
    const list = holdList(mock)
    mock.setConnectionState('resync_required')
    await list.asked

    mock.heldSessions.set('rl-b', sessionInfo('rl-b'))
    mock.emit({ type: 'session_created', sessionId: 'rl-b', session: sessionInfo('rl-b') } as NormalizedEvent)
    expect(useStore.getState().sessions['rl-b']).toBeDefined()
    list.release()
    await settle()

    expect(Object.keys(useStore.getState().sessions).sort()).toEqual(['rl-a', 'rl-b'])
  })

  it('an approval and a state that changed while the list is out are not overwritten by its older row', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('rl-c', sessionInfo('rl-c', { name: 'before the gap', lastSeq: 4 }))
    await useStore.getState().attach(mock)
    mock.heldSessions.set('rl-c', sessionInfo('rl-c', { name: 'renamed in the gap', lastSeq: 4 }))
    const list = holdList(mock)
    mock.setConnectionState('resync_required')
    await list.asked

    mock.emit({ type: 'approval_request', sessionId: 'rl-c', requestId: 'rq-1', detail: { kind: 'command', command: 'make' } } as never)
    const live = useStore.getState().sessions['rl-c']!
    expect(live.pendingApproval).not.toBeNull()
    expect(live.state).toBe('waiting_approval')
    list.release()
    await settle()

    const after = useStore.getState().sessions['rl-c']!
    expect(after.name).toBe('renamed in the gap')
    expect(after.pendingApproval).toEqual(live.pendingApproval)
    expect(after.state).toBe('waiting_approval')
  })

  it('a session deleted by a live event while the list is out is not brought back by its older row', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('rl-d', sessionInfo('rl-d'))
    mock.heldSessions.set('rl-e', sessionInfo('rl-e'))
    await useStore.getState().attach(mock)
    const list = holdList(mock)
    mock.setConnectionState('resync_required')
    await list.asked

    mock.emit({ type: 'session_deleted', sessionId: 'rl-d' } as NormalizedEvent)
    expect(useStore.getState().sessions['rl-d']).toBeUndefined()
    list.release()
    await settle()

    expect(Object.keys(useStore.getState().sessions).sort()).toEqual(['rl-e'])
  })

  it('a session deleted during the gap, which no live event names, still leaves', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('rl-f', sessionInfo('rl-f'))
    mock.heldSessions.set('rl-g', sessionInfo('rl-g'))
    await useStore.getState().attach(mock)
    mock.heldSessions.delete('rl-f')
    mock.setConnectionState('resync_required')
    await vi.waitFor(() => expect(useStore.getState().sessions['rl-f']).toBeUndefined())
    expect(useStore.getState().sessions['rl-g']).toBeDefined()
  })

  it('a session list that fails to arrive is read again, so the gap is still recovered', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('rl-h', sessionInfo('rl-h'))
    await useStore.getState().attach(mock)
    mock.heldSessions.set('rl-i', sessionInfo('rl-i', { name: 'created during the disconnect' }))
    vi.spyOn(mock.sessions, 'list').mockRejectedValueOnce(Object.assign(new Error('RPC timed out'), { code: 'timeout' }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      mock.setConnectionState('resync_required')
      await vi.advanceTimersByTimeAsync(0)
      expect(useStore.getState().sessions['rl-i']).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(useStore.getState().sessions['rl-i']?.name).toBe('created during the disconnect')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a conversation page a resync fails to read is read again, so its gap is filled', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('rl-j', sessionInfo('rl-j', { lastSeq: 3 }))
    mock.heldMessages.set('rl-j', rows('rl-j', 1, 3))
    await useStore.getState().attach(mock)
    await useStore.getState().loadHistory('rl-j')
    expect(useStore.getState().chat['rl-j']!.map(line)).toEqual(['L1', 'L2', 'L3'])

    mock.heldMessages.get('rl-j')!.push(...rows('rl-j', 4, 5))
    vi.spyOn(mock.messages, 'load').mockRejectedValueOnce(Object.assign(new Error('RPC timed out'), { code: 'timeout' }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      mock.setConnectionState('resync_required')
      await vi.advanceTimersByTimeAsync(0)
      expect(useStore.getState().history['rl-j']).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(useStore.getState().chat['rl-j']!.map(line)).toEqual(['L1', 'L2', 'L3', 'L4', 'L5'])
      expect(useStore.getState().history['rl-j']).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a resync that is the first word after a drop still does what a reconnect does', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    mock.setConnectionState('connected')
    mock.setConnectionState('disconnected')
    const versions = vi.spyOn(useStore.getState(), 'checkAgentVersions')
    mock.setConnectionState('resync_required')
    expect(useStore.getState().connection).toBe('connected')
    expect(versions).toHaveBeenCalledWith(false)
  })
})

describe('merging the session list on reconnect (U4)', () => {
  it('a session created, renamed or deleted while disconnected is reflected on screen', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('u4-s1', sessionInfo('u4-s1'))
    mock.heldSessions.set('u4-gone', sessionInfo('u4-gone'))
    await useStore.getState().attach(mock)

    mock.heldSessions.delete('u4-gone')
    mock.heldSessions.get('u4-s1')!.name = 'changed name'
    mock.heldSessions.set('u4-new', sessionInfo('u4-new'))

    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')

    await vi.waitFor(() => {
      const s = useStore.getState().sessions
      expect(s['u4-new']).toBeDefined()
      expect(s['u4-gone']).toBeUndefined()
      expect(s['u4-s1']!.name).toBe('changed name')
    })
  })

  it('a session a linked computer started is read as such from the list, new or already held', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('fh-1', sessionInfo('fh-1', { startedFromHub: true, permissionPreset: 'auto' }))
    mock.heldSessions.set('fh-2', sessionInfo('fh-2'))
    await useStore.getState().attach(mock)
    expect(useStore.getState().sessions['fh-1']).toMatchObject({ startedFromHub: true, permissionPreset: 'auto' })
    expect(useStore.getState().sessions['fh-2']!.startedFromHub).toBe(false)
    mock.heldSessions.get('fh-2')!.startedFromHub = true
    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(useStore.getState().sessions['fh-2']!.startedFromHub).toBe(true))
  })

  it('a session deleted while disconnected leaves nothing behind, the way a deletion does (#163)', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('u4-kept', sessionInfo('u4-kept'))
    mock.heldSessions.set('u4-vanished', sessionInfo('u4-vanished'))
    await useStore.getState().attach(mock)
    useStore.setState((s) => ({
      drafts: { ...s.drafts, 'u4-vanished': { text: 'unsent', attachments: [] } },
      history: { ...s.history, 'u4-vanished': { oldestSeq: 1, more: false, loading: false } },
    }))

    mock.heldSessions.delete('u4-vanished')
    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')

    await vi.waitFor(() => expect(useStore.getState().sessions['u4-vanished']).toBeUndefined())
    const st = useStore.getState()
    expect(st.drafts['u4-vanished']).toBeUndefined()
    expect(st.history['u4-vanished']).toBeUndefined()
  })

  it('local derived state (like preview) survives the merge', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('u4-s2', sessionInfo('u4-s2'))
    await useStore.getState().attach(mock)
    useStore.getState().dispatchEvent(delta('u4-s2', 'reply that was in progress'))
    expect(useStore.getState().sessions['u4-s2']!.preview).not.toBe('')
    const preview = useStore.getState().sessions['u4-s2']!.preview

    mock.heldSessions.get('u4-s2')!.name = 'merge-complete marker'
    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(useStore.getState().sessions['u4-s2']!.name).toBe('merge-complete marker'))

    expect(useStore.getState().sessions['u4-s2']!.preview).toBe(preview)
  })

  it('a deleted session that was focused also has its focus released', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('u4-s3', sessionInfo('u4-s3'))
    await useStore.getState().attach(mock)
    useStore.setState({ focusedSessionId: 'u4-s3' })

    mock.heldSessions.delete('u4-s3')
    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')

    await vi.waitFor(() => expect(useStore.getState().sessions['u4-s3']).toBeUndefined())
    expect(useStore.getState().focusedSessionId).toBeNull()
  })
})

describe('a message sent at the instant of disconnect (#173)', () => {
  async function sendingWhenTheLineDrops(delivered: boolean) {
    const mock = new MockPlatform()
    mock.heldSessions.set('cl-1', sessionInfo('cl-1'))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('cl-1')
    await vi.waitFor(() => expect(useStore.getState().history['cl-1']).toBeDefined())
    vi.spyOn(mock.agents, 'send').mockImplementationOnce(async ({ sessionId, text, id: inputId }) => {
      if (delivered) mock.heldMessages.set(sessionId, [{ sessionId, seq: 1, role: 'user', kind: 'text', payload: { text, inputId }, ts: 1 }])
      mock.setConnectionState('disconnected')
      throw Object.assign(new Error('Connection lost'), { code: 'connection_lost', retryable: true })
    })
    await useStore.getState().send('cl-1', 'DO THE THING')
    return mock
  }

  it('a message the host received is settled after reconnecting — never reported as a failure, never put back', async () => {
    const mock = await sendingWhenTheLineDrops(true)
    expect(useStore.getState().chat['cl-1']!.map(line)).toEqual(['DO THE THING'])
    expect(useStore.getState().drafts['cl-1']?.text ?? '').toBe('')

    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(useStore.getState().chat['cl-1']![0]).toMatchObject({ storedSeq: 1 }))
    await new Promise((r) => setTimeout(r, 0))
    const st = useStore.getState()
    expect(st.chat['cl-1']!.map(line)).toEqual(['DO THE THING'])
    expect(st.chat['cl-1']![0]).not.toMatchObject({ pending: true })
    expect(st.drafts['cl-1']?.text ?? '').toBe('')
    expect(st.toast ?? '').not.toContain('Could not send')
  })

  it('a message the host received stays sent when a page asked for before it is still on its way', async () => {
    const mock = await sendingWhenTheLineDrops(true)
    const stored = mock.heldMessages.get('cl-1')!
    let answer!: () => void
    vi.spyOn(mock.messages, 'load').mockImplementationOnce(() => new Promise((r) => (answer = () => r([]))))
    void useStore.getState().loadHistory('cl-1')
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(mock.messages.load).toHaveBeenCalledTimes(2))
    answer()
    await vi.waitFor(() => expect(useStore.getState().chat['cl-1']![0]).toMatchObject({ storedSeq: stored[0]!.seq }))
    expect(useStore.getState().drafts['cl-1']?.text ?? '').toBe('')
  })

  it('a message the host never received is put back into the composer after reconnecting, and the failure is reported', async () => {
    const mock = await sendingWhenTheLineDrops(false)
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(useStore.getState().drafts['cl-1']?.text).toBe('DO THE THING'))
    const st = useStore.getState()
    expect(st.chat['cl-1']!.map(line)).toEqual([])
    expect(st.toast).toBe('Could not send: Connection lost')
  })

  const olderHost = (mock: MockPlatform) => vi.spyOn(mock.agents, 'sent').mockRejectedValue(new Error('Unknown method: agents.sent. This Centralu host does not have it; the window may be from another build.'))

  async function unsureIn(...sent: (readonly [id: string, text: string])[]) {
    const mock = new MockPlatform()
    olderHost(mock)
    for (const [id] of sent) mock.heldSessions.set(id, sessionInfo(id))
    await useStore.getState().attach(mock)
    const send = vi.spyOn(mock.agents, 'send').mockRejectedValue(Object.assign(new Error('Connection lost'), { code: 'connection_lost' }))
    for (const [id, text] of sent) await useStore.getState().send(id, text)
    mock.setConnectionState('disconnected')
    return { mock, send }
  }
  const draft = (id: string) => useStore.getState().drafts[id]?.text ?? ''

  it('a session that cannot be read keeps its message pending and holds back no other, and is settled once it answers (#3170)', async () => {
    const { mock, send } = await unsureIn(['off', 'TO OFF'], ['on', 'TO ON'])
    const real = mock.messages.load.bind(mock.messages)
    let away = true
    vi.spyOn(mock.messages, 'load').mockImplementation((p) => (away && p.sessionId === 'off' ? Promise.reject(new Error('away')) : real(p)))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      mock.setConnectionState('connected')
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(draft('on')).toBe('TO ON')
      expect(draft('off')).toBe('')
      expect(useStore.getState().chat.off).toMatchObject([{ text: 'TO OFF', pending: true }])

      away = false
      mock.heldMessages.set('off', [{ sessionId: 'off', seq: 1, role: 'user', kind: 'text', payload: { text: 'TO OFF' }, ts: 1 }])
      await vi.advanceTimersByTimeAsync(30_000)
      expect(useStore.getState().chat.off).toEqual([expect.not.objectContaining({ pending: true })])
      expect(useStore.getState().chat.off).toMatchObject([{ text: 'TO OFF', storedSeq: 1 }])
      expect(draft('off')).toBe('')
      expect(send).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['is settled once that computer answers when it arrived', true],
    ['comes back as a draft once that computer answers when it never arrived', false],
  ])("a message a linked computer's link dropped under stays pending, and %s (#3216)", async (_, arrived) => {
    const mock = new MockPlatform()
    olderHost(mock)
    mock.heldSessions.set('box.far', sessionInfo('box.far', { machine: 'box' }))
    await useStore.getState().attach(mock)
    const send = vi.spyOn(mock.agents, 'send').mockRejectedValue(Object.assign(new Error('The link dropped'), { code: 'internal', retryable: false, data: { reason: 'dropped' } }))
    const real = mock.messages.load.bind(mock.messages)
    let away = true
    vi.spyOn(mock.messages, 'load').mockImplementation((p) => (away ? Promise.reject(new Error('away')) : real(p)))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await useStore.getState().send('box.far', 'FAR WORDS')
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(useStore.getState().chat['box.far']).toMatchObject([{ text: 'FAR WORDS', pending: true }])
      expect(draft('box.far')).toBe('')

      away = false
      mock.emit({ type: 'state_change', sessionId: 'box.far', state: 'waiting_input' })
      mock.heldSessions.set('box.far', sessionInfo('box.far', { machine: 'box', state: 'waiting_input' }))
      if (arrived) mock.heldMessages.set('box.far', [{ sessionId: 'box.far', seq: 1, role: 'user', kind: 'text', payload: { text: 'FAR WORDS' }, ts: 1 }])
      await vi.advanceTimersByTimeAsync(30_000)
      expect(useStore.getState().chat['box.far']).toMatchObject(arrived ? [{ text: 'FAR WORDS', storedSeq: 1 }] : [])
      expect(useStore.getState().chat['box.far']!.filter((i) => i.kind === 'user' && i.pending)).toEqual([])
      expect(draft('box.far')).toBe(arrived ? '' : 'FAR WORDS')
      expect(useStore.getState().sessions['box.far']?.state).toBe('waiting_input')
      expect(send).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a session that goes away while its message waits for its fate leaves the words behind (#3216)', async () => {
    const { mock } = await unsureIn(['leaving', 'LAST WORDS'])
    useStore.getState().setDraft('leaving', { text: 'and more', attachments: [] })
    mock.emit({ type: 'session_deleted', sessionId: 'leaving' })
    expect(useStore.getState().keptDrafts).toMatchObject([{ sessionId: 'leaving', text: 'LAST WORDS\nand more' }])
  })

  it('a message a linked computer refused without a dropped link comes back as a draft at once', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('box.no', sessionInfo('box.no', { machine: 'box' }))
    await useStore.getState().attach(mock)
    vi.spyOn(mock.agents, 'send').mockRejectedValue(Object.assign(new Error('Box is not reachable'), { code: 'internal', retryable: true, data: { reason: 'unreachable' } }))
    await useStore.getState().send('box.no', 'NEVER SENT')
    expect(draft('box.no')).toBe('NEVER SENT')
    expect(useStore.getState().chat['box.no']).toEqual([])
  })

  it('a message that never arrived comes back as a draft, also when rows of the session came in below it first', async () => {
    const { mock } = await unsureIn(['busy', 'WORDS'])
    mock.emit({ type: 'user_message', sessionId: 'busy', seq: 1, text: 'from another window' })
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(draft('busy')).toBe('WORDS'))
    expect(useStore.getState().chat.busy).toMatchObject([{ text: 'from another window' }])
  })

  it('two messages of one session that never arrived come back in the order they were written', async () => {
    const { mock } = await unsureIn(['two', 'FIRST'], ['two', 'SECOND'])
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(draft('two')).toBe('FIRST\nSECOND'))
    expect(useStore.getState().chat.two).toEqual([])
  })

  const row = (sessionId: string, seq: number, text: string, role: 'user' | 'assistant' = 'user') => ({ sessionId, seq, role, kind: 'text' as const, payload: { text }, ts: seq })
  const replies = (sessionId: string, from: number, n: number) => Array.from({ length: n }, (_, i) => row(sessionId, from + i, `reply ${from + i}`, 'assistant'))
  const pendingIn = (id: string) => useStore.getState().chat[id]?.filter((i) => i.kind === 'user' && i.pending) ?? []

  it.each([
    { sent: 1, arrived: 1, back: '' },
    { sent: 2, arrived: 2, back: '' },
    { sent: 2, arrived: 1, back: 'SAME' },
    { sent: 2, arrived: 0, back: 'SAME\nSAME' },
  ])('of $sent equal messages with more than a page of rows after them, $arrived arrived: each row stands for one, the rest come back (#3225)', async ({ sent, arrived, back }) => {
    const id = `long-${sent}-${arrived}`
    const { mock } = await unsureIn(...Array.from({ length: sent }, () => [id, 'SAME'] as const))
    mock.heldMessages.set(id, [...Array.from({ length: arrived }, (_, i) => row(id, i + 1, 'SAME')), ...replies(id, arrived + 1, 130)])
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(useStore.getState().chat[id]!.length).toBeGreaterThan(50))
    await vi.waitFor(() => expect(pendingIn(id)).toEqual([]))
    expect(draft(id)).toBe(back)
    expect(useStore.getState().chat[id]!.filter((i) => i.kind === 'user')).toEqual([])
  })

  it('two equal messages, one inside the newest page and one above it, both count as sent (#3225)', async () => {
    const { mock } = await unsureIn(['split', 'SAME'], ['split', 'SAME'])
    mock.heldMessages.set('split', [row('split', 1, 'SAME'), ...replies('split', 2, 130), row('split', 132, 'SAME')])
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(useStore.getState().chat.split!.length).toBeGreaterThan(50))
    await vi.waitFor(() => expect(pendingIn('split')).toEqual([]))
    expect(draft('split')).toBe('')
    expect(useStore.getState().chat.split!.filter((i) => i.kind === 'user').map((i) => i.storedSeq)).toEqual([132])
  })

  it('an equal message from before the send, above the newest page, is not taken for it (#3225)', async () => {
    const mock = new MockPlatform()
    olderHost(mock)
    mock.heldSessions.set('again', sessionInfo('again', { lastSeq: 131 }))
    mock.heldMessages.set('again', [row('again', 1, 'continue'), ...replies('again', 2, 130)])
    await useStore.getState().attach(mock)
    await useStore.getState().loadHistory('again')
    vi.spyOn(mock.agents, 'send').mockRejectedValue(Object.assign(new Error('Connection lost'), { code: 'connection_lost' }))
    await useStore.getState().send('again', 'continue')
    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(draft('again')).toBe('continue'))
    expect(pendingIn('again')).toEqual([])
  })

  it('an equal message from before the send, in the first page this window reads of the session, is not taken for it (#3225)', async () => {
    const mock = new MockPlatform()
    olderHost(mock)
    mock.heldSessions.set('unread', sessionInfo('unread', { lastSeq: 2 }))
    mock.heldMessages.set('unread', [row('unread', 1, 'continue'), ...replies('unread', 2, 1)])
    await useStore.getState().attach(mock)
    vi.spyOn(mock.agents, 'send').mockRejectedValue(Object.assign(new Error('Connection lost'), { code: 'connection_lost' }))
    await useStore.getState().send('unread', 'continue')
    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(draft('unread')).toBe('continue'))
    expect(useStore.getState().chat.unread!.map((i) => i.storedSeq)).toEqual([1, 2])
  })

  it('a row that stands for an equal message that got through is not taken for the one that did not, also once it has left the screen (#3225)', async () => {
    const mock = new MockPlatform()
    olderHost(mock)
    mock.heldSessions.set('pair', sessionInfo('pair'))
    await useStore.getState().attach(mock)
    vi.spyOn(mock.agents, 'send')
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Object.assign(new Error('Connection lost'), { code: 'connection_lost' }))
    await useStore.getState().send('pair', 'SAME')
    await useStore.getState().send('pair', 'SAME')
    mock.emit({ type: 'user_message', sessionId: 'pair', seq: 1, text: 'SAME' })
    expect(pendingIn('pair')).toHaveLength(1)
    mock.heldMessages.set('pair', [row('pair', 1, 'SAME'), ...replies('pair', 2, 130)])
    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(draft('pair')).toBe('SAME'))
    expect(pendingIn('pair')).toEqual([])
  })

  it('a message above the newest page that the host labels as a script’s is still the one this window sent (#2469, #3225)', async () => {
    const { mock } = await unsureIn(['labelled', 'WORDS'])
    const said = { ...row('labelled', 1, 'WORDS'), payload: { text: 'WORDS', fromScript: { credential: 'unnamed' } } }
    mock.heldMessages.set('labelled', [said, ...replies('labelled', 2, 130)])
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(useStore.getState().chat.labelled!.length).toBeGreaterThan(50))
    await vi.waitFor(() => expect(pendingIn('labelled')).toEqual([]))
    expect(draft('labelled')).toBe('')
  })

  function holdSettledReads(mock: MockPlatform) {
    const real = mock.messages.load.bind(mock.messages)
    const waiting: { answer: () => void; timeOut: () => void }[] = []
    vi.spyOn(mock.messages, 'load').mockImplementation((p) =>
      p.settled
        ? new Promise((yes, no) => waiting.push({ answer: () => yes(real(p)), timeOut: () => no(Object.assign(new Error('RPC timed out: messages.load'), { code: 'timeout' })) }))
        : real(p),
    )
    return waiting
  }

  it('a message whose row an older page brought in while its fate was asked for counts as sent, and stands there once (#3225)', async () => {
    const { mock } = await unsureIn(['above', 'WORDS'])
    mock.heldMessages.set('above', [row('above', 1, 'WORDS'), ...replies('above', 2, 130)])
    const waiting = holdSettledReads(mock)
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(waiting).toHaveLength(1))
    await useStore.getState().loadOlder('above')
    expect(useStore.getState().chat.above!.filter((i) => i.kind === 'user')).toHaveLength(2)
    waiting[0]!.answer()
    await vi.waitFor(() => expect(pendingIn('above')).toEqual([]))
    expect(draft('above')).toBe('')
    expect(useStore.getState().chat.above!.filter((i) => i.kind === 'user').map((i) => i.storedSeq)).toEqual([1])
  })

  it('of two equal messages, one whose row comes in while their fate is asked for leaves none for the other (#3225)', async () => {
    const { mock } = await unsureIn(['late', 'SAME'], ['late', 'SAME'])
    const waiting = holdSettledReads(mock)
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(waiting).toHaveLength(1))
    mock.emit({ type: 'user_message', sessionId: 'late', seq: 1, text: 'SAME' })
    waiting[0]!.answer()
    await vi.waitFor(() => expect(pendingIn('late')).toEqual([]))
    expect(draft('late')).toBe('SAME')
    expect(useStore.getState().chat.late!.map((i) => i.storedSeq)).toEqual([1])
  })

  it('of the reads that wait for one session, only the newest is asked again after a time-out (#3225)', async () => {
    const { mock } = await unsureIn(['flapping', 'WORDS'])
    const waiting = holdSettledReads(mock)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      for (const reads of [1, 2]) {
        mock.setConnectionState('disconnected')
        mock.setConnectionState('connected')
        await vi.advanceTimersByTimeAsync(0)
        expect(waiting).toHaveLength(reads)
      }
      for (const read of [...waiting]) read.timeOut()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(waiting).toHaveLength(3)
      expect(pendingIn('flapping')).toHaveLength(1)
      waiting[2]!.answer()
      await vi.advanceTimersByTimeAsync(0)
      expect(draft('flapping')).toBe('WORDS')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a host that answers every role whatever it is asked: an equal text of the agent is not taken for the message (#3225)', async () => {
    const { mock } = await unsureIn(['old', 'yes'])
    mock.heldMessages.set('old', replies('old', 1, 10).concat(row('old', 11, 'yes', 'assistant')))
    const real = mock.messages.load.bind(mock.messages)
    vi.spyOn(mock.messages, 'load').mockImplementation(({ role: _role, settled: _settled, ...p }) => real(p))
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(draft('old')).toBe('yes'))
  })

  it.each([
    { what: 'arrive: they are settled, the older one with the older row', arrived: true },
    { what: 'do not: they come back in order', arrived: false },
  ])('messages the host is still delivering stay pending, also past a read that timed out, and $what (#3225)', async ({ arrived }) => {
    const { mock } = await unsureIn(['starting', 'SAME'], ['starting', 'SAME'])
    mock.heldMessages.set('starting', replies('starting', 1, 3))
    const keys = pendingIn('starting').map((i) => i.seq)
    const waiting = holdSettledReads(mock)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      mock.setConnectionState('connected')
      await vi.advanceTimersByTimeAsync(0)
      expect(waiting).toHaveLength(1)
      expect(useStore.getState().chat.starting!.filter((i) => i.kind === 'assistant')).toHaveLength(3)
      waiting[0]!.timeOut()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(waiting).toHaveLength(2)
      expect(pendingIn('starting').map((i) => i.seq)).toEqual(keys)
      expect(draft('starting')).toBe('')

      if (arrived) mock.heldMessages.set('starting', [...replies('starting', 1, 3), row('starting', 4, 'SAME'), row('starting', 5, 'SAME')])
      waiting[1]!.answer()
      await vi.advanceTimersByTimeAsync(0)
      const mine = useStore.getState().chat.starting!.filter((i) => i.kind === 'user')
      expect(mine.map((i) => [i.seq, i.storedSeq])).toEqual(arrived ? [[keys[0], 4], [keys[1], 5]] : [])
      expect(pendingIn('starting')).toEqual([])
      expect(draft('starting')).toBe(arrived ? '' : 'SAME\nSAME')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('linked machines (#82)', () => {
  const box = (over: Partial<MachineInfo> = {}): MachineInfo => ({
    id: 'box', name: 'Box', sshTarget: 'me@box', shell: 'posix', wslDistro: null, command: null, status: 'connected',
    error: null, versions: null, lastConnectedAt: null, nextAttemptAt: null, localPort: null, sameLocalPort: false, hostStarted: null, install: null, operation: null, autostart: null, elevated: null, logon: null, handover: null, autoReconnect: true, otherCredentials: null, otherCredentialsMore: 0, ownCredentialGone: false, credentialFileUnreadable: false, ...over,
  })

  it('machine_status replaces that machine\'s row whole', async () => {
    const mock = new MockPlatform()
    mock.machinesList = [box()]
    await useStore.getState().attach(mock)
    expect(useStore.getState().machines['box']?.status).toBe('connected')
    mock.emit({ type: 'machine_status', machine: box({ status: 'unreachable', error: 'ssh could not reach me@box: timed out' }) })
    expect(useStore.getState().machines['box']).toMatchObject({ status: 'unreachable', error: 'ssh could not reach me@box: timed out' })
  })

  it('an update from here replaces the row with the host’s answer, and a failure is a toast in the host’s words', async () => {
    const mock = new MockPlatform()
    const versions = { hub: { version: '2.0.0', protocolVersion: 1, dev: false }, remote: { version: '1.0.0', protocolVersion: 1, dev: false }, older: 'remote' as const, compatible: true, sameChannel: true, accepted: false }
    mock.machinesList = [box({ status: 'versions_differ', versions, install: { managed: true, current: { version: '1.0.0', node: '24' }, previous: null } })]
    await useStore.getState().attach(mock)
    expect(await useStore.getState().changeMachineInstall('box', 'update')).toBe(true)
    expect(useStore.getState().machines['box']).toMatchObject({ status: 'connected', install: { current: { version: '2.0.0' }, previous: { version: '1.0.0' } } })
    expect(await useStore.getState().machineActivity('box')).toMatchObject({ working: 1, terminals: 1 })
    mock.machines.update = async () => {
      throw new Error('Centralu 2.0.0 did not start on box (it did not answer within 30 s); it runs Centralu 1.0.0 again.')
    }
    expect(await useStore.getState().changeMachineInstall('box', 'update')).toBe(false)
    expect(useStore.getState().toast).toBe('Update failed: Centralu 2.0.0 did not start on box (it did not answer within 30 s); it runs Centralu 1.0.0 again.')
  })

  it('start at boot: the row follows what the machine answered, and a refusal is said and changes nothing', async () => {
    const mock = new MockPlatform()
    mock.machinesList = [box({ autostart: { on: false, how: 'systemd', linger: null } })]
    await useStore.getState().attach(mock)
    expect(await useStore.getState().setMachineAutostart('box', true)).toBe(true)
    expect(useStore.getState().machines['box']!.autostart).toEqual({ on: true, how: 'systemd', linger: true })
    mock.machines.autostart = async () => {
      throw new Error('Centralu on box could not stop starting at boot: Failed to connect to bus')
    }
    expect(await useStore.getState().setMachineAutostart('box', false)).toBe(false)
    expect(useStore.getState().toast).toBe('Could not turn off starting at boot: Centralu on box could not stop starting at boot: Failed to connect to bus')
    expect(useStore.getState().machines['box']!.autostart?.on).toBe(true)
  })

  it("a machine's resync counts for that machine's projects only, and reads their runs again with the new run ids", async () => {
    const mock = new MockPlatform()
    mock.machinesList = [box()]
    const remote = await trustedProject(mock,'/srv/app', 'box')
    const here = await trustedProject(mock,'/tmp/here')
    await useStore.getState().attach(mock)
    await useStore.getState().runCommand(remote.id, 'pnpm dev')
    await useStore.getState().runCommand(here.id, 'pnpm dev')
    const runId = (projectId: string) => useStore.getState().commandRuns[projectId]?.['pnpm dev']?.runId
    const [remoteWas, hereWas] = [runId(remote.id), runId(here.id)]
    const counted = (projectId: string) => resyncsOf(useStore.getState(), projectId)
    const [remoteCount, hereCount] = [counted(remote.id), counted(here.id)]

    await mock.commands.run({ projectId: remote.id, command: 'pnpm dev', cols: 100, rows: 30 })
    await mock.commands.run({ projectId: here.id, command: 'pnpm dev', cols: 100, rows: 30 })
    mock.emit({ type: 'machine_resync', machineId: 'box' })

    await vi.waitFor(() => expect(runId(remote.id)).not.toBe(remoteWas))
    expect(counted(remote.id)).toBe(remoteCount + 1)
    expect(counted(here.id)).toBe(hereCount)
    expect(runId(here.id)).toBe(hereWas)
  })

  it("a resync of the connection reads every project's runs again", async () => {
    const mock = new MockPlatform()
    const here = await trustedProject(mock,'/tmp/here')
    await useStore.getState().attach(mock)
    await useStore.getState().runCommand(here.id, 'pnpm dev')
    const was = useStore.getState().commandRuns[here.id]?.['pnpm dev']?.runId
    await mock.commands.run({ projectId: here.id, command: 'pnpm dev', cols: 100, rows: 30 })
    mock.setConnectionState('resync_required')
    await vi.waitFor(() => expect(useStore.getState().commandRuns[here.id]?.['pnpm dev']?.runId).not.toBe(was))
  })

  it('a resync re-reads that machine\'s sessions and projects and leaves every other row as it was', async () => {
    const mock = new MockPlatform()
    mock.machinesList = [box()]
    const remote = await trustedProject(mock,'/srv/app', 'box')
    mock.heldSessions.set('mr-local', sessionInfo('mr-local'))
    mock.heldSessions.set('box.mr-a', sessionInfo('box.mr-a', { projectId: remote.id, machine: 'box' }))
    mock.heldSessions.set('box.mr-gone', sessionInfo('box.mr-gone', { projectId: remote.id, machine: 'box' }))
    await useStore.getState().attach(mock)
    const localBefore = useStore.getState().sessions['mr-local']
    useStore.setState((st) => ({ drafts: { ...st.drafts, 'box.mr-gone': { text: 'unsent', attachments: [] } } }))

    mock.heldSessions.get('box.mr-a')!.name = 'renamed there'
    mock.heldSessions.delete('box.mr-gone')
    mock.heldSessions.set('box.mr-new', sessionInfo('box.mr-new', { projectId: remote.id, machine: 'box' }))
    mock.heldSessions.get('mr-local')!.name = 'renamed here, not announced'
    mock.emit({ type: 'machine_resync', machineId: 'box' })

    await vi.waitFor(() => expect(useStore.getState().sessions['box.mr-new']).toBeDefined())
    const s = useStore.getState().sessions
    expect(s['box.mr-a']!.name).toBe('renamed there')
    expect(s['box.mr-gone']).toBeUndefined()
    expect(useStore.getState().drafts['box.mr-gone']).toBeUndefined()
    expect(s['mr-local']).toBe(localBefore)
    expect(useStore.getState().projects[remote.id]?.machine).toBe('box')
  })

  it('a resync clears the wake note of that machine\'s sessions only, and wakes none of them (#1840)', async () => {
    const mock = new MockPlatform()
    mock.machinesList = [box()]
    const remote = await trustedProject(mock,'/srv/app', 'box')
    mock.heldSessions.set('mr-local', sessionInfo('mr-local'))
    mock.heldSessions.set('box.mr-a', sessionInfo('box.mr-a', { projectId: remote.id, machine: 'box', live: false }))
    mock.heldSessions.set('box.mr-lock', sessionInfo('box.mr-lock', { projectId: remote.id, machine: 'box', live: false }))
    mock.heldSessions.set('box.mr-gone', sessionInfo('box.mr-gone', { projectId: remote.id, machine: 'box', live: false }))
    await useStore.getState().attach(mock)
    useStore.setState({
      wakeError: {
        'box.mr-a': { reason: 'The link dropped before the machine answered' },
        'box.mr-lock': { reason: 'open elsewhere' },
        'box.mr-gone': { reason: 'x' },
        'mr-local': { reason: 'busy' },
      },
      wakeLocked: { 'box.mr-lock': true },
    })
    mock.heldSessions.delete('box.mr-gone')

    mock.emit({ type: 'machine_resync', machineId: 'box' })
    await vi.waitFor(() => expect(useStore.getState().wakeError['box.mr-a']).toBeUndefined())
    await settle()
    const st = useStore.getState()
    expect(st.wakeError['box.mr-lock']?.reason).toBe('open elsewhere')
    expect(st.wakeLocked['box.mr-lock']).toBe(true)
    expect(st.wakeError['box.mr-gone']).toBeUndefined()
    expect(st.wakeError['mr-local']?.reason).toBe('busy')
    expect(st.sessions['box.mr-a']!.live).toBe(false)
    expect(st.resuming['box.mr-a']).toBeUndefined()
  })

  it('a resync keeps that machine\'s sessions a live event created or changed while the list was out', async () => {
    const mock = new MockPlatform()
    mock.machinesList = [box()]
    const remote = await trustedProject(mock,'/srv/app', 'box')
    mock.heldSessions.set('box.ml-a', sessionInfo('box.ml-a', { projectId: remote.id, machine: 'box' }))
    await useStore.getState().attach(mock)
    const list = holdList(mock)
    mock.emit({ type: 'machine_resync', machineId: 'box' })
    await list.asked

    const born = sessionInfo('box.ml-b', { projectId: remote.id, machine: 'box' })
    mock.emit({ type: 'session_created', sessionId: born.id, session: born } as NormalizedEvent)
    mock.emit({ type: 'approval_request', sessionId: 'box.ml-a', requestId: 'rq-m', detail: { kind: 'command', command: 'make' } } as never)
    list.release()
    await settle()

    const s = useStore.getState().sessions
    expect(s['box.ml-b']).toBeDefined()
    expect(s['box.ml-a']!.pendingApproval).toMatchObject({ requestId: 'rq-m' })
  })

  it('a resync wakes none of that machine\'s sessions, whatever each was doing before the host there restarted (#2538)', async () => {
    const mock = new MockPlatform()
    mock.machinesList = [box()]
    const remote = await trustedProject(mock,'/srv/app', 'box')
    const work = [{ id: 'bg-1', kind: 'shell' as const, description: 'npm run dev', status: 'running' as const }]
    const ids = SessionState.options.flatMap((state) => {
      const id = `box.mw-${state}`
      mock.heldSessions.set(id, sessionInfo(id, { projectId: remote.id, machine: 'box', state }))
      mock.heldSessions.set(`${id}-work`, sessionInfo(`${id}-work`, { projectId: remote.id, machine: 'box', state, backgroundTasks: work }))
      return [id, `${id}-work`]
    })
    mock.heldSessions.set('mw-local', sessionInfo('mw-local'))
    await useStore.getState().attach(mock)
    const resume = vi.spyOn(mock.agents, 'resumeSession')

    for (const id of [...ids, 'mw-local']) mock.heldSessions.get(id)!.live = false
    await useStore.getState().recoverMachine('box')

    expect(resume).not.toHaveBeenCalled()
    expect(useStore.getState().toast).toBeNull()
  })

  it('a reconnect reads again every list a broadcast keeps, the themes too: one missed in the gap never comes again (#2163)', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const reads = (['refreshThemes', 'refreshPrefs', 'refreshExternalApps', 'refreshMcpProposals', 'refreshSkillProposals', 'refreshProjects', 'refreshHostRequests', 'refreshMachines'] as const).map((k) => vi.spyOn(useStore.getState(), k))
    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')
    await settle()
    for (const read of reads) expect(read).toHaveBeenCalledTimes(1)
  })

  it('a resync re-reads the open conversations of that machine only', async () => {
    const mock = new MockPlatform()
    mock.machinesList = [box()]
    const remote = await trustedProject(mock,'/srv/app', 'box')
    mock.heldSessions.set('mh-local', sessionInfo('mh-local'))
    mock.heldSessions.set('box.mh-1', sessionInfo('box.mh-1', { projectId: remote.id, machine: 'box' }))
    await useStore.getState().attach(mock)
    await useStore.getState().loadHistory('mh-local')
    await useStore.getState().loadHistory('box.mh-1')
    const load = vi.spyOn(mock.messages, 'load')

    mock.emit({ type: 'machine_resync', machineId: 'box' })

    await vi.waitFor(() => expect(load).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'box.mh-1' })))
    expect(load.mock.calls.map(([{ sessionId }]) => sessionId)).not.toContain('mh-local')

    load.mockClear().mockImplementation(() => new Promise(() => {}))
    void useStore.getState().loadHistory('box.mh-1')
    mock.emit({ type: 'machine_resync', machineId: 'box' })
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  })

  it('a session of a machine that is away is never woken, not by focus and not by the reconnect recovery', async () => {
    const mock = new MockPlatform()
    mock.machinesList = [box({ status: 'unreachable' })]
    const remote = await trustedProject(mock,'/srv/app', 'box')
    mock.heldSessions.set('box.ma-1', sessionInfo('box.ma-1', { projectId: remote.id, machine: 'box', live: false, unreachable: true }))
    mock.heldSessions.set('box.ma-2', sessionInfo('box.ma-2', { projectId: remote.id, machine: 'box', live: true }))
    await useStore.getState().attach(mock)
    const resume = vi.spyOn(mock.agents, 'resumeSession')

    useStore.getState().focusSession('box.ma-1')
    await useStore.getState().wake('box.ma-1')
    mock.heldSessions.get('box.ma-2')!.live = false
    mock.heldSessions.get('box.ma-2')!.unreachable = true
    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(useStore.getState().sessions['box.ma-2']!.unreachable).toBe(true))
    await new Promise((r) => setTimeout(r, 20))

    expect(resume).not.toHaveBeenCalled()
  })

  it('a machine_status that arrives before the answer to machines.add is not overwritten by that answer', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    vi.spyOn(mock.machines, 'add').mockImplementation(async () => {
      mock.emit({ type: 'machine_status', machine: box({ status: 'versions_differ', error: 'Box runs Centralu 0.1.0' }) })
      return box({ status: 'connecting' })
    })
    await useStore.getState().addMachine({ name: 'Box', sshTarget: 'me@box', shell: 'posix' })
    expect(useStore.getState().machines['box']?.status).toBe('versions_differ')
  })

  it('a project added on a machine is asked of that machine', async () => {
    const mock = new MockPlatform()
    mock.machinesList = [box()]
    await useStore.getState().attach(mock)
    const add = vi.spyOn(mock.projects, 'add')
    const p = await trustedProject(useStore,'/srv/other', 'box')
    expect(add).toHaveBeenCalledWith({ path: '/srv/other', machine: 'box' })
    expect(useStore.getState().projects[p.id]?.machine).toBe('box')
  })
})

describe('a machine the hub says is connected is never shown away (#1611)', () => {
  const box = (over: Partial<MachineInfo> = {}): MachineInfo => ({
    id: 'box', name: 'Box', sshTarget: 'me@box', shell: 'posix', wslDistro: null, command: null, status: 'connected',
    error: null, versions: null, lastConnectedAt: null, nextAttemptAt: null, localPort: null, sameLocalPort: false, hostStarted: null, install: null, operation: null, autostart: null, elevated: null, logon: null, handover: null, autoReconnect: true, otherCredentials: null, otherCredentialsMore: 0, ownCredentialGone: false, credentialFileUnreadable: false, ...over,
  })
  const away = () => {
    const st = useStore.getState()
    return { project: isAway(Object.values(st.projects).find((p) => p.machine === 'box'), st.machines), session: isAway(st.sessions['box.cm-1'], st.machines) }
  }

  function mirrored(mock: MockPlatform, n = 1) {
    const mark = <T extends { machine?: string | null }>(rows: T[]) => rows.map((x) => (x.machine === 'box' ? { ...x, unreachable: true } : x))
    const sessions = mock.sessions.list
    const projects = mock.projects.list
    const left = { sessions: n, projects: n }
    mock.sessions.list = async () => {
      const rows = await sessions()
      return left.sessions-- > 0 ? mark(rows) : rows
    }
    mock.projects.list = async () => {
      const rows = await projects()
      return left.projects-- > 0 ? mark(rows) : rows
    }
  }

  async function pair() {
    const mock = new MockPlatform()
    mock.machinesList = [box()]
    const remote = await trustedProject(mock,'/srv/app', 'box')
    mock.heldSessions.set('box.cm-1', sessionInfo('box.cm-1', { projectId: remote.id, machine: 'box', live: false }))
    return { mock, remote }
  }

  it('lists read from the mirror while the machine reads connected: neither row is away, and both are read again', async () => {
    const { mock, remote } = await pair()
    mirrored(mock)
    await useStore.getState().attach(mock)
    expect(away()).toEqual({ project: false, session: false })
    await vi.waitFor(() => expect(useStore.getState().projects[remote.id]?.unreachable).toBeFalsy())
    await vi.waitFor(() => expect(useStore.getState().sessions['box.cm-1']?.unreachable).toBeFalsy())
    mock.emit({ type: 'machine_status', machine: box({ status: 'unreachable' }) })
    expect(away()).toEqual({ project: true, session: true })
  })

  it('a session working on a machine whose link drops is no longer working, until the machine is read again', async () => {
    const { mock } = await pair()
    mock.heldSessions.get('box.cm-1')!.state = 'working'
    await useStore.getState().attach(mock)
    expect(useStore.getState().sessions['box.cm-1']!.state).toBe('working')
    expect(useStore.getState().workingSince['box.cm-1']).toBeDefined()
    mock.emit({ type: 'machine_status', machine: box({ status: 'unreachable' }) })
    expect(useStore.getState().sessions['box.cm-1']!.state).toBe('idle')
    expect(useStore.getState().workingSince['box.cm-1']).toBeUndefined()
    mock.emit({ type: 'machine_status', machine: box() })
    mock.emit({ type: 'machine_resync', machineId: 'box' })
    await vi.waitFor(() => expect(useStore.getState().sessions['box.cm-1']!.state).toBe('working'))
  })

  it('a session paused on background work on a machine whose link drops is no longer paused, until the machine is read again', async () => {
    const { mock } = await pair()
    const there = mock.heldSessions.get('box.cm-1')!
    there.state = 'waiting_input'
    there.backgroundTasks = [{ id: 'agent-1', kind: 'agent', description: 'review', status: 'running' }]
    await useStore.getState().attach(mock)
    expect(pausedOnBackground(useStore.getState().sessions['box.cm-1']!)).toBe(true)
    mock.emit({ type: 'machine_status', machine: box({ status: 'unreachable' }) })
    expect(pausedOnBackground(useStore.getState().sessions['box.cm-1']!)).toBe(false)
    mock.emit({ type: 'machine_status', machine: box() })
    mock.emit({ type: 'machine_resync', machineId: 'box' })
    await vi.waitFor(() => expect(pausedOnBackground(useStore.getState().sessions['box.cm-1']!)).toBe(true))
  })

  it('a session list that lands after the link dropped keeps the session not working', async () => {
    const { mock } = await pair()
    mock.heldSessions.get('box.cm-1')!.state = 'working'
    await useStore.getState().attach(mock)
    const held = holdList(mock)
    mock.emit({ type: 'machine_resync', machineId: 'box' })
    await held.asked
    mock.emit({ type: 'machine_status', machine: box({ status: 'unreachable' }) })
    held.release()
    await settle()
    await settle()
    expect(useStore.getState().sessions['box.cm-1']!.state).toBe('idle')
  })

  it('a resync that lands while the window\'s own start-up lists are out is not undone by them', async () => {
    const { mock, remote } = await pair()
    const real = mock.projects.list
    let release!: () => void
    let asked!: () => void
    const held = new Promise<void>((r) => (release = r))
    const first = new Promise<void>((r) => (asked = r))
    mock.projects.list = async () => {
      mock.projects.list = real
      const rows = (await real()).map((p) => ({ ...p, unreachable: true }))
      asked()
      await held
      return rows
    }
    const attaching = useStore.getState().attach(mock)
    await first
    mock.emit({ type: 'machine_resync', machineId: 'box' })
    await settle()
    release()
    await attaching
    await vi.waitFor(() => expect(useStore.getState().projects[remote.id]?.unreachable).toBeFalsy())
    expect(away().project).toBe(false)
  })

  it.each(['sessions', 'projects'] as const)('a resync whose %s read failed is read again at the machine\'s next status, and nothing is dimmed meanwhile', async (which) => {
    const { mock, remote } = await pair()
    await useStore.getState().attach(mock)
    mock.heldSessions.get('box.cm-1')!.name = 'renamed there'
    const added = await mock.projects.add({ path: '/srv/other', machine: 'box' })
    const realSessions = mock.sessions.list
    const realProjects = mock.projects.list
    const failing = async () => {
      throw new Error('hub busy')
    }
    if (which === 'sessions') mock.sessions.list = failing
    else mock.projects.list = failing
    mock.emit({ type: 'machine_resync', machineId: 'box' })
    await settle()
    await settle()
    mock.sessions.list = realSessions
    mock.projects.list = realProjects
    if (which === 'sessions') expect(useStore.getState().sessions['box.cm-1']!.name).not.toBe('renamed there')
    else expect(useStore.getState().projects[added.id]).toBeUndefined()
    expect(away()).toEqual({ project: false, session: false })

    mock.emit({ type: 'machine_status', machine: box() })
    await vi.waitFor(() => expect(useStore.getState().sessions['box.cm-1']!.name).toBe('renamed there'))
    await vi.waitFor(() => expect(useStore.getState().projects[added.id]).toBeDefined())
    expect(useStore.getState().projects[remote.id]).toBeDefined()

    const sessions = vi.spyOn(mock.sessions, 'list')
    const projects = vi.spyOn(mock.projects, 'list')
    mock.emit({ type: 'machine_status', machine: box() })
    await settle()
    expect(sessions).not.toHaveBeenCalled()
    expect(projects).not.toHaveBeenCalled()
  })

  it('a resync whose lists still come from the mirror (the hub\'s call failed with the link up) is read again at the next status', async () => {
    const { mock, remote } = await pair()
    await useStore.getState().attach(mock)
    mirrored(mock)
    mock.emit({ type: 'machine_resync', machineId: 'box' })
    await vi.waitFor(() => expect(useStore.getState().projects[remote.id]?.unreachable).toBe(true))
    expect(away()).toEqual({ project: false, session: false })
    mock.emit({ type: 'machine_status', machine: box() })
    await vi.waitFor(() => expect(useStore.getState().projects[remote.id]?.unreachable).toBeFalsy())
    expect(useStore.getState().sessions['box.cm-1']?.unreachable).toBeFalsy()
  })

  it('a reconnect to the hub that reads the mirror for a connected machine reads that machine again', async () => {
    const { mock } = await pair()
    await useStore.getState().attach(mock)
    mock.setConnectionState('disconnected')
    mirrored(mock)
    const read = vi.spyOn(mock.sessions, 'list')
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(read.mock.calls.length).toBeGreaterThanOrEqual(2))
    await vi.waitFor(() => expect(useStore.getState().sessions['box.cm-1']?.unreachable).toBeFalsy())
    expect(away()).toEqual({ project: false, session: false })
  })

  it('a row the hub still lists from its mirror is never woken, though its machine is connected: its live is last heard, not a fact', async () => {
    const { mock } = await pair()
    mock.heldSessions.get('box.cm-1')!.live = true
    await useStore.getState().attach(mock)
    expect(useStore.getState().sessions['box.cm-1']!.live).toBe(true)
    const resume = vi.spyOn(mock.agents, 'resumeSession')
    mock.heldSessions.get('box.cm-1')!.live = false
    mirrored(mock, 2)
    mock.emit({ type: 'machine_resync', machineId: 'box' })
    await vi.waitFor(() => expect(useStore.getState().sessions['box.cm-1']!.unreachable).toBe(true))
    expect(away().session).toBe(false)
    mock.heldSessions.get('box.cm-1')!.live = true
    mock.setConnectionState('disconnected')
    mock.heldSessions.get('box.cm-1')!.live = false
    mock.setConnectionState('connected')
    await settle()
    await settle()
    expect(resume).not.toHaveBeenCalled()
  })

  it('a machine_status that comes while the start-up reads are out is not undone by the machine list read before it', async () => {
    const { mock, remote } = await pair()
    mock.machinesList = [box({ status: 'connecting' })]
    const real = mock.projects.list
    let release!: () => void
    let asked!: () => void
    const held = new Promise<void>((r) => (release = r))
    const first = new Promise<void>((r) => (asked = r))
    mock.projects.list = async () => {
      mock.projects.list = real
      const rows = (await real()).map((p) => ({ ...p, unreachable: true }))
      asked()
      await held
      return rows
    }
    const attaching = useStore.getState().attach(mock)
    await first
    mock.emit({ type: 'machine_status', machine: box() })
    mock.emit({ type: 'machine_resync', machineId: 'box' })
    await settle()
    release()
    await attaching
    expect(useStore.getState().machines['box']?.status).toBe('connected')
    await vi.waitFor(() => expect(useStore.getState().projects[remote.id]?.unreachable).toBeFalsy())
    expect(away()).toEqual({ project: false, session: false })
  })

  it('a project order that a machine could not take comes back from the mirror, and that connected machine is read again', async () => {
    const { mock, remote } = await pair()
    await useStore.getState().attach(mock)
    const reorder = mock.projects.reorder
    mock.projects.reorder = async ({ orderedIds: ids }) => (await reorder({ orderedIds: ids })).map((p) => (p.machine === 'box' ? { ...p, unreachable: true } : p))
    await useStore.getState().reorderProjects([remote.id])
    await vi.waitFor(() => expect(useStore.getState().projects[remote.id]?.unreachable).toBeFalsy())
    expect(away().project).toBe(false)
  })
})

describe('the pen for events before registration is bounded (#392)', () => {
  const call = (sessionId: string, i: number) =>
    ({ sessionId, type: 'tool_call', callId: `c${i}`, summary: { tool: 'Read', title: `read ${i}` } }) as NormalizedEvent

  it('holds at most PENDING_EVENTS_MAX events for one session, the newest, at every count around the cap', async () => {
    for (const n of [1, PENDING_EVENTS_MAX - 1, PENDING_EVENTS_MAX, PENDING_EVENTS_MAX + 1, 2 * PENDING_EVENTS_MAX + 1]) {
      const id = `pen-cap-${n}`
      for (let i = 1; i <= n; i++) useStore.getState().dispatchEvent(call(id, i))
      const mock = new MockPlatform()
      mock.heldSessions.set(id, sessionInfo(id))
      await useStore.getState().attach(mock)
      const rows = useStore.getState().chat[id]!.map(line)
      expect(rows.length).toBeLessThanOrEqual(PENDING_EVENTS_MAX)
      if (n <= PENDING_EVENTS_MAX) expect(rows.length).toBe(n)
      expect(rows.at(-1)).toBe(`read ${n}`)
    }
  })

  it('lets go of the events of a session that has not registered after ten minutes', async () => {
    const now = vi.spyOn(Date, 'now')
    try {
      now.mockReturnValue(1_000_000)
      useStore.getState().dispatchEvent(call('pen-never', 1))
      now.mockReturnValue(1_000_000 + PENDING_EVENTS_MAX_AGE_MS + 1)
      useStore.getState().dispatchEvent(call('pen-later', 1))
    } finally {
      now.mockRestore()
    }
    const mock = new MockPlatform()
    mock.heldSessions.set('pen-never', sessionInfo('pen-never'))
    mock.heldSessions.set('pen-later', sessionInfo('pen-later'))
    await useStore.getState().attach(mock)
    expect(useStore.getState().chat['pen-never']).toBeUndefined()
    expect(useStore.getState().chat['pen-later']!.map(line)).toEqual(['read 1'])
  })
})

describe('Done on an error that nothing cleared says so (#1549)', () => {
  const failed = (platform: MockPlatform) => {
    useStore.setState({ platform, sessions: { e: sessionInfo('e', { state: 'error', lastSeq: 4 }) as never } })
  }

  it('when a newer error exists the mark stays and the toast says so', async () => {
    const platform = new MockPlatform()
    vi.spyOn(platform.sessions, 'clearError').mockResolvedValue({ ok: true, cleared: false, newer: true })
    failed(platform)
    await useStore.getState().markDone('e')
    expect(useStore.getState().sessions.e!.state).toBe('error')
    expect(useStore.getState().toast).toBe('A newer error arrived. It stays marked')
    expect(useStore.getState().settledHere).toBeNull()
  })

  it('a Done that could not be sent does not count as one from here (#3094)', async () => {
    const platform = new MockPlatform()
    let fail = (_: Error) => {}
    vi.spyOn(platform.sessions, 'clearError').mockReturnValue(new Promise((_, reject) => void (fail = reject)))
    failed(platform)
    const done = useStore.getState().markDone('e')
    expect(useStore.getState().settledHere).toEqual({ id: 'e' })
    fail(new Error('Connection lost'))
    await done
    expect(useStore.getState().toast).toBe('Could not mark it done: Connection lost')
    expect(useStore.getState().settledHere).toBeNull()
  })

  it('a cleared error says nothing', async () => {
    const platform = new MockPlatform()
    vi.spyOn(platform.sessions, 'clearError').mockResolvedValue({ ok: true, cleared: true, newer: false })
    failed(platform)
    useStore.setState({ toast: null })
    await useStore.getState().markDone('e')
    expect(useStore.getState().toast).toBeNull()
  })
})

describe('a stop the person opened (#3098)', () => {
  const stopped = () => {
    const platform = new MockPlatform()
    useStore.setState({ platform, toast: null, sessions: { m: { ...sessionInfo('m', { lastSeq: 4 }), interruption: { reason: 'quit', at: 1 } } as never } })
    return platform
  }
  const listed = () => computeInbox(useStore.getState()).map((it) => it.id)

  it('leaves at once, before the host answers (#2815): opening never waits on a machine that is away', async () => {
    const platform = stopped()
    let answer!: () => void
    vi.spyOn(platform.sessions, 'markRead').mockReturnValue(new Promise<void>((r) => (answer = r)))
    expect(listed()).toEqual(['m'])
    const marking = useStore.getState().markSeen('m')
    expect(listed()).toEqual([])
    answer()
    await marking
    expect(listed()).toEqual([])
  })

  it('was not settled by the person when it is seen: a key for its line does not act on the next one', () => {
    stopped()
    const guard = answerGuard(null, () => () => {})
    const shows = (lines: string[]) => guard.shows('open', lines[0]!, useStore.getState().settledHere, lines)
    shows(['m', 'next'])
    void useStore.getState().markSeen('m')
    expect(listed()).toEqual([])
    shows(['next'])
    expect(guard.waits(performance.now())).toBe(true)
  })

  it('that the host could not note says so, and does not ask again by itself', async () => {
    const platform = stopped()
    const asked = vi.spyOn(platform.sessions, 'markRead').mockRejectedValue(new Error('offline'))
    await expect(useStore.getState().markSeen('m')).resolves.toBeUndefined()
    expect(useStore.getState().toast).toBe('Could not save that you saw it, so it may come back to the Inbox: offline')
    expect(listed()).toEqual([])
    expect(asked).toHaveBeenCalledTimes(1)
  })

  it.each(['markSeen', 'markDone'] as const)('%s names the stop itself', async (by) => {
    const platform = stopped()
    const asked = by === 'markSeen' ? vi.spyOn(platform.sessions, 'markRead') : vi.spyOn(platform.sessions, 'clearError').mockResolvedValue({ ok: true, cleared: false, newer: false })
    await useStore.getState()[by]('m')
    expect(asked).toHaveBeenCalledWith({ sessionId: 'm', seq: 4, at: 1 })
    expect(listed()).toEqual([])
  })

  it('stays listed in this window when a newer stop came while Done was on its way', async () => {
    const platform = stopped()
    vi.spyOn(platform.sessions, 'clearError').mockImplementation(async () => {
      useStore.getState().dispatchEvent({ type: 'interruption', sessionId: 'm', interruption: { reason: 'quit', at: 2 } })
      return { ok: true, cleared: false, newer: false }
    })
    await useStore.getState().markDone('m')
    expect(listed()).toEqual(['m'])
  })

  it('listed by a host of an older build is seen once its read number reached the last row', () => {
    const interruption = { reason: 'quit' as const, at: 1 }
    const seen = (lastReadSeq: number) => sessionFromInfo(sessionInfo('m', { lastSeq: 4, lastReadSeq, interruption })).interruption?.seen
    expect([3, 4].map(seen)).toEqual([undefined, true])
  })
})
