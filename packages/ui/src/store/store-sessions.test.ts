/**
 * Store tests: sessions' facts, waking, deleting and the session archive. Ports go through `MockPlatform`.
 * The `pendingEvents` pen is module state that tests cannot clear, so each test uses its own session id.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent, SessionInfo } from '@cc/protocol'
import { sessionGridPanel } from '@cc/core'
// eslint-disable-next-line no-restricted-imports -- the runtime ui knows only ports, but tests are contractually required to use MockPlatform instead of ad-hoc mocking (see the header of platform/src/mock/index.ts)
import { MockPlatform } from '@cc/platform/mock'
import { newSessionProjectOf, useStore } from './store.js'
import { delta, resetStore, sessionInfo, trustedProject } from './store.test-helpers.js'

beforeEach(resetStore)

/*
 * The while-alive facts (approval, questions, activity, limit, usage) live in the host's memory. Not taken from the list
 * on reconnect or restart, a session sits at waiting_approval with no card, and the approval never shows (measured).
 */
describe('inheriting while-alive facts', () => {
  const approval = {
    requestId: 'req-9',
    detail: { kind: 'command' as const, command: 'rm -rf node_modules', cwd: '/tmp' },
  }

  it('attach carries the host\'s pendingApproval into the session summary', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('lf-s1', sessionInfo('lf-s1', { state: 'waiting_approval', pendingApproval: approval }))

    await useStore.getState().attach(mock)

    const s = useStore.getState().sessions['lf-s1']!
    expect(s.state).toBe('waiting_approval')
    expect(s.pendingApproval).toEqual(approval)
  })

  it('the reconnect merge treats the host\'s approval state as the source of truth — a resolved one is cleared', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('lf-s2', sessionInfo('lf-s2', { state: 'waiting_approval', pendingApproval: approval }))
    await useStore.getState().attach(mock)
    expect(useStore.getState().sessions['lf-s2']!.pendingApproval).toEqual(approval)

    // The approval was resolved from another window while disconnected — it is no longer in the host's list
    const resolved = { ...mock.sessions.get('lf-s2')!, state: 'idle' as const, pendingApproval: null }
    mock.sessions.set('lf-s2', resolved)
    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')

    await vi.waitFor(() => expect(useStore.getState().sessions['lf-s2']!.pendingApproval).toBeNull())
  })
})

/*
 * A cold start that takes only `effort` off the list and lets initialSession's defaults fill the rest shows
 * "Default · Normal" under the composer, so this checks every stored setting at once.
 */
describe('inheriting stored session settings (issue #37)', () => {
  const stored = {
    model: 'claude-fable-5[1m]',
    effort: 'high',
    permissionPreset: 'auto' as const,
    worktree: { path: '/tmp/wt/feature', branch: 'feature' },
  }

  it('reopening the app leaves the model, effort, permissions and worktree the host gave untouched', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('ss-s1', sessionInfo('ss-s1', stored))

    await useStore.getState().attach(mock)

    expect(useStore.getState().sessions['ss-s1']).toMatchObject(stored)
  })

  it('the reconnect merge yields the same values — both paths build the same summary', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)

    // A session created in another window while disconnected — the merge registers it for the first time
    mock.sessions.set('ss-s2', sessionInfo('ss-s2', stored))
    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')

    await vi.waitFor(() => expect(useStore.getState().sessions['ss-s2']).toMatchObject(stored))
  })
})

// A rename shows at once; a refused one goes back to the old name and says so in a toast (#2786).
describe('renaming a session (issue #5)', () => {
  it('a success changes the name and locks auto-naming', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('rn-s1', sessionInfo('rn-s1'))
    await useStore.getState().attach(mock)

    await useStore.getState().rename('rn-s1', '  Guard MCP  ')

    expect(useStore.getState().sessions['rn-s1']).toMatchObject({ name: 'Guard MCP', autoNamed: false })
    expect(useStore.getState().toast).toBeNull()
  })

  it('a failure leaves the name untouched and reports it as a toast', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('rn-s2', sessionInfo('rn-s2', { name: 'old name' }))
    await useStore.getState().attach(mock)
    // The host refuses — the actual path is renaming after the session has already disappeared
    mock.sessions.delete('rn-s2')

    await useStore.getState().rename('rn-s2', 'new name')

    expect(useStore.getState().sessions['rn-s2']!.name).toBe('old name')
    expect(useStore.getState().toast).toMatch(/Could not rename/)
  })

  it('shows the new name before the host answers (#2786)', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('rn-s4', sessionInfo('rn-s4', { name: 'old name' }))
    await useStore.getState().attach(mock)
    mock.agents.rename = () => new Promise(() => {})

    void useStore.getState().rename('rn-s4', 'new name')

    expect(useStore.getState().sessions['rn-s4']).toMatchObject({ name: 'new name', autoNamed: false })
  })

  it('a refusal does not undo a name the host set since', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('rn-s5', sessionInfo('rn-s5', { name: 'old name' }))
    await useStore.getState().attach(mock)
    let refuse: (e: Error) => void = () => {}
    mock.agents.rename = () => new Promise((_, no) => (refuse = no))

    const renaming = useStore.getState().rename('rn-s5', 'mine')
    expect(useStore.getState().sessions['rn-s5']!.name).toBe('mine')
    useStore.setState((st) => ({ sessions: { ...st.sessions, 'rn-s5': { ...st.sessions['rn-s5']!, name: 'theirs' } } }))
    refuse(new Error('gone'))
    await renaming

    expect(useStore.getState().sessions['rn-s5']!.name).toBe('theirs')
    expect(useStore.getState().toast).toMatch(/Could not rename/)
  })

  it('an empty name is never sent, and is reported right there', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('rn-s3', sessionInfo('rn-s3', { name: 'old name' }))
    await useStore.getState().attach(mock)

    await useStore.getState().rename('rn-s3', '   ')

    expect(useStore.getState().sessions['rn-s3']!.name).toBe('old name')
    expect(useStore.getState().toast).toMatch(/empty/i)
  })
})

