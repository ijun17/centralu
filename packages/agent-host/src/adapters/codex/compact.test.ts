import { describe, expect, it, vi, beforeEach } from 'vitest'
import { sessionLiveDefaults, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import type { SessionRecordHost } from '../../sessions/session-record.js'
import { recordedNotifications } from './recorded.test-helpers.js'
import { NO_GIT } from './no-git.test-helpers.js'

/**
 * compact is a function, not a message (a dogfooding observation).
 *
 * The app-server path has no CLI slash-command handler, so sending "/compact" through
 * turn/start makes the model **read the literal characters** — no compaction happens, and the
 * screen looks like it was sent. This checks, through the request log, whether it is intercepted
 * by the dedicated RPC (thread/compact/start), and whether that check is not too broad (swallowing
 * a real message would be a new bug).
 */
const state = vi.hoisted(() => ({
  requests: [] as { method: string; params: Record<string, unknown> | undefined }[],
  /** The notification callback the session registered — used by tests to simulate turn/completed */
  handlers: null as null | { onNotification: (n: { method: string; params?: unknown }) => void },
  /** A method listed here fails — for the compact-start-failure path */
  failMethods: new Set<string>(),
  /** The status thread/goal/set returns (there are cases where codex leaves it as complete while only swapping the objective) */
  goalStatus: 'active' as string,
  /** If true, that status stays even after clearing and setting again — the "still does not come back" case */
  goalSetSticky: false,
  turnStartReply: null as null | (() => Promise<unknown>),
  /** The model the app-server says a thread it starts runs (a session on the tool's default is told one) */
  threadModel: null as string | null,
}))

vi.mock('./client.js', () => ({
  CodexClient: class {
    constructor(handlers: { onNotification: (n: { method: string; params?: unknown }) => void }) {
      state.handlers = handlers
    }
    request(method: string, params?: Record<string, unknown>): Promise<unknown> {
      state.requests.push({ method, params })
      if (state.failMethods.has(method)) return Promise.reject(new Error(`${method} failed (test)`))
      if (method === 'thread/start') return Promise.resolve({ thread: { id: 't1' }, ...(state.threadModel ? { model: state.threadModel } : {}) })
      if (method === 'turn/start' && state.turnStartReply) return state.turnStartReply()
      if (method === 'thread/goal/set') {
        const status = state.goalStatus
        // The second set comes back active because it follows a clear — the mock follows the same flow as the real thing
        if (state.goalSetSticky !== true) state.goalStatus = 'active'
        return Promise.resolve({ goal: { status } })
      }
      if (method === 'skills/list') {
        return Promise.resolve({
          data: [{ skills: [{ name: 'deploy', description: 'Deploy' }, { name: 'compact', description: 'Duplicate' }] }],
        })
      }
      return Promise.resolve({})
    }
    notify(): void {}
    respond(): void {}
    async dispose(): Promise<void> {}
  },
}))

const { CodexAdapter } = await import('./index.js')
const { Store } = await import('../../dev-services/store.js')
const { SessionRecord } = await import('../../sessions/session-record.js')

const methods = () => state.requests.map((r) => r.method)
const tick = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  state.requests.length = 0
  state.failMethods.clear()
  state.goalStatus = 'active'
  state.goalSetSticky = false
  state.turnStartReply = null
  state.threadModel = null
})

async function session(emit: (e: unknown) => void = () => {}) {
  const adapter = new CodexAdapter({ git: NO_GIT })
  const handle = await adapter.createSession(
    { sessionId: 's1', cwd: '/tmp', permissionPreset: 'ask' },
    emit as Parameters<typeof adapter.createSession>[1],
  )
  return handle
}

