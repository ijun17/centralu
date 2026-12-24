import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { appKeyOf, sessionGridPanel } from '@cc/core'
import { MockPlatform } from '@cc/platform/mock'
import { gridAppViewKey, gridScreenAppKeys, registerPinnedFrame, useStore } from './store.js'
import { appInfo, resetStore, sessionInfo } from './store.test-helpers.js'

beforeEach(resetStore)

describe('an external app\'s change signal', () => {
  it('a broadcast only bumps that (project, app)\'s counter', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)

    mock.emit({ type: 'external_app_state_changed', appId: 'notes', projectId: 'p1' } as NormalizedEvent)
    mock.emit({ type: 'external_app_state_changed', appId: 'notes', projectId: 'p1' } as NormalizedEvent)
    mock.emit({ type: 'external_app_state_changed', appId: 'notes', projectId: 'p2' } as NormalizedEvent)
    await vi.waitFor(() => expect(useStore.getState().externalAppChanges[appKeyOf('p2', 'notes')]).toBe(1))

    expect(useStore.getState().externalAppChanges).toEqual({ 'p1/notes': 2, 'p2/notes': 1 })
    expect(appKeyOf('p2', 'notes')).not.toBe(appKeyOf('p1', 'notes'))
  })

  it('a run signal only bumps the runs panel\'s counter — the counter the view listens to stays untouched', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    mock.emit({ type: 'external_app_runs_changed', appId: 'notes', projectId: 'p1' } as NormalizedEvent)
    mock.emit({ type: 'external_app_runs_changed', appId: 'notes', projectId: 'p2' } as NormalizedEvent)
    await vi.waitFor(() => expect(useStore.getState().externalAppRunChanges).toEqual({ 'p1/notes': 1, 'p2/notes': 1 }))
    expect(useStore.getState().externalAppChanges).toEqual({})
  })

  it('keeps the view instance that caused the change beside the counter — only when it came from a view; null when there is no session, app or owner', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const key = appKeyOf('p1', 'notes')
    const say = (cause?: Record<string, unknown>) =>
      mock.emit({ type: 'external_app_state_changed', appId: 'notes', projectId: 'p1', ...(cause ? { cause } : {}) } as NormalizedEvent)
    const seen = () => [useStore.getState().externalAppChanges[key], useStore.getState().externalAppChangedBy[key]]

    say({ kind: 'view', instanceId: 'frame-a' })
    await vi.waitFor(() => expect(seen()).toEqual([1, 'frame-a']))
    say({ kind: 'session', sessionId: 's1' })
    await vi.waitFor(() => expect(seen()).toEqual([2, null]))
    say({ kind: 'view', instanceId: 'frame-b' })
    await vi.waitFor(() => expect(seen()).toEqual([3, 'frame-b']))
    say()
    await vi.waitFor(() => expect(seen()).toEqual([4, null]))
  })
})