describe('wake — silently waking along the focus path', () => {
  it('wakes a sleeping session and marks it live', async () => {
    const platform = new MockPlatform()
    const s = await platform.agents.createSession({ projectId: 'p1', cwd: '/tmp/p1', tool: 'claude', permissionPreset: 'ask' })
    useStore.setState({ platform, sessions: { [s.id]: { ...s, live: false } as never } })

    await useStore.getState().wake(s.id)
    expect(useStore.getState().sessions[s.id]?.live).toBe(true)
    expect(useStore.getState().toast).toBeNull()
  })

  it('a wake failure is left in wakeError, not raised as a toast', async () => {
    const platform = new MockPlatform()
    const s = await platform.agents.createSession({ projectId: 'p1', cwd: '/tmp/p1', tool: 'claude', permissionPreset: 'ask' })
    platform.unresumable.add(s.id)
    useStore.setState({ platform, sessions: { [s.id]: { ...s, live: false } as never } })

    await useStore.getState().wake(s.id)
    expect(useStore.getState().toast).toBeNull()
    expect(useStore.getState().sessions[s.id]?.live).toBe(false)
    expect(useStore.getState().wakeError[s.id]).toBeTruthy()
  })

  it('does nothing at all if it is already alive', async () => {
    const platform = new MockPlatform()
    const s = await platform.agents.createSession({ projectId: 'p1', cwd: '/tmp/p1', tool: 'claude', permissionPreset: 'ask' })
    const spy = vi.spyOn(platform.agents, 'resumeSession')
    useStore.setState({ platform, sessions: { [s.id]: { ...s, live: true } as never } })

    await useStore.getState().wake(s.id)
    expect(spy).not.toHaveBeenCalled()
  })
})

// Woken by use, not by being seen: waking every grid panel at startup, or every session clicked through, would start
// processes nobody types to (the host sleeps idle sessions after 15 minutes).
describe('waking a sleeping session (#568)', () => {
  it('the grid\'s sleeping panels stay asleep when the app comes up', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('warm-a', sessionInfo('warm-a', { live: false }))
    mock.sessions.set('warm-b', sessionInfo('warm-b', { live: false }))
    await mock.agents.setGridView(['warm-a', 'warm-b'].map(sessionGridPanel))
    await useStore.getState().attach(mock)
    await new Promise((r) => setTimeout(r, 50))
    expect(mock.resumeCalls).toEqual([])
    expect(useStore.getState().sessions['warm-a']!.live).toBe(false)
  })

  it('selecting a sleeping session shows it without waking it; its composer taking the keyboard does (wake)', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('nap', sessionInfo('nap', { live: false }))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('nap')
    await new Promise((r) => setTimeout(r, 50))
    expect(mock.resumeCalls).toEqual([])
    await useStore.getState().wake('nap')
    expect(mock.resumeCalls).toEqual(['nap'])
    expect(useStore.getState().sessions['nap']!.live).toBe(true)
  })

  it('a message to a sleeping session reads as waking until the host has resumed it, then live', async () => {
    const mock = new MockPlatform()
    mock.wakeDelayMs = 60
    mock.sessions.set('nap', sessionInfo('nap', { live: false }))
    await useStore.getState().attach(mock)
    const sent = useStore.getState().send('nap', 'hello again')
    expect(useStore.getState().resuming['nap']).toBe(true)
    await sent
    expect(useStore.getState().resuming['nap']).toBeUndefined()
    expect(useStore.getState().sessions['nap']!.live).toBe(true)
  })

  it('the host putting a session to sleep, or waking it for someone else, reaches every window', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('s', sessionInfo('s'))
    await useStore.getState().attach(mock)
    mock.emit({ type: 'session_live', sessionId: 's', live: false, reason: 'asleep' })
    await vi.waitFor(() => expect(useStore.getState().sessions['s']!.live).toBe(false))
    mock.emit({ type: 'session_live', sessionId: 's', live: true })
    await vi.waitFor(() => expect(useStore.getState().sessions['s']!.live).toBe(true))
  })
})

