import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { NormalizedEvent, ProjectInfo } from '@cc/protocol'
import { sessionGridPanel } from '@cc/core'
import { MockPlatform } from '@cc/platform/mock'
import { projectScreenOf, useStore } from './store.js'
import { readProjectGit } from './projects.js'
import { screenOf } from './screens.js'
import { EMPTY_NAV } from './navHistory.js'
import { omitKey } from './patch.js'
import { appInfo, resetStore, sessionInfo } from './store.test-helpers.js'

beforeEach(resetStore)

describe('picking a project', () => {
  it('picking a project while viewing one of its sessions releases the session and goes to the project screen', () => {
    useStore.setState({
      projects: { p1: { id: 'p1', path: '/tmp/p1', name: 'p1' } as never, p2: { id: 'p2', path: '/tmp/p2', name: 'p2' } as never },
      sessions: { 'pf-s1': { ...sessionInfo('pf-s1') } as never },
      focusedProjectId: 'p1',
      focusedSessionId: 'pf-s1',
      view: 'focus',
    })
    useStore.getState().focusProject('p1')
    expect(useStore.getState()).toMatchObject({ focusedProjectId: 'p1', focusedSessionId: null, view: 'focus' })
  })

  it('picking the project of a panel chosen from the grid also brings up the project screen', () => {
    useStore.setState({
      projects: { p1: { id: 'p1', path: '/tmp/p1', name: 'p1' } as never },
      sessions: { 'pf-s2': { ...sessionInfo('pf-s2') } as never },
      focusedProjectId: 'p1',
      focusedSessionId: 'pf-s2',
      view: 'grid',
    })
    useStore.getState().focusProject('p1')
    expect(useStore.getState()).toMatchObject({ focusedProjectId: 'p1', focusedSessionId: null, view: 'focus' })
  })
})

describe("a root mini app's project has no project screen (#2880)", () => {
  const board = appInfo('board', { root: true, dir: '/tmp/p1' })
  const seed = () =>
    useStore.setState({
      projects: { p1: { id: 'p1', path: '/tmp/p1', name: 'p1' } as never, p2: { id: 'p2', path: '/tmp/p2', name: 'p2' } as never },
      sessions: { s1: { ...sessionInfo('s1'), projectId: 'p1' } as never },
      externalApps: [board, appInfo('notes', { projectId: 'p2' })],
      nav: EMPTY_NAV,
    })

  it('picking it opens the mini app, and a project with only inner apps keeps its screen', () => {
    seed()
    useStore.getState().focusProject('p1')
    expect(useStore.getState()).toMatchObject({ view: 'app', focusedApp: { projectId: 'p1', appId: 'board' } })
    expect(screenOf(useStore.getState())).toEqual({ kind: 'app', projectId: 'p1', appId: 'board' })
    expect(useStore.getState().nav.entries).toEqual([{ kind: 'app', projectId: 'p1', appId: 'board' }])
    useStore.getState().focusProject('p2')
    expect(projectScreenOf(useStore.getState())).toBe('p2')
  })

  it('its focused session leaving opens the mini app', () => {
    seed()
    useStore.setState({ view: 'focus', focusedProjectId: 'p1', focusedSessionId: 's1' })
    useStore.setState({ sessions: {}, focusedSessionId: null })
    expect(useStore.getState()).toMatchObject({ view: 'app', focusedApp: { projectId: 'p1', appId: 'board' } })
  })

  it('a root manifest appearing under its open project screen opens the mini app', () => {
    seed()
    useStore.setState({ externalApps: [] })
    useStore.getState().focusProject('p1')
    expect(projectScreenOf(useStore.getState())).toBe('p1')
    useStore.setState({ externalApps: [board] })
    expect(useStore.getState()).toMatchObject({ view: 'app', focusedApp: { projectId: 'p1', appId: 'board' } })
  })

  it("closing the mini app's own screen lands on the Assistant, not on its project screen", async () => {
    await useStore.getState().attach(new MockPlatform())
    seed()
    useStore.getState().focusProject('p1')
    useStore.getState().closeApp('p1/board')
    expect(useStore.getState().view).toBe('assistant')
    expect(projectScreenOf(useStore.getState())).toBeNull()
  })

  it('closing it while the Assistant cannot open leaves it closed', async () => {
    const mock = new MockPlatform()
    vi.spyOn(mock.assistant, 'peek').mockRejectedValue(new Error('offline'))
    await useStore.getState().attach(mock)
    seed()
    useStore.getState().focusProject('p1')
    useStore.getState().closeApp('p1/board')
    await vi.waitFor(() => expect(useStore.getState().toast).toMatch(/Could not open the Assistant/))
    expect(useStore.getState().view).toBe('focus')
    expect(useStore.getState().pinnedViews).toEqual([])
  })
})