describe('the external app list', () => {
  it('reads on the first attach, and re-reads every time a broadcast arrives', async () => {
    const mock = new MockPlatform()
    mock.externalAppList = [appInfo('notes')]
    await useStore.getState().attach(mock)
    expect(useStore.getState().externalApps.map((a) => a.appId)).toEqual(['notes'])

    mock.setExternalApps([appInfo('notes', { status: 'running' }), appInfo('timer', { projectId: 'p2' })])
    await vi.waitFor(() => expect(useStore.getState().externalApps).toHaveLength(2))
    expect(useStore.getState().externalApps[0]?.status).toBe('running')
  })

  it('leaves out a mini app outside any project, which only a linked machine on an older build still lists', async () => {
    const mock = new MockPlatform()
    const old = { ...appInfo('timer', { machine: 'm1' }), projectId: null }
    mock.externalAppList = [appInfo('notes'), old]
    await useStore.getState().attach(mock)
    expect(useStore.getState().externalApps.map((a) => a.appId)).toEqual(['notes'])
    mock.setExternalApps([old, appInfo('slider')])
    await vi.waitFor(() => expect(useStore.getState().externalApps.map((a) => a.appId)).toEqual(['slider']))
  })

  it('keeps a broken mini app in no project apart, on the first read and on a later one', async () => {
    const mock = new MockPlatform()
    const broken = { ...appInfo('broken', { status: 'invalid', error: 'no name' }), projectId: null }
    mock.externalAppList = [appInfo('notes'), broken]
    await useStore.getState().attach(mock)
    const seen = () => [useStore.getState().externalApps, useStore.getState().unplacedMiniapps].map((l) => l.map((a) => a.appId))
    expect(seen()).toEqual([['notes'], ['broken']])
    mock.setExternalApps([appInfo('notes')])
    await vi.waitFor(() => expect(seen()).toEqual([['notes'], []]))
    mock.setExternalApps([broken])
    await vi.waitFor(() => expect(seen()).toEqual([[], ['broken']]))
  })

  it('another broadcast arriving mid-read triggers one more read after it finishes — the last list wins', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const list = vi.spyOn(mock.apps, 'list')
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    list.mockImplementationOnce(async () => {
      const snap = structuredClone(mock.externalAppList)
      await gate
      return snap
    })

    mock.setExternalApps([appInfo('notes', { status: 'starting' })])
    mock.setExternalApps([appInfo('notes', { status: 'running' })])
    release()

    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(useStore.getState().externalApps[0]?.status).toBe('running'))
  })

  it('reattaching re-reads the list (a broadcast from the gap while disconnected never comes again)', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    mock.externalAppList = [appInfo('notes', { status: 'failed', error: 'boom' })]
    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')
    await vi.waitFor(() => expect(useStore.getState().externalApps[0]?.status).toBe('failed'))
  })
})