describe('the command run ledger (#60, moved into the terminal panel)', () => {
  it('runCommand records a run under its project and command, and an exit event records the outcome', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const p = await useStore.getState().addProject('/tmp/cmd')

    await useStore.getState().runCommand(p.id, 'pnpm dev')
    let r = useStore.getState().commandRuns[p.id]!['pnpm dev']!
    expect(r.running).toBe(true)

    // The dev server dies — the runId rides in the terminalId slot and the exit arrives
    mock.exitCommand(p.id, 'pnpm dev', 1)
    r = useStore.getState().commandRuns[p.id]!['pnpm dev']!
    expect(r.running).toBe(false)
    expect(r.exitCode).toBe(1)
  })

  it('a shell terminal\'s exit never touches the ledger — only a known runId is recorded as an outcome', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const p = await useStore.getState().addProject('/tmp/cmd2')
    await useStore.getState().runCommand(p.id, 'pnpm dev')

    // An unknown terminalId (a shell terminal dying)
    mock.emitTerminalExit('shell-1', 0)
    expect(useStore.getState().commandRuns[p.id]!['pnpm dev']!.running).toBe(true)

    // A known runId on the same channel records the outcome, so the ignore above is not vacuous
    mock.emitTerminalExit(useStore.getState().commandRuns[p.id]!['pnpm dev']!.runId, 0)
    expect(useStore.getState().commandRuns[p.id]!['pnpm dev']!.running).toBe(false)
  })

  it('loadCommandRuns projects the host\'s ledger — a running command stays visible even after a UI reload', async () => {
    const mock = new MockPlatform()
    // A run already running on the host, unbeknownst to the UI (the store)
    const p0 = await mock.projects.add('/tmp/cmd3')
    await mock.commands.run(p0.id, 'pnpm dev', 80, 24)

    await useStore.getState().attach(mock)
    expect(useStore.getState().commandRuns[p0.id]).toBeUndefined()
    await useStore.getState().loadCommandRuns(p0.id)
    expect(useStore.getState().commandRuns[p0.id]!['pnpm dev']!.running).toBe(true)
  })

  it('a stop that fails says so, as a run that fails does', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const p = await useStore.getState().addProject('/tmp/cmd-stop-fail')
    mock.commands.stop = async () => {
      throw new Error('the process is gone')
    }
    await useStore.getState().stopCommand(p.id, 'pnpm dev')
    expect(useStore.getState().toast).toBe('Could not stop: the process is gone')
  })

  it('stopCommand\'s outcome also comes back as an exit event (130 = the SIGINT convention)', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const p = await useStore.getState().addProject('/tmp/cmd4')
    await useStore.getState().runCommand(p.id, 'pnpm dev')

    await useStore.getState().stopCommand(p.id, 'pnpm dev')
    const r = useStore.getState().commandRuns[p.id]!['pnpm dev']!
    expect(r.running).toBe(false)
    expect(r.exitCode).toBe(130)
  })
})

// A post-await `set` spreading `{ ...s.sessions[id]!, … }` after `session_deleted` revives a nearly empty row, and code
// that iterates every session breaks on it.
describe('a session deleted while awaited is never revived (#163)', () => {
  function stalled<T>() {
    let resolve!: (v: T) => void
    const p = new Promise<T>((r) => (resolve = r))
    return { p, resolve }
  }

  it('if deleted while waking, the wake response never recreates the row', async () => {
    const platform = new MockPlatform()
    const s = await platform.agents.createSession({ projectId: 'p1', cwd: '/tmp/p1', tool: 'claude', permissionPreset: 'ask' })
    const wake = stalled<{ session: SessionInfo; resumed: boolean; reason?: string }>()
    vi.spyOn(platform.agents, 'resumeSession').mockReturnValue(wake.p as never)
    useStore.setState({ platform, sessions: { [s.id]: { ...s, live: false } as never } })

    const waking = useStore.getState().wake(s.id)
    useStore.getState().dispatchEvent({ type: 'session_deleted', sessionId: s.id } as NormalizedEvent)
    wake.resolve({ session: s, resumed: false, reason: 'The session was deleted while waking' })
    await waking

    expect(useStore.getState().sessions[s.id]).toBeUndefined()
    expect(useStore.getState().wakeError[s.id]).toBeUndefined()
  })

  it('a deletion while waiting for the mark-as-read call never throws and never creates a row', async () => {
    const platform = new MockPlatform()
    const s = await platform.agents.createSession({ projectId: 'p1', cwd: '/tmp/p1', tool: 'claude', permissionPreset: 'ask' })
    const mark = stalled<void>()
    vi.spyOn(platform.agents, 'markRead').mockReturnValue(mark.p as never)
    useStore.setState({ platform, sessions: { [s.id]: { ...s, lastSeq: 5, lastReadSeq: 0 } as never } })

    const marking = useStore.getState().markRead(s.id)
    useStore.getState().dispatchEvent({ type: 'session_deleted', sessionId: s.id } as NormalizedEvent)
    mark.resolve()
    await marking

    expect(useStore.getState().sessions[s.id]).toBeUndefined()
  })

  it('a deleted session\'s notification card and per-session baggage disappear along with it', () => {
    const id = 'del-163'
    useStore.setState({
      sessions: { [id]: { ...sessionInfo(id) } as never },
      notices: [{ sessionId: id, kind: 'done', name: id, at: 1 }, { sessionId: 'other', kind: 'done', name: 'other', at: 2 }],
      history: { [id]: { oldestSeq: 1, more: false, loading: false } },
      drafts: { [id]: { text: 'text being written' } as never },
      stickToBottom: { [id]: true },
      wakeError: { [id]: { reason: 'x' } },
      wakeLocked: { [id]: true },
    })
    useStore.getState().dispatchEvent({ type: 'session_deleted', sessionId: id } as NormalizedEvent)

    const st = useStore.getState()
    expect(st.notices.map((n) => n.sessionId)).toEqual(['other'])
    expect([st.history[id], st.drafts[id], st.stickToBottom[id], st.wakeError[id], st.wakeLocked[id]]).toEqual([
      undefined, undefined, undefined, undefined, undefined,
    ])
  })

  // #378: the host deletes an app's agent session once its run is over
  it('a draft with words in it survives its session\'s deletion, to be copied', () => {
    const id = 'del-draft-378'
    useStore.setState({
      sessions: { [id]: { ...sessionInfo(id, { name: 'Notes · agent 10:02', appId: 'notes' }) } as never, empty: { ...sessionInfo('empty') } as never },
      drafts: { [id]: { text: 'and also check the\nsecond list', attachments: [] }, empty: { text: '   ', attachments: [] } },
    })
    useStore.getState().dispatchEvent({ type: 'session_deleted', sessionId: id } as NormalizedEvent)
    useStore.getState().dispatchEvent({ type: 'session_deleted', sessionId: 'empty' } as NormalizedEvent)

    expect(useStore.getState().drafts[id]).toBeUndefined()
    expect(useStore.getState().keptDrafts).toEqual([{ sessionId: id, name: 'Notes · agent 10:02', text: 'and also check the\nsecond list' }])
    useStore.getState().dismissKeptDraft(id)
    expect(useStore.getState().keptDrafts).toEqual([])
  })

  it('a message that failed to send and went back to the draft survives the session\'s deletion', async () => {
    const s = 'del-sent-378'
    const mock = new MockPlatform()
    mock.sessions.set(s, sessionInfo(s, { appId: 'notes' }))
    await useStore.getState().attach(mock)
    vi.spyOn(mock.agents, 'send').mockRejectedValue(new Error('The session was deleted'))

    await useStore.getState().send(s, 'a sentence that must not be lost')
    expect(useStore.getState().drafts[s]?.text).toBe('a sentence that must not be lost')
    useStore.getState().dispatchEvent({ type: 'session_deleted', sessionId: s } as NormalizedEvent)

    expect(useStore.getState().keptDrafts.map((d) => d.text)).toEqual(['a sentence that must not be lost'])
  })
})