describe('codex /compact — runs as a function', () => {
  it('a tracked note joined to the current turn completes with that turn', async () => {
    state.turnStartReply = async () => ({ turn: { id: 'turn-1' } })
    const h = await session()
    h.send('long job')
    await tick()
    let done = false
    const note = h.sendTracked!('parent note').then(() => { done = true })
    await tick()
    expect(done).toBe(false)
    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'turn-1' } } })
    await note
    expect(done).toBe(true)
    await h.dispose()
  })

  it('notes queued during compaction finish with their new turn, including a coalesced batch', async () => {
    const h = await session()
    h.send('/compact')
    await tick()
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'compact-1' } } })
    let completed = 0
    const notes = [h.sendTracked!('first'), h.sendTracked!('second')].map((p) => p.then(() => { completed++ }))
    state.turnStartReply = async () => ({ turn: { id: 'notes-2' } })
    await tick()
    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'compact-1' } } })
    await tick()
    expect(completed).toBe(0)
    expect(state.requests.filter((r) => r.method === 'turn/start').at(-1)?.params?.input).toEqual([{ type: 'text', text: 'first' }, { type: 'text', text: 'second' }])
    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'notes-2' } } })
    await Promise.all(notes)
    expect(completed).toBe(2)
    await h.dispose()
  })

  it('a late turn/start response binds a note to its own already-ended turn, not the earlier completion', async () => {
    const h = await session()
    let reply!: (v: unknown) => void
    state.turnStartReply = () => new Promise((resolve) => { reply = resolve })
    let done = false
    const note = h.sendTracked!('just as a turn ends').then(() => { done = true })
    await tick()
    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'old' } } })
    await tick()
    expect(done).toBe(false)
    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'new' } } })
    expect(done).toBe(false)
    reply({ turn: { id: 'new' } })
    await note
    await h.dispose()
  })

  it('a userMessage receipt finishes the note before later turns, even while its RPC response is delayed', async () => {
    const events: string[] = []
    const h = await session((e) => events.push((e as { type: string }).type))
    let reply!: (v: unknown) => void
    state.turnStartReply = () => new Promise((resolve) => { reply = resolve })
    const note = h.sendTracked!('parent note', { complete: () => events.push('note complete'), fail: () => {} })
    await tick()
    const id = state.requests.find((r) => r.method === 'turn/start')!.params!.clientUserMessageId
    state.handlers!.onNotification({ method: 'item/started', params: { threadId: 't1', turnId: 'note-turn', item: { type: 'userMessage', clientId: id, content: [] } } })
    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'note-turn' } } })
    expect(events.slice(-2)).toEqual(['turn_complete', 'note complete'])
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'person-turn' } } })
    reply({ turn: { id: 'note-turn' } })
    await note
    await tick()
    h.interrupt()
    expect(state.requests.filter((r) => r.method === 'turn/interrupt').at(-1)?.params?.turnId).toBe('person-turn')
    await h.dispose()
  })

  it('stop drops a compact-queued note and stops a note whose turn/start was still in flight', async () => {
    const h = await session()
    h.send('/compact')
    await tick()
    const queued = h.sendTracked!('queued')
    const rejected = expect(queued).rejects.toThrow('stopped')
    h.interrupt()
    await rejected
    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'compact' } } })
    await tick()
    expect(methods()).not.toContain('turn/start')

    let reply!: (v: unknown) => void
    state.turnStartReply = () => new Promise((resolve) => { reply = resolve })
    const flight = h.sendTracked!('in flight')
    const failed = expect(flight).rejects.toThrow('stopped')
    await tick()
    h.interrupt()
    await failed
    reply({ turn: { id: 'late-turn' } })
    await tick()
    expect(state.requests).toContainEqual({ method: 'turn/interrupt', params: { threadId: 't1', turnId: 'late-turn' } })
    await h.dispose()
  })

  it('mid-turn input uses the same turn/start steering path as the person\'s messages, without interrupting or completing the turn', async () => {
    const events: unknown[] = []
    expect(new CodexAdapter({ git: NO_GIT }).capabilities.midTurnInput).toBe(true)
    const h = await session((e) => events.push(e))
    h.send('long job')
    await tick()
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'turn-1' } } })
    const before = events.length
    h.send('Another session says: use Chromium.')
    await tick()
    expect(state.requests.filter((r) => r.method === 'turn/start').map((r) => r.params?.input)).toEqual([
      [{ type: 'text', text: 'long job' }],
      [{ type: 'text', text: 'Another session says: use Chromium.' }],
    ])
    expect(methods()).not.toContain('turn/interrupt')
    expect(events.slice(before)).toEqual([])
    await h.dispose()
  })

  it('a token count of a session on the tool’s default model carries the model the thread runs, so cache costs use its price ratios (#1504 review)', async () => {
    const events: NormalizedEvent[] = []
    state.threadModel = 'gpt-5.6-sol'
    const h = await session((e) => events.push(e as NormalizedEvent))
    const count = (input: number) =>
      state.handlers!.onNotification({
        method: 'thread/tokenUsage/updated',
        params: { threadId: 't1', turnId: 'turn-1', tokenUsage: { total: { totalTokens: input + 10, inputTokens: input, cachedInputTokens: 0, outputTokens: 10 }, last: { totalTokens: input + 10, inputTokens: input, cachedInputTokens: 0, outputTokens: 10 }, modelContextWindow: 400_000 } },
      })
    count(5_000)
    const usage = events.flatMap((e) => (e.type === 'usage_update' && e.request ? [e.request] : []))
    expect(usage).toHaveLength(1)
    expect(usage[0]?.model).toBe('gpt-5.6-sol')
    await h.dispose()
  })

  it('a quiet note is steered into the running turn by name, and starts no turn (#1492)', async () => {
    const h = await session()
    h.send('long job')
    await tick()
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'turn-1' } } })
    await expect(h.nudge!('context is 40% full')).resolves.toBe(true)
    expect(state.requests.filter((r) => r.method === 'turn/steer')).toEqual([
      { method: 'turn/steer', params: { threadId: 't1', input: [{ type: 'text', text: 'context is 40% full' }], expectedTurnId: 'turn-1' } },
    ])
    // The one turn/start is the person's message
    expect(state.requests.filter((r) => r.method === 'turn/start')).toHaveLength(1)
    await h.dispose()
  })

  it('a quiet note for a turn that has ended starts no turn: not sent between turns, and refused when the turn ends on the way (#1504 review)', async () => {
    const h = await session()
    // No turn at all
    expect(h.nudge!('early')).toBe(false)
    h.send('job')
    await tick()
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'turn-1' } } })
    // Codex sends the last request's token count just before the turn completes: the note goes out, the turn ends, and Codex
    // refuses a steer for a turn that is not the one running
    state.failMethods.add('turn/steer')
    const late = h.nudge!('about 13% full')
    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'turn-1' } } })
    await expect(late).resolves.toBe(false)
    // After the turn: nothing is sent at all
    state.requests.length = 0
    expect(h.nudge!('after')).toBe(false)
    await tick()
    expect(methods()).toEqual([])
    await h.dispose()
  })

  it('a quiet note is not taken in a compact turn the session started', async () => {
    const h = await session()
    h.send('/compact')
    await tick()
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'compact-1' } } })
    state.requests.length = 0
    expect(h.nudge!('note')).toBe(false)
    await tick()
    expect(methods()).toEqual([])
    await h.dispose()
  })

  it('/compact goes to thread/compact/start, not turn/start', async () => {
    const h = await session()
    h.send('/compact')
    await new Promise((r) => setTimeout(r, 0))
    expect(methods()).toContain('thread/compact/start')
    expect(methods()).not.toContain('turn/start')
    expect(state.requests.find((r) => r.method === 'thread/compact/start')?.params).toEqual({ threadId: 't1' })
  })

  it('is lenient about surrounding whitespace — " /compact " is also the function', async () => {
    const h = await session()
    h.send('  /compact  ')
    await new Promise((r) => setTimeout(r, 0))
    expect(methods()).toContain('thread/compact/start')
  })

  it('"/compact something else" is a message — too broad a check would swallow real text', async () => {
    const h = await session()
    h.send('/compact this later')
    await new Promise((r) => setTimeout(r, 0))
    expect(methods()).toContain('turn/start')
    expect(methods()).not.toContain('thread/compact/start')
  })

  it('compact appears in the autocomplete list — a command that exists but is invisible is a lie the list tells', async () => {
    const h = await session()
    const cmds = await h.listCommands!()
    // Only one entry survives even if skills/list also carries the same name
    expect(cmds.filter((c) => c.name === 'compact')).toHaveLength(1)
    expect(cmds.some((c) => c.name === 'deploy')).toBe(true)
    expect(cmds.some((c) => c.name === 'review')).toBe(true)
  })
})