describe('apps on the grid (#288)', () => {
  const live = async () => {
    const mock = new MockPlatform()
    const p = await mock.projects.add({ path: '/tmp/grid-apps' })
    const other = await mock.projects.add({ path: '/tmp/grid-notes' })
    mock.heldSessions.set('ga-s1', sessionInfo('ga-s1', { projectId: p.id }))
    mock.externalAppList = [appInfo('slider', { projectId: p.id }), appInfo('notes', { projectId: other.id })]
    await useStore.getState().attach(mock)
    useStore.setState({ pinnedViews: [], focusedApp: null })
    return { mock, pid: p.id, other: other.id }
  }
  const app = (projectId: string, appId: string) => ({ kind: 'app' as const, projectId, appId })
  const keys = () => useStore.getState().pinnedViews.map((p) => p.key)

  it('sessions and apps of several projects are saved in one order and come back from the host', async () => {
    const { mock, pid, other } = await live()
    const list = [app(other, 'notes'), sessionGridPanel('ga-s1'), app(pid, 'slider')]
    await useStore.getState().setGridPanels(list)
    expect(useStore.getState().gridPanels).toEqual(list)
    expect(await mock.grid.get({ tagged: true })).toEqual(list)
  })

  it('panels changed in one window and then in the other lose nothing (#2469)', async () => {
    const { mock, pid, other } = await live()
    await useStore.getState().setGridPanels([sessionGridPanel('ga-s1')])
    await mock.grid.set({ panels: [sessionGridPanel('ga-s1'), app(pid, 'slider')] })
    await vi.waitFor(() => expect(useStore.getState().gridPanels).toHaveLength(2))

    await useStore.getState().setGridPanels([...useStore.getState().gridPanels, app(other, 'notes')])

    expect(await mock.grid.get({ tagged: true })).toEqual([sessionGridPanel('ga-s1'), app(pid, 'slider'), app(other, 'notes')])
  })

  it('panels changed in the other window while a change here is being saved show here too', async () => {
    const { mock, pid } = await live()
    const { get, set } = mock.grid
    let answered: () => void = () => {}
    let read: () => void = () => {}
    mock.grid.set = async (p) => {
      const kept = await set(p)
      await new Promise<void>((r) => (answered = r))
      return kept
    }
    const saving = useStore.getState().setGridPanels([sessionGridPanel('ga-s1')])
    await vi.waitFor(async () => expect(await get({ tagged: true })).toHaveLength(1))
    mock.grid.get = async (p) => {
      const now = await get(p)
      await new Promise<void>((r) => (read = r))
      return now
    }
    await set({ panels: [sessionGridPanel('ga-s1'), app(pid, 'slider')] })
    answered()
    await saving
    mock.grid.get = get
    read()
    await vi.waitFor(() => expect(useStore.getState().gridPanels).toEqual([sessionGridPanel('ga-s1'), app(pid, 'slider')]))
  })

  it('a change that could not be saved leaves the panels the host has, also those of the other window', async () => {
    const { mock, pid } = await live()
    const { set } = mock.grid
    mock.grid.set = async () => {
      await set({ panels: [sessionGridPanel('ga-s1')] })
      throw new Error('refused')
    }
    await useStore.getState().setGridPanels([app(pid, 'slider')])
    expect(useStore.getState().gridPanels).toEqual([sessionGridPanel('ga-s1')])
  })

  it('an app panel taken off in the other window closes its view here', async () => {
    const { mock, pid } = await live()
    await useStore.getState().setGridPanels([app(pid, 'slider'), sessionGridPanel('ga-s1')])
    useStore.getState().ensureGridAppView(pid, 'slider')
    expect(keys()).toEqual([gridAppViewKey(pid, 'slider')])
    await mock.grid.set({ panels: [sessionGridPanel('ga-s1')] })
    await vi.waitFor(() => expect(keys()).toEqual([]))
  })

  it('a re-read that answers after a newer change here does not put the older panels back', async () => {
    const { mock, pid } = await live()
    const get = mock.grid.get
    let answer: (() => void) | undefined
    mock.grid.get = async (p) => {
      const old = await get(p)
      await new Promise<void>((r) => (answer = r))
      return old
    }
    const read = useStore.getState().refreshGrid()
    await vi.waitFor(() => expect(answer).toBeDefined())
    mock.grid.get = get
    await useStore.getState().setGridPanels([app(pid, 'slider')])
    answer!()
    await read
    expect(useStore.getState().gridPanels).toEqual([app(pid, 'slider')])
  })

  it('an app on the grid gets a view of its own, apart from its pinned view, and each opens its own instance', async () => {
    const { mock, pid } = await live()
    useStore.getState().ensureGridAppView(pid, 'slider')
    useStore.getState().ensureGridAppView(pid, 'slider')
    useStore.getState().ensurePinnedView(pid, 'slider')
    expect(keys()).toEqual([gridAppViewKey(pid, 'slider'), appKeyOf(pid, 'slider')])
    for (const k of keys()) await useStore.getState().startPinnedView(k)
    expect(mock.openedViews).toEqual([
      { appId: 'slider', projectId: pid },
      { appId: 'slider', projectId: pid },
    ])
    expect(new Set(useStore.getState().pinnedViews.map((p) => p.instanceId)).size).toBe(2)
  })

  it('taking an app panel off the grid tears its view down first, then releases it, and leaves the app’s pinned view alone', async () => {
    const { mock, pid } = await live()
    await useStore.getState().setGridPanels([app(pid, 'slider'), sessionGridPanel('ga-s1')])
    useStore.getState().ensureGridAppView(pid, 'slider')
    useStore.getState().ensurePinnedView(pid, 'slider')
    for (const k of keys()) await useStore.getState().startPinnedView(k)
    const gridView = useStore.getState().pinnedViews.find((p) => p.key === gridAppViewKey(pid, 'slider'))!
    const order: string[] = []
    const off = registerPinnedFrame(gridView.key, {
      teardown: async () => {
        order.push(`teardown, ${mock.closedViews.length} closed`)
        return 'answered'
      },
    })

    await useStore.getState().setGridPanels([sessionGridPanel('ga-s1')])
    await vi.waitFor(() => expect(keys()).toEqual([appKeyOf(pid, 'slider')]))
    off()
    expect(order).toEqual(['teardown, 0 closed'])
    expect(mock.closedViews).toEqual([gridView.instanceId])
    expect(useStore.getState().gridPanels).toEqual([sessionGridPanel('ga-s1')])
  })

  it('the grid lays views over its app panels only while it is on show, and only for apps the list has', async () => {
    const { pid, other } = await live()
    useStore.setState({
      gridPanels: [app(pid, 'slider'), sessionGridPanel('ga-s1'), app(pid, 'removed'), app(other, 'notes')],
      view: 'focus',
    })
    expect(gridScreenAppKeys(useStore.getState())).toEqual([])
    useStore.setState({ view: 'grid' })
    expect(gridScreenAppKeys(useStore.getState())).toEqual([gridAppViewKey(pid, 'slider'), gridAppViewKey(other, 'notes')])
  })
})