describe('project trust', () => {
  it('a newly registered project is asked once — "later" sends nothing, "trust" sends it and records it on screen', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const p = await useStore.getState().addProject('/tmp/trust-a')
    expect(useStore.getState().trustAsk).toBe(p.id)

    await useStore.getState().answerTrustAsk(false)
    expect(useStore.getState().trustAsk).toBeNull()
    expect(mock.trustCalls).toEqual([])
    expect(useStore.getState().projects[p.id]?.trusted).toBe(false)

    const q = await useStore.getState().addProject('/tmp/trust-b')
    await useStore.getState().answerTrustAsk(true)
    expect(mock.trustCalls).toEqual([{ projectId: q.id, trusted: true }])
    expect(useStore.getState().projects[q.id]?.trusted).toBe(true)
    expect(useStore.getState().trustAsk).toBeNull()

    await useStore.getState().addProject('/tmp/trust-b')
    expect(useStore.getState().trustAsk).toBeNull()
  })

  it('only when a running session exists, states in one line that changed trust applies when that session restarts or resumes', async () => {
    const mock = new MockPlatform()
    const busy = await mock.projects.add({ path: '/tmp/trust-busy' })
    mock.heldSessions.set('trust-live', sessionInfo('trust-live', { projectId: busy.id, live: true }))
    await useStore.getState().attach(mock)
    const quiet = await useStore.getState().addProject('/tmp/trust-quiet')

    await useStore.getState().setProjectTrusted(quiet.id, true)
    expect(useStore.getState().toast).toBeNull()

    await useStore.getState().setProjectTrusted(busy.id, true)
    expect(useStore.getState().toast).toBe('Running sessions here pick up the new trust when they restart or resume.')
  })

  it('shows the git state once trusted, a folder being read meanwhile, and drops it when trust is taken back', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const p = await useStore.getState().addProject('/tmp/trust-git')
    const shown = () => useStore.getState().projects[p.id]!
    expect(shown().git).toBeNull()

    const calledNoRepository: boolean[] = []
    const stop = useStore.subscribe(() => calledNoRepository.push(shown().trusted && !shown().git && !shown().gitUnread))
    await useStore.getState().setProjectTrusted(p.id, true)
    await vi.waitFor(() => expect(shown()).toMatchObject({ trusted: true, git: { branch: 'main' } }))
    stop()
    expect(calledNoRepository).not.toContain(true)
    expect(shown()).not.toHaveProperty('gitUnread')

    await useStore.getState().setProjectTrusted(p.id, false)
    await vi.waitFor(() => expect(shown()).not.toHaveProperty('gitUnread'))
    expect(shown()).toMatchObject({ trusted: false, git: null })
  })

  it.each([
    ['with its git state', (list: ProjectInfo[]) => list],
    ['as a row not yet read', (list: ProjectInfo[]) => list.map((p) => ({ ...p, git: null, gitUnread: true as const }))],
  ])('shows the git state of a project another window trusted, listed %s', async (_, as) => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const p = await useStore.getState().addProject('/tmp/trust-elsewhere')
    const list = mock.projects.list
    vi.spyOn(mock.projects, 'list').mockImplementation(async () => as(await list()))
    const saidWrong: boolean[] = []
    onTestFinished(useStore.subscribe(({ projects }) => saidWrong.push(projects[p.id]!.trusted ? !projects[p.id]!.git && !projects[p.id]!.gitUnread : !!projects[p.id]!.git)))
    await mock.projects.setTrusted({ projectId: p.id, trusted: true })
    await useStore.getState().refreshProjects()
    await vi.waitFor(() => expect(useStore.getState().projects[p.id]).toMatchObject({ trusted: true, git: { branch: 'main' } }))

    await mock.projects.setTrusted({ projectId: p.id, trusted: false })
    await vi.waitFor(() => expect(useStore.getState().projects[p.id]).toMatchObject({ trusted: false, git: null }))
    expect(saidWrong).not.toContain(true)
  })

  const git = { isRepo: true, branch: 'read-before', changedFiles: 3 }
  it.each([
    ['answered', 'trust is taken back', { trusted: false }],
    ['failed', 'trust is taken back', { trusted: false }],
    ['answered', 'another folder is chosen', { path: '/tmp/moved-to' }],
    ['failed', 'another folder is chosen', { path: '/tmp/moved-to' }],
  ])('leaves out a git read under way that is %s after %s (#3553)', async (how, _, change) => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const { id } = await useStore.getState().addProject('/tmp/read-under-way')
    await useStore.getState().setProjectTrusted(id, true)
    const shown = () => useStore.getState().projects[id]!
    await vi.waitFor(() => expect(shown().git).toMatchObject({ branch: 'main' }))

    const list = mock.projects.list
    vi.spyOn(mock.projects, 'list').mockImplementation(async () => (await list()).map((p) => ({ ...p, git: null, gitUnread: true as const })))
    const asked = shown()
    let end!: () => void
    vi.spyOn(mock.projects, 'gitStatus')
      .mockReturnValue(new Promise(() => {}))
      .mockReturnValueOnce(new Promise((resolve, reject) => (end = () => (how === 'failed' ? reject(new Error('RPC timed out')) : resolve({ ...asked, git })))))
    const reading = readProjectGit(id, useStore.setState, useStore.getState)
    if ('trusted' in change) await useStore.getState().setProjectTrusted(id, false)
    else await useStore.getState().setProjectFolder(id, change.path)
    end()
    await reading
    expect(shown()).toMatchObject({ ...change, git: null, gitUnread: true })
  })

  it('is not called a folder without git by a list asked for before trust and answered after it', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const { id } = await useStore.getState().addProject('/tmp/trust-late')
    const shown = () => useStore.getState().projects[id]!
    const before = await mock.projects.list()
    let answer!: () => void
    vi.spyOn(mock.projects, 'list').mockReturnValueOnce(new Promise((resolve) => (answer = () => resolve(before))))
    const listed = useStore.getState().refreshProjects()
    vi.spyOn(mock.projects, 'gitStatus').mockReturnValue(new Promise(() => {}))
    await useStore.getState().setProjectTrusted(id, true)
    const calledNoRepository: boolean[] = []
    const stop = useStore.subscribe(() => calledNoRepository.push(shown().trusted && !shown().git && !shown().gitUnread))
    answer()
    await listed
    stop()
    expect(calledNoRepository).not.toContain(true)
    expect(shown().trusted).toBe(true)
  })

  it('turning off trust blocks that project\'s app list, following the broadcast', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const p = await useStore.getState().addProject('/tmp/trust-c')
    await useStore.getState().setProjectTrusted(p.id, true)
    mock.setExternalApps([appInfo('notes', { projectId: p.id })])
    await vi.waitFor(() => expect(useStore.getState().externalApps[0]?.status).toBe('stopped'))

    await useStore.getState().setProjectTrusted(p.id, false)
    expect(useStore.getState().projects[p.id]?.trusted).toBe(false)
    await vi.waitFor(() => expect(useStore.getState().externalApps[0]?.status).toBe('untrusted'))
  })

  it('a folder the person let the Assistant add is asked about once, as one added from the sidebar (#1220)', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const other = await mock.projects.add({ path: '/tmp/trust-other' })
    useStore.getState().dispatchEvent({ type: 'projects_changed' } as NormalizedEvent)
    const trusted = await mock.projects.add({ path: '/tmp/trust-known' })
    await mock.projects.setTrusted({ projectId: trusted.id, trusted: true })
    useStore.getState().dispatchEvent({ type: 'projects_changed', added: trusted.id } as NormalizedEvent)
    await useStore.getState().refreshProjects()
    expect(useStore.getState().projects[other.id]).toBeDefined()
    expect(useStore.getState().projects[trusted.id]).toBeDefined()
    expect(useStore.getState().trustAsk).toBeNull()

    const added = await mock.projects.add({ path: '/tmp/trust-assistant' })
    useStore.getState().dispatchEvent({ type: 'projects_changed', added: added.id } as NormalizedEvent)
    await vi.waitFor(() => expect(useStore.getState().trustAsk).toBe(added.id))
    expect(useStore.getState().projects[added.id]?.trusted).toBe(false)
    await useStore.getState().answerTrustAsk(true)
    expect(mock.trustCalls).toEqual([
      { projectId: trusted.id, trusted: true },
      { projectId: added.id, trusted: true },
    ])
  })
})