/**
 * /review is a function too (the review/start RPC — measured: the result streams as
 * agentMessage). One difference from compact: **the argument has meaning** — with one, it
 * follows that instruction (custom); without one, it is the same "what has changed right now"
 * (uncommittedChanges) as the codex CLI's default.
 */
describe('codex /review — runs as a function', () => {
  it('with no argument, it is an uncommittedChanges review', async () => {
    const h = await session()
    h.send('/review')
    await new Promise((r) => setTimeout(r, 0))
    expect(methods()).toContain('review/start')
    expect(methods()).not.toContain('turn/start')
    expect(state.requests.find((r) => r.method === 'review/start')?.params).toEqual({
      threadId: 't1',
      target: { type: 'uncommittedChanges' },
    })
  })

  it('with an argument, it reviews following that instruction instead (custom)', async () => {
    const h = await session()
    h.send('/review with a focus on security')
    await new Promise((r) => setTimeout(r, 0))
    expect(state.requests.find((r) => r.method === 'review/start')?.params).toEqual({
      threadId: 't1',
      target: { type: 'custom', instructions: 'with a focus on security' },
    })
  })

  it('"/reviewer job posting" is a message — a similar-looking prefix must not swallow it', async () => {
    const h = await session()
    h.send('/reviewer write a job posting')
    await new Promise((r) => setTimeout(r, 0))
    expect(methods()).toContain('turn/start')
    expect(methods()).not.toContain('review/start')
  })
})