describe('a pinned view', () => {
  const live = async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('pin-s1', sessionInfo('pin-s1'))
    mock.externalAppList = [appInfo('slider')]
    await useStore.getState().attach(mock)
    useStore.setState({ pinnedViews: [], focusedApp: null })
    return mock
  }
  const pinned = () => useStore.getState().pinnedViews

  it('opening stands up a slot, going to look at a session leaves it in place, and opening it again creates nothing new', async () => {
    const mock = await live()
    useStore.getState().openApp('p1', 'slider')
    expect(useStore.getState()).toMatchObject({ view: 'app', focusedApp: { projectId: 'p1', appId: 'slider' }, focusedProjectId: 'p1' })
    await useStore.getState().startPinnedView('p1/slider')
    const opened = pinned()[0]
    expect(opened).toMatchObject({ key: 'p1/slider', phase: 'open', instanceId: expect.stringMatching(/^mock-view-/) })

    useStore.getState().focusSession('pin-s1')
    expect(useStore.getState().view).toBe('focus')
    expect(pinned()).toEqual([opened])

    useStore.getState().openApp('p1', 'slider')
    await useStore.getState().startPinnedView('p1/slider')
    expect(pinned()).toEqual([opened])
    expect(mock.openedViews).toEqual([{ appId: 'slider', projectId: 'p1' }])
  })

  it('closing releases the instance, removes the slot, and returns to the session that was being viewed', async () => {
    const mock = await live()
    useStore.getState().focusSession('pin-s1')
    useStore.getState().openApp('p1', 'slider')
    await useStore.getState().startPinnedView('p1/slider')
    const id = pinned()[0]!.instanceId

    useStore.getState().closeApp('p1/slider')
    expect(mock.closedViews).toEqual([id])
    expect(pinned()).toEqual([])
    expect(useStore.getState()).toMatchObject({ view: 'focus', focusedApp: null, focusedSessionId: 'pin-s1' })
  })

  it.each(['pinned', 'project panel', 'grid', 'restored window'])(
    '%s waits for a replacement host after its instance-open answer is dropped', async (path) => {
      const mock = await live()
      if (path === 'restored window') {
        mock.workspaceSnapshot = { view: 'app', focusedApp: { projectId: 'p1', appId: 'slider' } }
        await useStore.getState().attach(mock)
      } else if (path === 'grid') useStore.getState().ensureGridAppView('p1', 'slider')
      else if (path === 'project panel') useStore.getState().ensurePinnedView('p1', 'slider')
      else useStore.getState().openApp('p1', 'slider')
      const key = pinned()[0]!.key
      const keys: (string | undefined)[] = []
      const recoveries: (boolean | undefined)[] = []
      const answer = { instanceId: 'kept-view', tool: 'home', resourceUri: 'ui://slider/main', toolInput: {}, toolResult: { content: [] }, runId: 'once' }
      mock.openViewProvider = async (_a, _p, openKey, recover) => {
        keys.push(openKey)
        recoveries.push(recover)
        if (keys.length === 1) {
          mock.setConnectionState('disconnected')
          throw Object.assign(new Error('Host restarted before an answer came'), { code: 'connection_lost' })
        }
        return answer
      }
      const opening = useStore.getState().startPinnedView(key)
      await Promise.resolve()
      expect(pinned()[0]).toMatchObject({ phase: 'opening', error: null })
      expect(keys).toHaveLength(1)
      mock.setConnectionState('resync_required')
      await opening
      expect(pinned()[0]).toMatchObject({ phase: 'open', instanceId: 'kept-view', error: null })
      expect(keys).toHaveLength(2)
      expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/)
      expect(keys[1]).toBe(keys[0])
      expect(recoveries).toEqual([false, true])
    },
  )

  it('closing it while it is opening also releases the just-opened instance', async () => {
    const mock = await live()
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    mock.openViewProvider = async () => {
      await gate
      return { instanceId: 'late-view', tool: 'home', resourceUri: 'ui://slider/main', toolInput: {}, toolResult: { content: [] }, runId: 'r' }
    }
    useStore.getState().openApp('p1', 'slider')
    const opening = useStore.getState().startPinnedView('p1/slider')
    expect(pinned()[0]?.phase).toBe('opening')
    useStore.getState().closeApp('p1/slider')
    release()
    await opening
    expect(mock.closedViews).toEqual(['late-view'])
    expect(pinned()).toEqual([])
  })

  it('Restart releases the old instance, and reopens only **after** the host finishes restarting', async () => {
    const mock = await live()
    useStore.getState().openApp('p1', 'slider')
    await useStore.getState().startPinnedView('p1/slider')
    const old = pinned()[0]!.instanceId
    const order: string[] = []
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    vi.spyOn(mock.apps, 'restart').mockImplementation(async () => {
      order.push('restart:begin')
      await gate
      order.push('restart:end')
    })
    const realOpen = mock.appViews.openView
    vi.spyOn(mock.appViews, 'openView').mockImplementation(async (appId, projectId) => {
      order.push('open')
      return realOpen(appId, projectId)
    })

    const restarting = useStore.getState().restartApp('p1/slider')
    expect(mock.closedViews).toEqual([old])
    await useStore.getState().startPinnedView('p1/slider')
    release()
    await restarting
    expect(pinned()[0]?.phase).toBe('idle')
    await useStore.getState().startPinnedView('p1/slider')
    expect(order).toEqual(['restart:begin', 'restart:end', 'open'])
    expect(pinned()[0]).toMatchObject({ phase: 'open', instanceId: expect.not.stringMatching(old!) })
  })

  it('a pinned view that was being viewed is restored — an app not in the list opens the Assistant instead (#2220)', async () => {
    const mock = new MockPlatform()
    mock.externalAppList = [appInfo('slider')]
    mock.workspaceSnapshot = { view: 'app', focusedApp: { projectId: 'p1', appId: 'slider' } }
    useStore.setState({ pinnedViews: [], focusedApp: null })
    await useStore.getState().attach(mock)
    expect(useStore.getState()).toMatchObject({ view: 'app', focusedApp: { projectId: 'p1', appId: 'slider' } })
    expect(pinned().map((p) => p.key)).toEqual(['p1/slider'])

    const gone = new MockPlatform()
    gone.workspaceSnapshot = { view: 'app', focusedApp: { projectId: 'p1', appId: 'slider' } }
    useStore.setState({ pinnedViews: [], focusedApp: null, view: 'focus' })
    await useStore.getState().attach(gone)
    expect(useStore.getState()).toMatchObject({ view: 'assistant', focusedApp: null })
    expect(pinned()).toEqual([])
  })
})