describe('a project\'s default model follows the tool (#107)', () => {
  const withDefaults = async (mock: MockPlatform, path: string, defaults: Record<string, { model: string | null; effort: string | null }>) => {
    const { id } = await mock.projects.add({ path })
    const proj = Object.assign(mock.projectsList.find((p) => p.id === id)!, { defaultModels: defaults, defaultTool: 'claude' as const })
    await mock.projects.setTrusted({ projectId: proj.id, trusted: true })
    return { ...proj, trusted: true }
  }

  it('a different tool receives only that tool\'s own memory — with none, nothing is sent at all', async () => {
    const mock = new MockPlatform()
    const proj = await withDefaults(mock, '/tmp/def-1', { claude: { model: 'opus', effort: 'high' } })
    await useStore.getState().attach(mock)

    await useStore.getState().createSession(proj.id, { tool: 'codex' })
    expect(mock.lastCreateParams?.tool).toBe('codex')
    expect(mock.lastCreateParams?.model).toBeUndefined()
    expect(mock.lastCreateParams?.effort).toBeUndefined()

    await useStore.getState().createSession(proj.id, { tool: 'claude' })
    expect(mock.lastCreateParams?.model).toBe('opus')
    expect(mock.lastCreateParams?.effort).toBe('high')
  })

  it('drops a model that tool no longer accepts', async () => {
    const mock = new MockPlatform()
    const proj = await withDefaults(mock, '/tmp/def-2', { codex: { model: 'gpt-5-retired', effort: 'high' } })
    await useStore.getState().attach(mock)

    await useStore.getState().createSession(proj.id, { tool: 'codex' })
    expect(mock.lastCreateParams?.model).toBeUndefined()
    expect(mock.lastCreateParams?.effort).toBeUndefined()
  })

  it("a full id the list names by an alias is kept, not dropped as unknown (#1989)", async () => {
    const mock = new MockPlatform()
    const proj = await withDefaults(mock, '/tmp/def-4', { claude: { model: 'claude-opus-5-5', effort: 'high' } })
    const real = mock.agents.models.bind(mock.agents)
    mock.agents.models = async (...a) => {
      const r = await real(...a)
      return { ...r, models: r.models.map((m) => (m.id === 'opus' ? { ...m, resolved: 'claude-opus-5-5' } : m)) }
    }
    await useStore.getState().attach(mock)

    await useStore.getState().createSession(proj.id, { tool: 'claude' })
    expect(mock.lastCreateParams?.model).toBe('claude-opus-5-5')
    expect(mock.lastCreateParams?.effort).toBe('high')
  })

  it('a model still on the list is sent as is', async () => {
    const mock = new MockPlatform()
    const proj = await withDefaults(mock, '/tmp/def-3', { codex: { model: 'gpt-5.6-terra', effort: 'medium' } })
    await useStore.getState().attach(mock)

    await useStore.getState().createSession(proj.id, { tool: 'codex' })
    expect(mock.lastCreateParams?.model).toBe('gpt-5.6-terra')
    expect(mock.lastCreateParams?.effort).toBe('medium')
  })
})