/**
 * While compact is running, codex (0.147.0) **answers success while dropping** input that came
 * in through turn/start — measured in a dogfooding session (2026-09-02): the rollout kept
 * only the settings application, not a single line of the user message, and since no error came
 * back either, the screen was left showing it as sent. Upstream also classifies compact/review
 * turns as unsteerable ("cannot steer a compact turn"). So this checks whether the adapter queues
 * messages sent during that window and flushes them once the turn ends.
 */
describe('codex compact/review — messages are not sent to the spot that drops them', () => {
  it('queues during compact, and sends them as one turn, in order, once it ends', async () => {
    const h = await session()
    h.send('/compact')
    await tick()
    h.send('first message')
    h.send('second message')
    await tick()
    // If turn/start had gone out here, codex would have dropped it
    expect(methods()).not.toContain('turn/start')

    state.handlers!.onNotification({ method: 'turn/completed', params: {} })
    await tick()
    const turn = state.requests.find((r) => r.method === 'turn/start')
    expect(turn?.params?.input).toEqual([
      { type: 'text', text: 'first message' },
      { type: 'text', text: 'second message' },
    ])
  })

  it('a message sent after compact ends goes out immediately — the queue must not outlive its purpose', async () => {
    const h = await session()
    h.send('/compact')
    await tick()
    state.handlers!.onNotification({ method: 'turn/completed', params: {} })
    await tick()
    h.send('message sent after it finished')
    await tick()
    expect(state.requests.find((r) => r.method === 'turn/start')?.params?.input).toEqual([
      { type: 'text', text: 'message sent after it finished' },
    ])
  })

  it('the same holds during review — upstream classifies both as unsteerable', async () => {
    const h = await session()
    h.send('/review')
    await tick()
    h.send('message sent during review')
    await tick()
    expect(methods()).not.toContain('turn/start')
    state.handlers!.onNotification({ method: 'turn/completed', params: {} })
    await tick()
    expect(state.requests.find((r) => r.method === 'turn/start')?.params?.input).toEqual([
      { type: 'text', text: 'message sent during review' },
    ])
  })

  it('a slash command that waited behind a compact goes as text in that message, not as a command of its own', async () => {
    const h = await session()
    h.send('/compact')
    await tick()
    h.send('/compact')
    await tick()
    state.handlers!.onNotification({ method: 'turn/completed', params: {} })
    await tick()
    expect(methods().filter((m) => m === 'thread/compact/start')).toHaveLength(1)
    expect(state.requests.find((r) => r.method === 'turn/start')?.params?.input).toEqual([{ type: 'text', text: '/compact' }])
  })

  it('if starting compact fails, the queue unblocks — a locked queue is a permanent loss', async () => {
    state.failMethods.add('thread/compact/start')
    const events: { type: string }[] = []
    const h = await session((e) => events.push(e as { type: string }))
    h.send('/compact')
    h.send('message sent alongside it')
    await tick()
    await tick()
    // The failure is reported, and the queued message still goes out
    expect(events.some((e) => e.type === 'error')).toBe(true)
    expect(
      state.requests.some(
        (r) => r.method === 'turn/start' && JSON.stringify(r.params?.input).includes('message sent alongside it'),
      ),
    ).toBe(true)
  })

  it('reports it when disposed without delivering — the screen already shows it as sent', async () => {
    const events: { type: string; error?: { message: string } }[] = []
    const h = await session((e) => events.push(e as { type: string; error?: { message: string } }))
    h.send('/compact')
    await tick()
    h.send('a message that might get lost')
    await tick()
    await h.dispose()
    expect(events.some((e) => e.type === 'error' && /not delivered/.test(e.error?.message ?? ''))).toBe(true)
  })
})

/**
 * The compaction marker reaches the conversation once per compaction (#303). The notifications are the ones
 * codex-cli 0.160.0 sent for a `/compact` (scripts/probe-codex-compaction.mts, 2026-10-04): the item started and
 * completed inside a turn of its own, and no `thread/compacted`.
 */