/*
 * An opened app-agent session stays the person's (#378). markRead sends nothing with nothing unread, and the
 * app's request is read as it arrives, so the host would not hear "opened" and a short run would delete it on screen.
 */
describe('an app-agent session on screen', () => {
  it('tells the host it is open even with nothing unread, without moving the read position', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('open-378', sessionInfo('open-378', { appId: 'notes', lastSeq: 1, lastReadSeq: 1 }))
    mock.sessions.set('plain-378', sessionInfo('plain-378', { lastSeq: 1, lastReadSeq: 1 }))
    await useStore.getState().attach(mock)
    const marked = vi.spyOn(mock.agents, 'markRead')

    await useStore.getState().markOpened('open-378')
    await useStore.getState().markOpened('plain-378')

    expect(marked.mock.calls).toEqual([['open-378', 1]])
  })
})

// A lock found after a slow background resume handed the session back (#168 item 5): taken as adapter_crashed, the
// session stays "live" on screen and the note that it is open elsewhere, drawn only from the wake result, never appears.
describe('a late lock error says the conversation is locked (#168)', () => {
  it('the session turns dormant with the reason and the lock, and the marker does not speak of a turn', () => {
    const id = 'late-lock-168'
    useStore.setState({ sessions: { [id]: { ...sessionInfo(id), live: true } as never }, chat: {}, wakeError: {}, wakeLocked: {} })
    useStore.getState().dispatchEvent({
      type: 'error',
      sessionId: id,
      seq: 7,
      error: { code: 'conversation_locked', message: 'This conversation is already open elsewhere', retryable: true },
    } as NormalizedEvent)

    const st = useStore.getState()
    expect(st.sessions[id]!.live).toBe(false)
    expect(st.wakeLocked[id]).toBe(true)
    // The line gives the reason, so the note under the composer does not (#2360)
    expect(st.wakeError[id]).toEqual({ reason: 'This conversation is already open elsewhere', saidByLine: true })
    expect(st.chat[id]!.map((i) => (i as { text?: string }).text)).toEqual([
      'Could not open this conversation — This conversation is already open elsewhere',
    ])
  })

  it('a wake after it writes no line, so the note says its reason again (#2360)', async () => {
    const platform = new MockPlatform()
    const s = await platform.agents.createSession({ projectId: 'p1', cwd: '/tmp/p1', tool: 'claude', permissionPreset: 'ask' })
    useStore.setState({ platform, sessions: { [s.id]: { ...s, live: true } as never } })
    useStore.getState().dispatchEvent({
      type: 'error',
      sessionId: s.id,
      seq: 4,
      error: { code: 'conversation_locked', message: 'This conversation is already open elsewhere', retryable: true },
    })
    expect(useStore.getState().wakeError[s.id]?.saidByLine).toBe(true)

    platform.unresumable.add(s.id)
    await useStore.getState().wake(s.id)
    const error = useStore.getState().wakeError[s.id]
    expect(error?.reason).toBeTruthy()
    expect(error?.saidByLine).toBeUndefined()
  })

  it('any other error leaves the session live and marks no lock', () => {
    const id = 'other-error-168'
    useStore.setState({ sessions: { [id]: { ...sessionInfo(id), live: true } as never }, chat: {}, wakeError: {}, wakeLocked: {} })
    useStore.getState().dispatchEvent({
      type: 'error',
      sessionId: id,
      seq: 3,
      error: { code: 'internal', message: 'boom', retryable: true },
    } as NormalizedEvent)

    const st = useStore.getState()
    expect(st.sessions[id]!.live).toBe(true)
    expect(st.wakeLocked[id]).toBeUndefined()
  })
})