describe('reopening to follow new code', () => {
  const pinned = () => useStore.getState().pinnedViews

  it('records the fingerprint if it is unknown at open time, and once it later changes, tears down and reopens the same slot', async () => {
    const mock = new MockPlatform()
    mock.externalAppList = [appInfo('slider', { status: 'running' })]
    await useStore.getState().attach(mock)
    useStore.setState({ pinnedViews: [], focusedApp: null })
    useStore.getState().openApp('p1', 'slider')
    await useStore.getState().startPinnedView('p1/slider')
    const first = pinned()[0]!
    expect(first).toMatchObject({ phase: 'open', codeStamp: null })
    const teardown = vi.fn(async () => 'answered')
    registerPinnedFrame('p1/slider', { teardown })

    mock.setExternalApps([appInfo('slider', { status: 'running', codeStamp: 'aaaa' })])
    await vi.waitFor(() => expect(pinned()[0]?.codeStamp).toBe('aaaa'))
    expect(teardown).not.toHaveBeenCalled()
    expect(mock.closedViews).toEqual([])

    mock.setExternalApps([appInfo('slider', { status: 'running', codeStamp: 'bbbb' })])
    await vi.waitFor(() => expect(pinned()[0]?.phase).toBe('idle'))
    expect(teardown).toHaveBeenCalledTimes(1)
    expect(mock.closedViews).toEqual([first.instanceId])
    expect(pinned()).toEqual([expect.objectContaining({ key: 'p1/slider', instanceId: null, codeStamp: null, updatedAt: expect.any(Number) })])
    expect(useStore.getState().focusedApp).toEqual({ projectId: 'p1', appId: 'slider' })
    await useStore.getState().startPinnedView('p1/slider')
    expect(pinned()[0]).toMatchObject({ phase: 'open', codeStamp: 'bbbb', updatedAt: expect.any(Number) })
    await useStore.getState().restartApp('p1/slider')
    expect(pinned()[0]).toMatchObject({ updatedAt: null, codeStamp: null })
  })
})