describe('new projects', () => {
  it('a project the host made (the Assistant, once approved) joins the list on projects_changed, after the ones there', async () => {
    const mock = new MockPlatform()
    await mock.projects.add({ path: '/tmp/old' })
    await useStore.getState().attach(mock)
    await vi.waitFor(() => expect(Object.values(useStore.getState().projects).map((p) => p.gitUnread)).toEqual([undefined]))
    const before = useStore.getState().projects
    const made = await mock.projects.create({ name: 'shop' })
    expect(Object.keys(useStore.getState().projects)).not.toContain(made.id)

    mock.emit({ type: 'projects_changed' } as NormalizedEvent)

    await vi.waitFor(() => expect(Object.keys(useStore.getState().projects)).toEqual([...Object.keys(before), made.id]))
    for (const id of Object.keys(before)) expect(useStore.getState().projects[id]).toBe(before[id])
  })

  it('a project the host made while the window was away joins the list on the reconnect: its projects_changed never comes again (#2163)', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    mock.setConnectionState('disconnected')
    const unheard = vi.spyOn(mock, 'emit').mockImplementation(() => {})
    const made = await mock.projects.create({ name: 'shop' })
    unheard.mockRestore()

    mock.setConnectionState('connected')

    await vi.waitFor(() => expect(useStore.getState().projects[made.id]).toBeDefined())
  })

  it('a setting another client wrote (trust, commands) replaces the listed value on projects_changed, and git stays as the window has it (#719)', async () => {
    const mock = new MockPlatform()
    const p = await mock.projects.add({ path: '/tmp/old' })
    await useStore.getState().attach(mock)
    const other = await mock.projects.add({ path: '/tmp/other' })
    mock.emit({ type: 'projects_changed' } as NormalizedEvent)
    await vi.waitFor(() => expect(useStore.getState().projects[other.id]).toBeDefined())
    const untouched = useStore.getState().projects[other.id]
    expect(useStore.getState().projects[p.id]?.trusted).toBe(false)
    await mock.projects.setTrusted({ projectId: p.id, trusted: true })
    await vi.waitFor(() => expect(useStore.getState().projects[p.id]?.trusted).toBe(true))
    const git = { branch: 'seen-here', changedFiles: 3, isRepo: true }
    useStore.setState((s) => ({ projects: { ...s.projects, [p.id]: { ...s.projects[p.id]!, git } } }))

    await mock.projects.setCommands({ projectId: p.id, commands: [{ command: 'pnpm dev' }] })
    mock.emit({ type: 'projects_changed' } as NormalizedEvent)

    await vi.waitFor(() => expect(useStore.getState().projects[p.id]?.commands).toEqual([{ command: 'pnpm dev' }]))
    expect(useStore.getState().projects[p.id]?.git).toEqual(git)
    expect(useStore.getState().projects[other.id]).toBe(untouched)
    expect(Object.keys(useStore.getState().projects)).toEqual([p.id, other.id])
  })

  function gatedList(mock: MockPlatform) {
    const real = mock.projects.list.bind(mock.projects)
    const gates: (() => void)[] = []
    let calls = 0
    mock.projects.list = async () => {
      calls++
      const answer = structuredClone(await real())
      await new Promise<void>((open) => gates.push(open))
      return answer
    }
    return { host: real, calls: () => calls, open: () => gates.splice(0).forEach((g) => g()), waiting: () => gates.length }
  }

  it('a list read that began before this window saved commands does not take the old list back over them (#719)', async () => {
    const mock = new MockPlatform()
    const p = await mock.projects.add({ path: '/tmp/old' })
    await useStore.getState().attach(mock)
    const list = gatedList(mock)
    const reading = useStore.getState().refreshProjects()
    await vi.waitFor(() => expect(list.waiting()).toBe(1))
    await useStore.getState().setProjectCommands(p.id, [{ command: 'pnpm dev' }])
    list.open()
    await vi.waitFor(() => expect(list.waiting()).toBe(1))
    expect(useStore.getState().projects[p.id]?.commands).toEqual([{ command: 'pnpm dev' }])
    list.open()
    await reading
    expect(list.calls()).toBe(2)
    expect(useStore.getState().projects[p.id]?.commands).toEqual([{ command: 'pnpm dev' }])
    expect((await list.host()).find((x) => x.id === p.id)?.commands).toEqual([{ command: 'pnpm dev' }])
  })

  it('a list read answering while this window\'s save is still out leaves the project alone, then reads it when the save is done (#719)', async () => {
    const mock = new MockPlatform()
    const p = await mock.projects.add({ path: '/tmp/old' })
    await useStore.getState().attach(mock)
    const realSet = mock.projects.setCommands.bind(mock.projects)
    let finishSave!: () => void
    mock.projects.setCommands = async ({ projectId: id, commands }) => {
      await new Promise<void>((done) => (finishSave = done))
      return realSet({ projectId: id, commands })
    }
    const saving = useStore.getState().setProjectCommands(p.id, [{ command: 'pnpm dev' }])
    await vi.waitFor(() => expect(finishSave).toBeTypeOf('function'))
    const list = gatedList(mock)
    const reading = useStore.getState().refreshProjects()
    await vi.waitFor(() => expect(list.waiting()).toBe(1))
    list.open()
    await reading
    expect(useStore.getState().projects[p.id]?.commands).toEqual([{ command: 'pnpm dev' }])
    const callsBefore = list.calls()
    finishSave()
    await saving
    await vi.waitFor(() => expect(list.calls()).toBe(callsBefore + 1))
    list.open()
    await vi.waitFor(() => expect(list.waiting()).toBe(0))
    expect(useStore.getState().projects[p.id]?.commands).toEqual([{ command: 'pnpm dev' }])
  })

  it('reads of the project list run one at a time, so an older answer cannot land after a newer one (#719)', async () => {
    const mock = new MockPlatform()
    const p = await mock.projects.add({ path: '/tmp/old' })
    await useStore.getState().attach(mock)
    const list = gatedList(mock)
    const first = useStore.getState().refreshProjects()
    await vi.waitFor(() => expect(list.waiting()).toBe(1))
    await mock.projects.setTrusted({ projectId: p.id, trusted: true })
    const second = useStore.getState().refreshProjects()
    await new Promise((r) => setTimeout(r, 30))
    expect(list.calls()).toBe(1)
    list.open()
    await vi.waitFor(() => expect(list.waiting()).toBe(1))
    expect(list.calls()).toBe(2)
    list.open()
    await Promise.all([first, second])
    expect(useStore.getState().projects[p.id]?.trusted).toBe(true)
  })

  it('createProject registers what the host made, and asks about trust only for a clone (#655, #999)', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const p = await useStore.getState().createProject('site')
    expect(p.path).toBe('/Users/you/Centralu/projects/site')
    expect(useStore.getState().projects[p.id]).toEqual(p)
    expect(useStore.getState().trustAsk).toBeNull()
    await expect(useStore.getState().createProject('site')).rejects.toThrow(/already in/)
    const clone = await useStore.getState().createProject('', undefined, null, { git: 'https://github.com/me/app.git' })
    expect(useStore.getState().trustAsk).toBe(clone.id)
  })
})