/*
 * `sessions.list` and `session_created` read tolerantly (`parseTolerant`, #384): an unknown value costs that value only.
 * Parsed strictly, one new word would leave a session the host made out of the sidebar until a reconnect lists it.
 */
describe('a session a newer host created', () => {
  it('is added from session_created even with a value this build does not know, as the session list would', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const newer = { ...sessionInfo('newer-made'), permissionPreset: 'plan-only', laterField: { a: 1 } }
    useStore.getState().dispatchEvent({ type: 'session_created', sessionId: newer.id, session: newer } as unknown as NormalizedEvent)
    expect(useStore.getState().sessions['newer-made']).toMatchObject({ id: 'newer-made', name: newer.name })
  })

  it('is not added from a session_created that carries no session', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    useStore.getState().dispatchEvent({ type: 'session_created', sessionId: 'no-record', session: 'not a session' } as unknown as NormalizedEvent)
    expect(useStore.getState().sessions['no-record']).toBeUndefined()
  })
})

// A handoff moves the original's children to its successor (#1475); `session_owner` rehangs them without a reconnect.
describe('a child that changed owner (#693)', () => {
  it('takes the owner the host names', async () => {
    const mock = new MockPlatform()
    const p = await trustedProject(mock, '/tmp/owner-a')
    await useStore.getState().attach(mock)
    const child = await mock.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    useStore.getState().dispatchEvent({ type: 'session_created', sessionId: child.id, session: child } as NormalizedEvent)
    useStore.setState((st) => ({ sessions: { ...st.sessions, [child.id]: { ...st.sessions[child.id]!, askedBy: 'old-parent', parentSessionId: 'old-parent' } } }))
    expect(useStore.getState().sessions[child.id]).toMatchObject({ askedBy: 'old-parent', parentSessionId: 'old-parent' })
    useStore.getState().dispatchEvent({ type: 'session_owner', sessionId: child.id, askedBy: 'heir', parentSessionId: null } as NormalizedEvent)
    expect(useStore.getState().sessions[child.id]).toMatchObject({ askedBy: 'heir', parentSessionId: null })
    // A session this window does not know is not created by it
    useStore.getState().dispatchEvent({ type: 'session_owner', sessionId: 'unknown', askedBy: 'heir', parentSessionId: null } as NormalizedEvent)
    expect(useStore.getState().sessions.unknown).toBeUndefined()
  })
})

// A user-folder app's builder moves with its folder when it becomes a project; the host says it again with session_created.
describe('a session moved into a project (#1141)', () => {
  it('session_created for a session this window holds takes its new project and nothing else', async () => {
    const mock = new MockPlatform()
    const p = await trustedProject(mock, '/tmp/app-project')
    await useStore.getState().attach(mock)
    const s = await mock.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    useStore.getState().dispatchEvent({ type: 'session_created', sessionId: s.id, session: { ...s, projectId: null } } as NormalizedEvent)
    useStore.setState((st) => ({ sessions: { ...st.sessions, [s.id]: { ...st.sessions[s.id]!, projectId: null, name: 'Mine · builder' } } }))
    useStore.getState().dispatchEvent({ type: 'session_created', sessionId: s.id, session: { ...s, name: 'From the host' } } as NormalizedEvent)
    expect(useStore.getState().sessions[s.id]).toMatchObject({ projectId: p.id, name: 'Mine · builder' })
  })
})

/*
 * Deleting says where the session went; a restore puts it back with any project it registered again, since a row under
 * a project the sidebar does not have is drawn nowhere.
 */
describe('the session archive (#204)', () => {
  // Nothing brings an archived session back, so its toast carries no action
  it.each(['deleteSession', 'archiveSession'] as const)('%s says where the session went, with no action on the toast', async (how) => {
    const mock = new MockPlatform()
    const p = await trustedProject(mock, `/tmp/trash-${how}`)
    await useStore.getState().attach(mock)
    const s = await mock.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    // Made in the window it is starred, which the archive refuses (#2633): the person took the star off
    await mock.agents.setStarred(s.id, false)
    useStore.getState().dispatchEvent({ type: 'session_created', sessionId: s.id, session: s } as NormalizedEvent)
    // An earlier toast's action does not ride on the archive's
    useStore.getState().setToast('Restored x to the version from today', { label: 'Undo', run: () => {} })

    if (how === 'deleteSession') await useStore.getState().deleteSession(s.id)
    else expect(await useStore.getState().archiveSession(s.id, false, false)).toBeNull()
    expect(useStore.getState().sessions[s.id]).toBeUndefined()
    expect(useStore.getState().toast).toBe(`Archived ${s.name} · Settings → Archive keeps it`)
    expect(useStore.getState().toastAction).toBeNull()
  })
})