describe('pinned views claimed back after a reconnect (#392)', () => {
  it('claims the views it shows, keeps the ones the host still has, and opens again the ones it closed', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    useStore.getState().ensurePinnedView('p1', 'kept')
    useStore.getState().ensurePinnedView('p1', 'lost')
    useStore.getState().ensurePinnedView('p1', 'never')
    await useStore.getState().startPinnedView(appKeyOf('p1', 'kept'))
    await useStore.getState().startPinnedView(appKeyOf('p1', 'lost'))
    const of = (appId: string) => useStore.getState().pinnedViews.find((p) => p.key === appKeyOf('p1', appId))!
    const kept = of('kept').instanceId!
    const lost = of('lost').instanceId!
    mock.pinnedInstances.delete(lost)

    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')

    await vi.waitFor(() => expect(of('lost').phase).toBe('idle'))
    expect(mock.heldViews).toEqual([[kept, lost]])
    expect(of('lost').instanceId).toBeNull()
    expect(of('kept')).toMatchObject({ phase: 'open', instanceId: kept })
    expect(of('never').phase).toBe('idle')
  })
})

describe('a parked in-conversation view lets go of its call (#392)', () => {
  it('a placeholder keeps neither the input nor the result, and reopening brings both back from the host', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('iv392', sessionInfo('iv392'))
    await useStore.getState().attach(mock)
    const big = 'x'.repeat(200_000)
    const base = { type: 'app_view', sessionId: 'iv392', callId: 'c1', appId: 'viewer', projectId: 'p1', tool: 'show' } as const
    mock.emit({ ...base, phase: 'open', instanceId: 'inst-iv392', toolInput: { text: big } } as NormalizedEvent)
    mock.emit({ ...base, phase: 'result', toolResult: { content: [{ type: 'text', text: big }] }, kept: true } as NormalizedEvent)
    const view = () => useStore.getState().inlineViews['iv392']!['c1']!
    expect(view().toolResult).toBeDefined()

    await useStore.getState().closeInlineView('iv392', 'c1', 'Scrolled away')
    expect(view()).toMatchObject({ state: 'parked', instanceId: null, kept: true })
    expect(view().toolInput).toBeUndefined()
    expect(view().toolResult).toBeUndefined()

    await useStore.getState().reopenInlineView('iv392', 'c1')
    expect(view().state).toBe('live')
    expect(view().toolInput).toEqual({ text: big })
    expect(view().toolResult).toEqual({ content: [{ type: 'text', text: big }] })
  })
})

describe('a conversation view opening across a host swap', () => {
  it('retries the session/call reopen after a dropped answer without repeating its app tool', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('iv-swap', sessionInfo('iv-swap'))
    await useStore.getState().attach(mock)
    const base = { type: 'app_view', sessionId: 'iv-swap', callId: 'c1', appId: 'viewer', projectId: 'p1', tool: 'show' } as const
    mock.emit({ ...base, phase: 'open', instanceId: 'first-inline', toolInput: { once: true } } as NormalizedEvent)
    mock.emit({ ...base, phase: 'result', toolResult: { content: [] }, kept: true } as NormalizedEvent)
    await useStore.getState().closeInlineView('iv-swap', 'c1', 'Scrolled away')
    const reopen = mock.appViews.reopenInlineView
    let opened: Awaited<ReturnType<typeof reopen>>
    const retry = vi.spyOn(mock.appViews, 'reopenInlineView').mockImplementation(async (...args) => {
      if (retry.mock.calls.length === 1) {
        opened = await reopen(...args)
        mock.setConnectionState('disconnected')
        throw Object.assign(new Error('Connection lost'), { code: 'connection_lost' })
      }
      return reopen(...args)
    })
    const opening = useStore.getState().reopenInlineView('iv-swap', 'c1')
    await vi.waitFor(() => expect(useStore.getState().connection).toBe('disconnected'))
    mock.setConnectionState('resync_required')
    await opening
    expect(useStore.getState().inlineViews['iv-swap']!['c1']).toMatchObject({ state: 'live', instanceId: opened!.instanceId })
    expect(retry).toHaveBeenCalledTimes(2)
    expect(mock.appToolCalls).toEqual([])
  })
})