describe('codex compaction — one marker per compaction', () => {
  const compactionTurn = (turnId: string, legacy: 'none' | 'after' | 'before') => {
    const item = { type: 'contextCompaction', id: `item-${turnId}` }
    const notice = { method: 'thread/compacted', params: { threadId: 't1', turnId } }
    return [
      { method: 'turn/started', params: { threadId: 't1', turn: { id: turnId, items: [], status: 'inProgress' } } },
      { method: 'item/started', params: { threadId: 't1', turnId, item } },
      ...(legacy === 'before' ? [notice] : []),
      { method: 'item/completed', params: { threadId: 't1', turnId, item } },
      ...(legacy === 'after' ? [notice] : []),
      { method: 'turn/completed', params: { threadId: 't1', turn: { id: turnId, items: [], status: 'completed' } } },
    ]
  }
  const markers = async (legacy: 'none' | 'after' | 'before') => {
    const events: { type: string }[] = []
    await session((e) => events.push(e as { type: string }))
    for (const n of [...compactionTurn('u1', legacy), ...compactionTurn('u2', legacy)]) state.handlers!.onNotification(n)
    await tick()
    return events.filter((e) => e.type === 'compaction')
  }

  it('codex-cli 0.160.0 (the item only) leaves one marker per compaction', async () => {
    // Codex does not say why it compacted, and nothing here was asked for with `/compact`: the tool's own (#1500)
    expect(await markers('none')).toEqual([
      { type: 'compaction', sessionId: 's1', failed: false, trigger: 'auto' },
      { type: 'compaction', sessionId: 's1', failed: false, trigger: 'auto' },
    ])
  })

  it('the compaction turn codex-cli 0.160.0 really sent (recorded) leaves one marker, and clears the activity it showed', async () => {
    const real = recordedNotifications('compact')
    // The second turn of the recording is the compaction; the thread the recording ran is the one this session has
    const turns = real.flatMap((n, i) => (n.method === 'turn/started' ? [i] : []))
    const events: { type: string; activity?: unknown }[] = []
    await session((e) => events.push(e as { type: string; activity?: unknown }))
    for (const n of real.slice(turns[1], turns[2])) state.handlers!.onNotification(JSON.parse(JSON.stringify(n).split('00000002-0000-4000-8000-000000000002').join('t1')))
    await tick()
    expect(events.filter((e) => e.type === 'compaction')).toEqual([{ type: 'compaction', sessionId: 's1', failed: false, trigger: 'auto' }])
    expect(events.filter((e) => e.type === 'activity').map((e) => e.activity)).toEqual(['compacting', null])
  })

  it("says a compaction inside the compact turn the session started is manual, and the next one in a turn of its own is not (#1500)", async () => {
    const events: { type: string; trigger?: string }[] = []
    const h = await session((e) => events.push(e as { type: string; trigger?: string }))
    h.send('/compact')
    await tick()
    for (const n of compactionTurn('u1', 'none')) state.handlers!.onNotification(n)
    // Codex's own compaction in the middle of a regular turn that ran after it
    for (const n of compactionTurn('u2', 'none')) state.handlers!.onNotification(n)
    await tick()
    expect(events.filter((e) => e.type === 'compaction').map((e) => e.trigger)).toEqual(['manual', 'auto'])
  })

  it('a CLI that also sends thread/compacted, after or before the item, still leaves one per compaction', async () => {
    expect(await markers('after')).toHaveLength(2)
    expect(await markers('before')).toHaveLength(2)
  })
})

/**
 * /goal is the same kind of thing (2026-09-07 — #58: sending a function as a message makes the
 * model read the literal characters). This checks whether it is intercepted by the three RPCs
 * (set, get, clear), whether the check is not too broad, and whether a one-line confirmation is
 * left in the chat (if a local command's answer is invisible, there is no way to know it ran).
 */