describe('the archive dialog (#1589) and a toast\'s action (#1512)', () => {
  it('says nothing of Undo when a toast is said with no action, and clears it when put away', () => {
    useStore.getState().setToast('Archived x', { label: 'Undo', run: () => {} })
    expect(useStore.getState().toastAction?.label).toBe('Undo')
    useStore.getState().setToast('Could not do that')
    expect(useStore.getState().toastAction).toBeNull()
    useStore.getState().setToast('Archived y', { label: 'Undo', run: () => {} })
    useStore.getState().setToast(null)
    expect(useStore.getState().toastAction).toBeNull()
  })

  async function oneSession(path: string) {
    const mock = new MockPlatform()
    const p = await trustedProject(mock, path)
    await useStore.getState().attach(mock)
    const s = await mock.agents.createSession({ projectId: p.id, cwd: p.path, tool: 'claude', permissionPreset: 'ask' })
    // Made in the window it is starred, which the archive refuses (#2633): the person took the star off
    await mock.agents.setStarred(s.id, false)
    useStore.getState().dispatchEvent({ type: 'session_created', sessionId: s.id, session: s })
    return { mock, p, s }
  }

  // #1589: the first Archive asks the host (read, then move) with the conversation-file box as left; its lines are shown,
  // and only the next Archive moves anyway
  const bin = (mock: MockPlatform) => (mock as unknown as { trashBin: Map<string, { removeExternal: boolean }> }).trashBin

  it('archives at the first Archive when the host finds nothing it holds would be lost, with the file box as the person left it (ticked or not)', async () => {
    for (const box of [true, false]) {
      const { mock, s } = await oneSession(`/tmp/archive-a-${box}`)
      const asked = vi.spyOn(mock.agents, 'archiveIfAtRest')
      const deleted = vi.spyOn(mock.agents, 'deleteSession')
      expect(await useStore.getState().archiveSession(s.id, false, box)).toBeNull()
      expect(asked).toHaveBeenCalledWith(s.id, box)
      expect(deleted).not.toHaveBeenCalled()
      expect(useStore.getState().sessions[s.id]).toBeUndefined()
      expect(useStore.getState().toastAction).toBeNull()
      expect(bin(mock).get(s.id)?.removeExternal).toBe(box)
    }
  })

  it('gives the host lines back and moves nothing when the archive would lose something; deleteSession is the next step', async () => {
    const { mock, s } = await oneSession('/tmp/archive-c')
    const lines = ['A session it started owes it a report; it will not be told, and the report is dropped.']
    const asked = vi.spyOn(mock.agents, 'archiveIfAtRest').mockResolvedValue({ archived: false, asks: lines })
    const deleted = vi.spyOn(mock.agents, 'deleteSession')
    expect(await useStore.getState().archiveSession(s.id, false, false)).toEqual(lines)
    expect(asked).toHaveBeenCalledWith(s.id, false)
    expect(useStore.getState().sessions[s.id]).toBeDefined()
    expect(useStore.getState().toast).toBeNull()
    expect(deleted).not.toHaveBeenCalled()
    await useStore.getState().deleteSession(s.id, false, false)
    expect(deleted).toHaveBeenCalledWith(s.id, false, false)
    expect(useStore.getState().sessions[s.id]).toBeUndefined()
  })

  it('moves nothing and gives no lines when the session is not at rest: the dialog then archives on the answer it has', async () => {
    const { mock, s } = await oneSession('/tmp/archive-d')
    const asked = vi.spyOn(mock.agents, 'archiveIfAtRest').mockResolvedValue({ archived: false, asks: [] })
    const deleted = vi.spyOn(mock.agents, 'deleteSession')
    expect(await useStore.getState().archiveSession(s.id, false, false)).toEqual([])
    expect(asked).toHaveBeenCalledWith(s.id, false)
    expect(deleted).not.toHaveBeenCalled()
    expect(useStore.getState().sessions[s.id]).toBeDefined()
  })

  it('says why when the host check fails, and moves nothing', async () => {
    const { mock, s } = await oneSession('/tmp/archive-e')
    const asked = vi.spyOn(mock.agents, 'archiveIfAtRest').mockRejectedValue(new Error('link lost'))
    const deleted = vi.spyOn(mock.agents, 'deleteSession')
    expect(await useStore.getState().archiveSession(s.id, false, false)).toBeNull()
    expect(asked).toHaveBeenCalledWith(s.id, false)
    expect(useStore.getState().toast).toBe('Could not archive: link lost')
    expect(deleted).not.toHaveBeenCalled()
    expect(useStore.getState().sessions[s.id]).toBeDefined()
  })

  // #1595: with the worktree deleted too the host's check cannot move the session
  it('with the worktree deleted too, reads the losses, gives them back and moves nothing', async () => {
    const { mock, s } = await oneSession('/tmp/archive-w1')
    const lines = ['A session it started owes it a report; it will not be told, and the report is dropped.']
    const read = vi.spyOn(mock.agents, 'archiveLosses').mockResolvedValue(lines)
    const quick = vi.spyOn(mock.agents, 'archiveIfAtRest')
    const deleted = vi.spyOn(mock.agents, 'deleteSession')
    expect(await useStore.getState().archiveSession(s.id, true, true)).toEqual(lines)
    expect(read).toHaveBeenCalledWith(s.id)
    expect(quick).not.toHaveBeenCalled()
    expect(deleted).not.toHaveBeenCalled()
    expect(useStore.getState().sessions[s.id]).toBeDefined()
  })

  it('with the worktree deleted too, gives no lines when there is nothing to list, and moves nothing: the dialog moves it if it is still open', async () => {
    const { mock, s } = await oneSession('/tmp/archive-w2')
    const read = vi.spyOn(mock.agents, 'archiveLosses').mockResolvedValue([])
    const deleted = vi.spyOn(mock.agents, 'deleteSession')
    expect(await useStore.getState().archiveSession(s.id, true, false)).toEqual([])
    expect(read).toHaveBeenCalledWith(s.id)
    expect(deleted).not.toHaveBeenCalled()
    expect(useStore.getState().sessions[s.id]).toBeDefined()
  })

  it('with the worktree deleted too, a failed read moves nothing and says why', async () => {
    const { mock, s } = await oneSession('/tmp/archive-w4')
    vi.spyOn(mock.agents, 'archiveLosses').mockRejectedValue(new Error('link lost'))
    const deleted = vi.spyOn(mock.agents, 'deleteSession')
    expect(await useStore.getState().archiveSession(s.id, true, true)).toBeNull()
    expect(useStore.getState().toast).toBe('Could not archive: link lost')
    expect(deleted).not.toHaveBeenCalled()
    expect(useStore.getState().sessions[s.id]).toBeDefined()
  })
})