describe('an orphaned in-conversation view is remembered only while its close is on its way (#392)', () => {
  it('is closed once while the close is pending, and again if the host still holds it afterwards', async () => {
    const mock = new MockPlatform()
    mock.heldSessions.set('orph392', sessionInfo('orph392'))
    await useStore.getState().attach(mock)
    vi.spyOn(mock.apps, 'inlineViews').mockResolvedValue([
      { callId: 'c1', appId: 'viewer', projectId: 'p1', tool: 'show', kept: true, instanceId: 'orphan-392' },
    ])
    let fail: (e: Error) => void = () => {}
    const close = vi.spyOn(mock.apps, 'closeView').mockImplementationOnce(() => new Promise<void>((_, reject) => (fail = reject)))

    await useStore.getState().loadHistory('orph392')
    await useStore.getState().loadHistory('orph392')
    expect(close).toHaveBeenCalledTimes(1)

    fail(new Error('disconnected'))
    await vi.waitFor(async () => {
      await useStore.getState().loadHistory('orph392')
      expect(close).toHaveBeenCalledTimes(2)
    })
  })
})

describe('changing the projects a mini app is used in (#2868)', () => {
  it('shows the new list, and names the mini app in the toast when the host refuses', async () => {
    const mock = new MockPlatform()
    mock.externalAppList = [appInfo('board', { name: 'Project board', root: true, usedIn: ['p1'] })]
    await useStore.getState().attach(mock)
    await useStore.getState().setUsedIn('p1', 'board', ['p1', 'p2'])
    await vi.waitFor(() => expect(useStore.getState().externalApps[0]?.usedIn).toEqual(['p1', 'p2']))
    vi.spyOn(mock.miniapps, 'setUsedIn').mockRejectedValue(new Error('the machine is not reachable right now'))
    await useStore.getState().setUsedIn('p1', 'board', [])
    expect(useStore.getState().toast).toBe('Could not change where Project board is used: the machine is not reachable right now')
    await vi.waitFor(() => expect(useStore.getState().externalApps[0]?.usedIn).toEqual(['p1', 'p2']))
  })

  it('shows the new list before the host answers, so a second change starts from the first', async () => {
    const mock = new MockPlatform()
    mock.externalAppList = [appInfo('board', { name: 'Project board', root: true, usedIn: ['p1', 'p2'] }), appInfo('notes', { usedIn: ['p1'] })]
    await useStore.getState().attach(mock)
    vi.spyOn(mock.miniapps, 'setUsedIn').mockReturnValue(new Promise(() => {}))
    void useStore.getState().setUsedIn('p1', 'board', ['p2'])
    expect(useStore.getState().externalApps.map((a) => a.usedIn)).toEqual([['p2'], ['p1']])
  })
})

describe('turning an app off on this computer, or on (#1938)', () => {
  it('names the app in the toast when the host refuses, either way', async () => {
    const mock = new MockPlatform()
    mock.externalAppList = [appInfo('board', { name: 'Project board' })]
    await useStore.getState().attach(mock)
    vi.spyOn(mock.apps, 'setOff').mockRejectedValue(new Error('the machine is not reachable right now'))
    await useStore.getState().setAppOff('p1', 'board', true)
    expect(useStore.getState().toast).toBe('Could not turn Project board off: the machine is not reachable right now')
    await useStore.getState().setAppOff('p1', 'board', false)
    expect(useStore.getState().toast).toBe('Could not turn Project board on: the machine is not reachable right now')
  })
})