describe("a project whose folder is gone (#3331)", () => {
  async function shop(...asleep: string[]) {
    const mock = new MockPlatform()
    const { id } = await mock.projects.add({ path: '/tmp/shop' })
    for (const sid of asleep) mock.heldSessions.set(sid, sessionInfo(sid, { projectId: id, live: false, ...(sid === 'worktree' ? { worktree: { path: '/tmp/wt', branch: 'b' } } : {}) }))
    const row = () => mock.projectsList.find((p) => p.id === id)!
    row().folderMissing = true
    await useStore.getState().attach(mock)
    await useStore.getState().refreshProjects()
    return { mock, id, row, shown: () => useStore.getState().projects[id]! }
  }

  it('is shown as gone from the host answer on, and as there again once it is back', async () => {
    const { id, row, shown } = await shop()
    expect(shown().folderMissing).toBe(true)
    delete row().folderMissing
    await readProjectGit(id, useStore.setState, useStore.getState)
    expect(shown().folderMissing).toBeUndefined()
    row().folderMissing = true
    await readProjectGit(id, useStore.setState, useStore.getState)
    expect(shown().folderMissing).toBe(true)
  })

  it('wakes nothing when another window only trusts it', async () => {
    const { mock, id, shown } = await shop('one')
    useStore.setState({ view: 'grid', gridPanels: [sessionGridPanel('one')] })
    await mock.projects.setTrusted({ projectId: id, trusted: true })
    await useStore.getState().refreshProjects()
    await vi.waitFor(() => expect(shown().trusted).toBe(true))
    expect(mock.resumeCalls).toEqual([])
  })

  it('takes the folder chosen here, and wakes each of its sleeping sessions on the screen that ran in the old one, no other', async () => {
    const { mock, id, shown } = await shop('one', 'worktree', 'two', 'aside')
    useStore.setState({ view: 'grid', gridPanels: ['one', 'worktree', 'two'].map((sid) => sessionGridPanel(sid)) })

    await useStore.getState().setProjectFolder(id, '/tmp/store')

    expect(shown()).toMatchObject({ path: '/tmp/store', name: 'store' })
    expect(shown().folderMissing).toBeUndefined()
    await vi.waitFor(() => expect(mock.resumeCalls).toEqual(['one', 'two']))
  })

  it('wakes no sleeping session when the old folder is still there (#3383)', async () => {
    const { mock, id, row, shown } = await shop('one')
    delete row().folderMissing
    await readProjectGit(id, useStore.setState, useStore.getState)
    useStore.setState({ view: 'grid', gridPanels: [sessionGridPanel('one')] })
    await useStore.getState().setProjectFolder(id, '/tmp/store')
    expect(shown().path).toBe('/tmp/store')
    expect(mock.resumeCalls).toEqual([])
  })

  it('is not put back into the old folder by a list read before the choice', async () => {
    const { mock, id, shown } = await shop()
    const old = await mock.projects.list()
    let answer!: () => void
    vi.spyOn(mock.projects, 'list').mockImplementationOnce(() => new Promise((resolve) => (answer = () => resolve(old))))
    const read = useStore.getState().refreshProjects()
    await vi.waitFor(() => expect(answer).toBeDefined())
    const chosen = useStore.getState().setProjectFolder(id, '/tmp/store')
    await vi.waitFor(async () => expect((await mock.projects.list())[0]!.path).toBe('/tmp/store'))
    answer()
    await Promise.all([read, chosen])
    expect(shown().path).toBe('/tmp/store')
  })

  it('keeps the old folder when the choice is refused', async () => {
    const { id, shown } = await shop()
    await useStore.getState().addProject('/tmp/notes')
    await expect(useStore.getState().setProjectFolder(id, '/tmp/notes')).rejects.toThrow('is already the project notes')
    expect(shown()).toMatchObject({ path: '/tmp/shop', folderMissing: true })
  })

  it('takes over a folder another window chose as a row not yet read, and reads its git state again', async () => {
    const { mock, id, shown } = await shop()
    const list = mock.projects.list
    vi.spyOn(mock.projects, 'list').mockImplementation(async () => (await list()).map((p) => ({ ...p, git: null, gitUnread: true as const })))
    let answer!: () => void
    vi.spyOn(mock.projects, 'gitStatus').mockImplementation(async () => new Promise((resolve) => (answer = () => resolve({ ...shown(), git: { isRepo: true, branch: 'main', changedFiles: 0 } }))))
    await mock.projects.setFolder({ projectId: id, path: '/tmp/store' })
    await useStore.getState().refreshProjects()
    expect(shown()).toMatchObject({ path: '/tmp/store', name: 'store', gitUnread: true })
    expect(shown().folderMissing).toBeUndefined()
    const epoch = useStore.getState().gitEpoch[id] ?? 0
    await vi.waitFor(() => expect(answer).toBeDefined())
    expect(useStore.getState().gitEpoch[id]).toBe(epoch + 1)
    answer()
    await vi.waitFor(() => expect(shown().git?.branch).toBe('main'))
  })
})