/** Where the palette's "New session" starts one (#529): where the person is, then where they were */
describe('newSessionProjectOf (#529)', () => {
  const projects = { p1: { id: 'p1' } as never, p2: { id: 'p2' } as never, p3: { id: 'p3' } as never }
  const sessions = { a: { id: 'a', projectId: 'p2' } as never, orch: { id: 'orch', projectId: null } as never }
  const base = { view: 'focus' as const, focusedSessionId: null, focusedProjectId: null, focusedApp: null, projects, sessions }

  it("is the open session's project, the project screen's, or the open app's", () => {
    expect(newSessionProjectOf({ ...base, focusedSessionId: 'a', focusedProjectId: 'p3' })).toBe('p2')
    expect(newSessionProjectOf({ ...base, focusedProjectId: 'p3' })).toBe('p3')
    expect(newSessionProjectOf({ ...base, view: 'app', focusedApp: { projectId: 'p3', appId: 'x' } })).toBe('p3')
  })

  it("on the grid, the focused panel's project; with a coordinator open, the project looked at last", () => {
    expect(newSessionProjectOf({ ...base, view: 'grid', focusedSessionId: 'a', focusedProjectId: 'p3' })).toBe('p2')
    expect(newSessionProjectOf({ ...base, view: 'assistant', focusedSessionId: 'orch', focusedProjectId: 'p3' })).toBe('p3')
  })

  it('falls back to the first project, and is null only with none', () => {
    expect(newSessionProjectOf({ ...base, view: 'assistant', focusedSessionId: 'orch' })).toBe('p1')
    expect(newSessionProjectOf({ ...base, focusedProjectId: 'gone' })).toBe('p1')
    expect(newSessionProjectOf({ ...base, projects: {} })).toBeNull()
  })
})

/*
 * Owner decision 2026-11-05 (#1525): `auto` in a trusted project, here or linked, the person's choice first. The window
 * sends it, so a client that names none still gets `ask` from the host.
 */
describe('the preset a new session starts with (#1525)', () => {
  async function started(trusted: boolean, opts?: { permissionPreset?: 'ask' | 'auto' }, machine?: string) {
    const mock = new MockPlatform()
    const p = await mock.projects.add('/tmp/preset-project')
    await mock.projects.setTrusted(p.id, trusted)
    await useStore.getState().attach(mock)
    if (machine) useStore.setState((st) => ({ projects: { ...st.projects, [p.id]: { ...st.projects[p.id]!, machine } } }))
    const created = await useStore.getState().createSession(p.id, { tool: 'claude', ...opts })
    return { sent: useStore.getState().sessions[created.id]!.permissionPreset, shown: created.permissionPreset }
  }

  it('a trusted project starts under auto', async () => {
    expect(await started(true)).toEqual({ sent: 'auto', shown: 'auto' })
  })

  it('an untrusted project starts nothing (#2643)', async () => {
    await expect(started(false)).rejects.toThrow('starting sessions is refused')
  })

  it('an explicit choice wins in a trusted project, ask included, and is never raised', async () => {
    expect((await started(true, { permissionPreset: 'ask' })).sent).toBe('ask')
  })

  it('a trusted project on a linked machine starts under auto too, an untrusted one there starts nothing', async () => {
    expect((await started(true, undefined, 'other-machine')).sent).toBe('auto')
    await expect(started(false, undefined, 'other-machine')).rejects.toThrow('starting sessions is refused')
  })
})

// #1647: a mail's Open, a notice or the waiting list bring up the sidebar button's screen, `assistantId`'s conversation.
describe('focusing the Assistant', () => {
  it('names it as the Assistant the screen shows, in the change that moves to its screen', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('orc-1647', sessionInfo('orc-1647', { projectId: null, kind: 'orchestrator' }))
    mock.sessions.set('w-1647', sessionInfo('w-1647'))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('w-1647')
    expect(useStore.getState().assistantId).toBeNull()

    useStore.getState().focusSession('orc-1647')

    const s = useStore.getState()
    expect(s.view).toBe('assistant')
    expect(s.assistantId).toBe('orc-1647')
    expect(s.introSeen).toBe(true)
  })
})

// #1653: the screen goes back to its start state rather than draw a pane for a gone session; the next question starts one.
describe('the Assistant session being deleted', () => {
  it('forgets which session is the Assistant, so its screen shows the start state again', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('orc-1653', sessionInfo('orc-1653', { projectId: null, kind: 'orchestrator' }))
    await useStore.getState().attach(mock)
    useStore.getState().focusSession('orc-1653')
    expect(useStore.getState().assistantId).toBe('orc-1653')

    mock.sessions.delete('orc-1653')
    mock.emit({ type: 'session_deleted', sessionId: 'orc-1653' })

    expect(useStore.getState().assistantId).toBeNull()
  })
})