describe('codex /goal — runs as a function', () => {
  it('/goal <objective> → thread/goal/set + a one-line confirmation, no turn/start', async () => {
    const events: { type: string; text?: string }[] = []
    const h = await session((e) => events.push(e as { type: string; text?: string }))
    h.send('/goal all tests green')
    await tick()
    const set = state.requests.find((r) => r.method === 'thread/goal/set')
    expect(set?.params).toMatchObject({ threadId: 't1', objective: 'all tests green' })
    expect(methods()).not.toContain('turn/start')
    expect(events.some((e) => e.type === 'message_delta' && /Goal set/.test(e.text ?? ''))).toBe(true)
  })

  /*
   * The confirmation is Centralu's line, not the model's: sent mid-turn, it named no message, and the record joined
   * it onto the model's open reply as one row ("…looking at the tests.Goal set: …"). Run through the real record.
   */
  it("the confirmation is a row of its own, never glued onto the model's open reply", async () => {
    const store = new Store()
    store.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
    store.sessions.upsertSession({
      id: 's1', projectId: 'p1', kind: 'worker', tool: 'codex', externalId: null, name: 's1', autoNamed: false, state: 'idle',
      lastReadSeq: 0, lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null,
      verbosity: null, serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null,
      parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(),
    })
    const m = { id: 's1', lastSeq: 0 } as SessionInfo
    const rec = new SessionRecord({ store, meta: new Map([['s1', m]]), writeSession: (row: object, fields: object) => Object.assign(row, fields) } as unknown as SessionRecordHost)
    try {
      const h = await session((e) => void rec.persistMessage(e as NormalizedEvent, m))
      const say = (itemId: string, delta: string) =>
        state.handlers!.onNotification({ method: 'item/agentMessage/delta', params: { threadId: 't1', itemId, delta } })
      say('msg-1', 'Looking at the tests.')
      h.send('/goal all tests green')
      await tick()
      say('msg-1', ' Still looking.')
      h.send('/goal')
      await tick()
      rec.closeStream('s1')
      const rows = store.messages.loadMessages('s1', 50).filter((r) => r.kind === 'text').map((r) => (r.payload as { text: string }).text)
      expect(rows).toEqual(['Looking at the tests.', 'Goal set: all tests green', ' Still looking.', 'No goal set.'])
    } finally {
      store.close()
    }
  })

  /*
   * The notice counter is the host's, not the handle's: a handle started after a swap or a restart of the tool must not
   * reuse the id of a notice row that is still open, or the record would join the new notice onto it.
   */
  it('two handles never give their notices the same id', async () => {
    const ids: string[] = []
    const collect = (e: unknown) => {
      const d = e as { type: string; messageId?: string }
      if (d.type === 'message_delta' && d.messageId) ids.push(d.messageId)
    }
    const first = await session(collect)
    first.send('/goal')
    await tick()
    const second = await session(collect)
    second.send('/goal')
    await tick()
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
  })

  /*
   * Dogfooding 2026-09-08: "it looks registered but does not do anything". Measurement showed
   * that thread already had a finished goal, and codex left status at complete while only
   * swapping in the new objective. If we had just answered "Goal set" at that point, the screen
   * would look like it worked while the goal loop never ran.
   */
  it('setting a new goal on top of a finished one clears it and sets again — a new goal means starting over', async () => {
    state.goalStatus = 'complete'
    const events: { type: string; text?: string }[] = []
    const h = await session((e) => events.push(e as { type: string; text?: string }))
    h.send('/goal finish the refactor')
    await tick()
    await tick()
    await tick()
    expect(methods()).toContain('thread/goal/clear')
    expect(state.requests.filter((r) => r.method === 'thread/goal/set')).toHaveLength(2)
    expect(events.some((e) => /Goal set: finish the refactor/.test(e.text ?? ''))).toBe(true)
  })

  it('if it is still not active after clearing and setting again, states that status — does not make one up', async () => {
    state.goalStatus = 'complete'
    state.goalSetSticky = true
    const events: { type: string; text?: string }[] = []
    const h = await session((e) => events.push(e as { type: string; text?: string }))
    h.send('/goal finish the refactor')
    await tick()
    await tick()
    await tick()
    expect(events.some((e) => /Goal set \(complete\)/.test(e.text ?? ''))).toBe(true)
  })

  it('/goal alone → thread/goal/get, states the current goal in one line', async () => {
    const events: { type: string; text?: string }[] = []
    const h = await session((e) => events.push(e as { type: string; text?: string }))
    h.send('/goal')
    await tick()
    expect(methods()).toContain('thread/goal/get')
    expect(methods()).not.toContain('turn/start')
  })

  it('/goal clear → thread/goal/clear', async () => {
    const h = await session()
    h.send('/goal clear')
    await tick()
    expect(methods()).toContain('thread/goal/clear')
    expect(methods()).not.toContain('turn/start')
  })

  it('the check is narrow — a real message like "tell me about /goal" is not swallowed', async () => {
    const h = await session()
    h.send('talking about goal setting: what is the /goal syntax?')
    await tick()
    expect(methods()).toContain('turn/start')
    expect(methods()).not.toContain('thread/goal/set')
  })
})