describe('a project git count the host could not read (#850 review of item 10)', () => {
  it('keeps the last count instead of reading as no changes, and takes a known one again', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const project = { id: 'git-unknown', path: '/tmp/git-unknown', name: 'git-unknown', git: { branch: 'main', changedFiles: 3, isRepo: true } }
    useStore.setState((s) => ({ projects: { ...s.projects, [project.id]: project as never } }))
    const answer = vi.spyOn(mock.projects, 'gitStatus')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      answer.mockResolvedValueOnce({ ...project, git: { branch: '', changedFiles: 0, isRepo: true, unknown: true } } as never)
      useStore.getState().refreshProjectGit(project.id)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(useStore.getState().projects[project.id]!.git).toEqual(project.git)

      answer.mockResolvedValueOnce({ ...project, git: { branch: 'main', changedFiles: 10_000, isRepo: true, more: true } } as never)
      useStore.getState().refreshProjectGit(project.id)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(useStore.getState().projects[project.id]!.git).toEqual({ branch: 'main', changedFiles: 10_000, isRepo: true, more: true })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a failed reorder or command save puts back only what it changed (#842 item 3)', () => {
  function held() {
    let fail!: (e: Error) => void
    const p = new Promise<never>((_, reject) => (fail = reject))
    return { p, fail }
  }

  it('a failed session reorder keeps a session created and a state changed while it was out', async () => {
    const platform = new MockPlatform()
    const save = held()
    vi.spyOn(platform.sessions, 'reorder').mockReturnValue(save.p)
    useStore.setState({
      platform,
      sessions: { a: sessionInfo('a') as never, b: sessionInfo('b') as never },
    })

    const reordering = useStore.getState().reorderSessions('p1', ['b', 'a'])
    expect(Object.keys(useStore.getState().sessions)).toEqual(['b', 'a'])
    useStore.setState((st) => ({
      sessions: { ...st.sessions, a: { ...st.sessions.a!, state: 'working' }, c: sessionInfo('c') as never },
    }))
    save.fail(new Error('offline'))
    await reordering

    const st = useStore.getState()
    expect(Object.keys(st.sessions)).toEqual(['a', 'b', 'c'])
    expect(st.sessions.a!.state).toBe('working')
    expect(st.toast).toContain('offline')
  })

  it('a failed session reorder does not undo a later reorder that the host kept', async () => {
    const platform = new MockPlatform()
    const first = held()
    const spy = vi.spyOn(platform.sessions, 'reorder').mockReturnValueOnce(first.p).mockResolvedValueOnce(undefined as never)
    useStore.setState({ platform, sessions: { a: sessionInfo('a') as never, b: sessionInfo('b') as never, c: sessionInfo('c') as never } })

    const failing = useStore.getState().reorderSessions('p1', ['b', 'a', 'c'])
    await useStore.getState().reorderSessions('p1', ['c', 'b', 'a'])
    first.fail(new Error('offline'))
    await failing

    expect(spy).toHaveBeenCalledTimes(2)
    expect(Object.keys(useStore.getState().sessions)).toEqual(['c', 'b', 'a'])
  })

  it('a project reorder takes the order from its answer, and no row that changed while it was out (#3553)', async () => {
    const platform = new MockPlatform()
    let answer!: (rows: never) => void
    vi.spyOn(platform.projects, 'reorder').mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const git = { isRepo: true, branch: 'main', changedFiles: 0 }
    const project = (id: string) => ({ id, path: `/tmp/${id}`, name: id, commands: [], trusted: true, git }) as never
    useStore.setState({ platform, projects: { p1: project('p1'), p2: project('p2'), p3: project('p3') } })

    const reordering = useStore.getState().reorderProjects(['p3', 'p1'])
    expect(Object.keys(useStore.getState().projects)).toEqual(['p3', 'p1', 'p2'])
    useStore.setState((st) => ({ projects: { ...st.projects, p1: { ...st.projects.p1!, trusted: false, git: null } } }))
    answer([project('p3'), project('p1'), project('p2')] as never)
    await reordering

    expect(Object.keys(useStore.getState().projects)).toEqual(['p3', 'p1', 'p2'])
    expect(useStore.getState().projects.p1).toMatchObject({ trusted: false, git: null })
  })

  it('a failed project reorder does not bring back a project deleted while it was out', async () => {
    const platform = new MockPlatform()
    const save = held()
    vi.spyOn(platform.projects, 'reorder').mockReturnValue(save.p)
    const project = (id: string) => ({ id, path: `/tmp/${id}`, name: id, commands: [] }) as never
    useStore.setState({ platform, projects: { p1: project('p1'), p2: project('p2'), p3: project('p3') } })

    const reordering = useStore.getState().reorderProjects(['p3', 'p2', 'p1'])
    useStore.setState((st) => ({ projects: omitKey(st.projects, 'p2') }))
    save.fail(new Error('offline'))
    await reordering

    expect(Object.keys(useStore.getState().projects)).toEqual(['p1', 'p3'])
  })

  it('a failed project reorder does not undo a later reorder that the host kept', async () => {
    const platform = new MockPlatform()
    const first = held()
    const project = (id: string) => ({ id, path: `/tmp/${id}`, name: id, commands: [] }) as never
    const spy = vi
      .spyOn(platform.projects, 'reorder')
      .mockReturnValueOnce(first.p)
      .mockResolvedValueOnce([project('p3'), project('p2'), project('p1')] as never)
    useStore.setState({ platform, projects: { p1: project('p1'), p2: project('p2'), p3: project('p3') } })

    const failing = useStore.getState().reorderProjects(['p2', 'p1', 'p3'])
    await useStore.getState().reorderProjects(['p3', 'p2', 'p1'])
    first.fail(new Error('offline'))
    await failing

    expect(spy).toHaveBeenCalledTimes(2)
    expect(Object.keys(useStore.getState().projects)).toEqual(['p3', 'p2', 'p1'])
    expect(useStore.getState().toast).toContain('offline')
  })

  it('a failed command save puts back the list and keeps a rename made while it was out', async () => {
    const platform = new MockPlatform()
    const p = await platform.projects.add({ path: '/tmp/cmds' })
    await useStore.getState().attach(platform)
    const save = held()
    vi.spyOn(platform.projects, 'setCommands').mockReturnValue(save.p)

    const saving = useStore.getState().setProjectCommands(p.id, [{ command: 'pnpm dev' }])
    expect(useStore.getState().projects[p.id]?.commands).toEqual([{ command: 'pnpm dev' }])
    useStore.setState((st) => ({ projects: { ...st.projects, [p.id]: { ...st.projects[p.id]!, name: 'renamed' } } }))
    save.fail(new Error('disk full'))
    await saving

    expect(useStore.getState().projects[p.id]).toMatchObject({ name: 'renamed', commands: [] })
    expect(useStore.getState().toast).toContain('disk full')
  })

  it('a removal the host refuses ends on the list the host holds, also after another edit made while it was out (#2472)', async () => {
    const platform = new MockPlatform()
    const p = await platform.projects.add({ path: '/tmp/cmds-refused' })
    await platform.projects.setCommands({ projectId: p.id, commands: [{ command: 'pnpm dev' }] })
    await platform.commands.run({ projectId: p.id, command: 'pnpm dev', cols: 100, rows: 30 })
    platform.stopDoesNotEnd = true
    await useStore.getState().attach(platform)
    const real = platform.projects.setCommands
    let answer = () => {}
    vi.spyOn(platform.projects, 'setCommands')
      .mockImplementationOnce(real)
      .mockImplementationOnce(async (...args) => {
        await new Promise<void>((resolve) => (answer = resolve))
        return real(...args)
      })

    const removing = useStore.getState().setProjectCommands(p.id, [])
    const adding = useStore.getState().setProjectCommands(p.id, [{ command: 'pnpm lint' }])
    await removing
    answer()
    await adding

    await vi.waitFor(() => expect(useStore.getState().projects[p.id]?.commands).toEqual([{ command: 'pnpm dev' }]))
    expect(useStore.getState().toast).toContain('pnpm dev did not stop, so it stays on the list')
  })

  it('a failed command save does not bring back a project removed while it was out', async () => {
    const platform = new MockPlatform()
    const p = await platform.projects.add({ path: '/tmp/cmds-gone' })
    await useStore.getState().attach(platform)
    const save = held()
    vi.spyOn(platform.projects, 'setCommands').mockReturnValue(save.p)

    const saving = useStore.getState().setProjectCommands(p.id, [{ command: 'pnpm dev' }])
    useStore.setState((st) => ({ projects: omitKey(st.projects, p.id) }))
    save.fail(new Error('disk full'))
    await saving

    expect(useStore.getState().projects[p.id]).toBeUndefined()
  })
})