// #2171: one builder of a row from `SessionInfo`, so `createSession`'s answer neither drops fields nor replaces the row
// `session_created` (broadcast before the response) registered.
describe('registering a session from the host\'s answer (#2171)', () => {
  async function createdFrom(answer: (id: string) => SessionInfo, before?: (answer: SessionInfo) => void) {
    const mock = new MockPlatform()
    const p = await trustedProject(mock, '/tmp/from-info-project')
    await useStore.getState().attach(mock)
    const real = mock.agents.createSession
    vi.spyOn(mock.agents, 'createSession').mockImplementation(async (params) => {
      const info = answer((await real(params)).id)
      before?.(info)
      return info
    })
    const created = await useStore.getState().createSession(p.id, { tool: 'claude' })
    return useStore.getState().sessions[created.id]!
  }

  it('shows every fact the host answered with, not the defaults of a new row', async () => {
    const row = await createdFrom((id) =>
      sessionInfo(id, { projectId: 'p1', kind: 'coordinator', name: 'Named', autoNamed: false, goal: { objective: 'Ship it', status: 'active' }, state: 'working', waitingSince: 5, askedBy: 'asker-1' }),
    )
    expect(row).toMatchObject({ kind: 'coordinator', autoNamed: false, goal: { objective: 'Ship it', status: 'active' }, state: 'working', waitingSince: 5, askedBy: 'asker-1' })
  })

  it('keeps the row session_created registered first: the lastSeq and the preview events built since', async () => {
    const row = await createdFrom(
      (id) => sessionInfo(id, { lastSeq: 0 }),
      (info) => {
        useStore.getState().dispatchEvent({ ...delta(info.id, 'Hello'), seq: 7 } as NormalizedEvent)
      },
    )
    expect(row.lastSeq).toBe(7)
    expect(row.preview).toBe('Hello')
  })
})

describe('the next waiting item (#2176)', () => {
  it('opens the session that waits on the person, approvals before the rest', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('nw-idle', sessionInfo('nw-idle'))
    mock.sessions.set('nw-wait', sessionInfo('nw-wait', { state: 'waiting_approval', waitingSince: 1 }))
    await useStore.getState().attach(mock)
    expect(useStore.getState().focusedSessionId).not.toBe('nw-wait')

    useStore.getState().openNextWaiting()
    expect(useStore.getState().focusedSessionId).toBe('nw-wait')
  })

  it('does nothing when nothing waits', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('nw-calm', sessionInfo('nw-calm'))
    await useStore.getState().attach(mock)
    const before = useStore.getState().focusedSessionId
    useStore.getState().openNextWaiting()
    expect(useStore.getState().focusedSessionId).toBe(before)
  })
})

describe('a star (#2786)', () => {
  it('shows at once, and a refused one goes back with a toast', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('st-s1', sessionInfo('st-s1'))
    await useStore.getState().attach(mock)
    let refuse: (e: Error) => void = () => {}
    mock.agents.setStarred = () => new Promise((_, no) => (refuse = no))

    const starring = useStore.getState().setStarred('st-s1', true)
    expect(useStore.getState().sessions['st-s1']!.starred).toBe(true)
    refuse(new Error('link down'))
    await starring

    expect(useStore.getState().sessions['st-s1']!.starred).toBe(false)
    expect(useStore.getState().toast).toBe('Could not star it: link down')
  })
})

describe('two stars refused in a row (#2786)', () => {
  it('leave the star as the host holds it, not as the first one showed it', async () => {
    const mock = new MockPlatform()
    mock.sessions.set('st-s2', sessionInfo('st-s2'))
    await useStore.getState().attach(mock)
    const refusals: ((e: Error) => void)[] = []
    mock.agents.setStarred = () => new Promise((_, no) => refusals.push(no))

    const star = useStore.getState().setStarred('st-s2', true)
    const unstar = useStore.getState().setStarred('st-s2', false)
    const starAgain = useStore.getState().setStarred('st-s2', true)
    expect(useStore.getState().sessions['st-s2']!.starred).toBe(true)
    for (const no of refusals) no(new Error('link down'))
    await Promise.all([star, unstar, starAgain])

    expect(useStore.getState().sessions['st-s2']!.starred).toBe(false)
  })
})

describe('the one-click start (#2786)', () => {
  it('stands a pending row with the remembered tool until the session comes, then gives way to it', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const p = await trustedProject(useStore, '/tmp/pending-ok')
    let create: () => void = () => {}
    const real = mock.agents.createSession.bind(mock.agents)
    mock.agents.createSession = (params) => new Promise((go) => (create = () => go(real(params))))

    const starting = useStore.getState().startSessionNow(p.id)
    expect(useStore.getState().startingSessions[p.id]?.tool).toBe(useStore.getState().projects[p.id]?.defaultTool ?? useStore.getState().tools[0]?.name)
    await vi.waitFor(() => expect(create).not.toBe(undefined))
    await vi.waitFor(() => {
      create()
      expect(Object.values(useStore.getState().sessions).some((x) => x.projectId === p.id)).toBe(true)
    })
    await starting
    expect(useStore.getState().startingSessions[p.id]).toBeUndefined()
  })

  it('takes the pending row away when the host refuses, and says why', async () => {
    const mock = new MockPlatform()
    await useStore.getState().attach(mock)
    const p = await trustedProject(useStore, '/tmp/pending-no')
    mock.agents.createSession = async () => {
      throw new Error('no room')
    }

    await useStore.getState().startSessionNow(p.id)

    expect(useStore.getState().startingSessions[p.id]).toBeUndefined()
    expect(useStore.getState().toast).toBe('Could not start a session: no room')
  })
})
