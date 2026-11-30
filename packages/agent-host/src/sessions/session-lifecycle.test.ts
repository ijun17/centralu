import { beforeEach, describe, expect, it } from 'vitest'
import { tmpdir } from 'node:os'
import type { AdapterCapabilities, NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter, CreateSessionOpts, EventSink, SessionHandle } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { SessionManager } from './manager.js'
import { createRpcHandler } from '../rpc.js'
import { addressOf, mailReader, wireHostMail } from './host-mail.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

/**
 * Races in the session lifecycle — cases where something else lands **in the middle of** swapping
 * a process out or waking one up.
 *
 * The fake adapter hands the test two things: an event sink per handle (`emit`) — to make a
 * discarded handle speak late — and a `createSession` that can be held — to create a window
 * during which the session is still waking up.
 */
class Handle implements SessionHandle {
  externalId: string | null = 'ext-1'
  sent: string[] = []
  disposed = false
  constructor(
    readonly sessionId: string,
    readonly opts: CreateSessionOpts,
    readonly emit: EventSink,
    private readonly onDispose: () => void = () => {},
  ) {}
  send(text: string) {
    this.sent.push(text)
    this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
  }
  respondApproval() {
    return true
  }
  interrupt() {}
  /** The presets the host told this process it is set to now (`setPermissionPreset`, #1525) */
  presets: string[] = []
  setPermissionPreset(preset: string) {
    this.presets.push(preset)
  }
  /** What the process still says while it goes down, after dispose began and before it finished (#213) */
  lastWords: (() => void) | null = null
  async dispose() {
    this.disposed = true
    if (this.lastWords) {
      await new Promise((r) => setTimeout(r, 0))
      this.lastWords()
    }
    this.onDispose()
  }
}

class Adapter implements AgentAdapter {
  descriptor = { name: 'claude', label: 'Claude Code', mark: 'C', install: 'x', login: 'x' }
  readonly capabilities: AdapterCapabilities = {
    approvals: true, contextUsage: 'exact', resume: true, autoTitle: true, attachments: [], verbosities: [], exclusiveWriter: false, backgroundTasks: false,
  }
  created: Handle[] = []
  /** The process holding a resumed conversation — from the moment it starts coming up until it closes (mimics Codex's write lock) */
  locked = new Set<string>()
  /** The options createSession received, recorded **before** it holds — so the test knows the moment waking passed its options along */
  asked: CreateSessionOpts[] = []
  /** When set, createSession holds until `release()` is called — the window during which a session is waking up */
  gate: Promise<void> | null = null
  private open: (() => void) | null = null
  /** Set by a test: what the host waits for on its way out (#353) */
  settle?: () => Promise<void>
  constructor(readonly tool: ToolName) {}
  hold() {
    this.gate = new Promise((r) => (this.open = r))
  }
  release() {
    this.gate = null
    this.open?.()
  }
  async deleteExternalConversation(externalId: string) {
    if (this.locked.has(externalId)) throw new Error('thread already has an active writer')
  }
  get last() {
    return this.created.at(-1)!
  }
  /** When set, detect holds until `openDetect()` — the window while a tool switch is confirming */
  detectGate: Promise<void> | null = null
  openDetect: (() => void) | null = null
  async detect() {
    if (this.detectGate) await this.detectGate
    return { tool: this.tool, installed: true, loggedIn: true, detail: 'fake' }
  }
  async createSession(opts: CreateSessionOpts, emit: EventSink) {
    this.asked.push(opts)
    const holds = opts.resumeExternalId
    if (holds) this.locked.add(holds)
    if (this.gate) await this.gate
    const h = new Handle(opts.sessionId, opts, emit, () => holds && this.locked.delete(holds))
    if (opts.resumeExternalId) h.externalId = opts.resumeExternalId
    this.created.push(h)
    return h
  }
}

let store: Store
let claude: Adapter
let codex: Adapter
let mgr: SessionManager
let events: NormalizedEvent[]
let rpc: ReturnType<typeof createRpcHandler>

beforeEach(() => {
  store = new Store()
  claude = new Adapter('claude')
  codex = new Adapter('codex')
  events = []
  const adapters = new Map<ToolName, AgentAdapter>([['claude', claude], ['codex', codex]])
  mgr = new SessionManager(store, adapters, (e) => events.push(e))
  rpc = createRpcHandler(mgr, adapters)
})

async function newSession(preset: 'safe' | 'normal' | 'edits' | 'auto' = 'normal'): Promise<string> {
  const p = (await trustedProject(rpc, tmpdir())) as { id: string }
  const s = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude', permissionPreset: preset })) as {
    id: string
  }
  return s.id
}

/** Spins the event loop until the condition holds — waits for the manager's await chain to reach the fake adapter */
async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 1))
  expect(ok()).toBe(true)
}

const texts = (sessionId: string) =>
  store.messages.loadMessages(sessionId, 100).map((r) => JSON.stringify(r.payload))

describe('a process that goes while its session is idle (#1397)', () => {
  it('retires the handle and says the session is asleep, with no error and no mark: the next message resumes it', async () => {
    const id = await newSession()
    const gone = claude.last
    gone.emit({ type: 'turn_complete', sessionId: id })
    const before = events.length
    gone.emit({ type: 'session_live', sessionId: id, live: false, reason: 'asleep' })
    expect(gone.disposed).toBe(true)
    expect(mgr.isLive(id)).toBe(false)
    const after = events.slice(before)
    expect(after).toContainEqual({ type: 'session_live', sessionId: id, live: false, reason: 'asleep' })
    expect(after.some((e) => e.type === 'error')).toBe(false)
    const s = mgr.listSessions().find((x) => x.id === id)!
    expect(s.state).not.toBe('error')
    expect(s.interruption ?? null).toBeNull()
  })

  // #1829: a turn the tool never ended, with the process gone, is ended by the sleep: nothing else would end it
  it('ends a turn the session still reads as running, since no process is left to end it', async () => {
    const id = await newSession()
    const gone = claude.last
    gone.emit({ type: 'turn_complete', sessionId: id })
    gone.emit({ type: 'state_change', sessionId: id, state: 'working' })
    expect(mgr.listSessions().find((x) => x.id === id)!.state).toBe('working')
    gone.emit({ type: 'session_live', sessionId: id, live: false, reason: 'asleep' })
    expect(mgr.listSessions().find((x) => x.id === id)!.state).toBe('waiting_input')
    expect(events.at(-1)).toEqual({ type: 'session_live', sessionId: id, live: false, reason: 'asleep' })
  })

  // #1829, #673: a card the host raised between turns needs no process; it stays up and closes into its own rest
  it('leaves a card the host raised between turns open, and the state with it', async () => {
    const id = await newSession()
    const gone = claude.last
    gone.emit({ type: 'turn_complete', sessionId: id })
    const answer = mgr.hostCards.askHost(id, { kind: 'project_access', access: 'delegate', from: { id: 'p1', name: 'One' }, to: { id: 'p2', name: 'Two', trusted: true }, text: 'One asks Two' }, undefined, { requestId: 'xp-1', alwaysAsk: true })
    expect(mgr.listSessions().find((x) => x.id === id)).toMatchObject({ state: 'waiting_approval', pendingApproval: { requestId: 'xp-1' } })
    const before = events.length
    gone.emit({ type: 'session_live', sessionId: id, live: false, reason: 'asleep' })
    expect(mgr.isLive(id)).toBe(false)
    // Nothing but the sleep: no turn ended, and the card was not taken down and raised again
    expect(events.slice(before)).toEqual([{ type: 'session_live', sessionId: id, live: false, reason: 'asleep' }])
    expect(mgr.listSessions().find((x) => x.id === id)).toMatchObject({ state: 'waiting_approval', pendingApproval: { requestId: 'xp-1' } })
    await rpc('agents.respondApproval', { sessionId: id, requestId: 'xp-1', decision: 'allow' })
    expect(await answer).toBe('allow')
    // Back to the rest it was raised from
    expect(mgr.listSessions().find((x) => x.id === id)!.state).toBe('idle')
  })

  it('resumes the conversation on the next message: a new process is started for the same thread', async () => {
    const id = await newSession()
    const gone = claude.last
    gone.externalId = 'thread-1'
    gone.emit({ type: 'turn_complete', sessionId: id })
    gone.emit({ type: 'session_live', sessionId: id, live: false, reason: 'asleep' })
    expect(mgr.isLive(id)).toBe(false)
    const started = claude.created.length
    await rpc('agents.send', { sessionId: id, text: 'carry on' })
    await until(() => claude.created.length === started + 1)
    expect(claude.last).not.toBe(gone)
    expect(claude.last.sessionId).toBe(id)
    // The same conversation: the new process is asked to resume the thread the old one held
    expect(claude.asked.at(-1)?.resumeExternalId).toBe('thread-1')
    expect(mgr.isLive(id)).toBe(true)
    await until(() => claude.last.sent.some((t) => t.includes('carry on')))
    expect(events.some((e) => e.type === 'error')).toBe(false)
  })

  it('does not retire the handle for a set-aside process saying it, or when the session is live again', async () => {
    const id = await newSession()
    const old = claude.last
    await rpc('agents.updateSettings', { sessionId: id, effort: 'high' })
    const fresh = claude.last
    expect(fresh).not.toBe(old)
    old.emit({ type: 'session_live', sessionId: id, live: false, reason: 'asleep' })
    expect(fresh.disposed).toBe(false)
    expect(mgr.isLive(id)).toBe(true)
  })
})

describe('a swapped-out process speaking late (#157)', () => {
  it('keeps the new handle even if the old handle raises adapter_crashed after a restart, and does not record the old turn\'s text or its end', async () => {
    const id = await newSession()
    const old = claude.last
    old.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'the front part of the old turn' })
    // The person stopped the turn (the issue's order of events: Stop → change settings)
    old.emit({ type: 'state_change', sessionId: id, state: 'waiting_input', reason: 'interrupted' })

    // Changing settings swaps the process out
    await rpc('agents.updateSettings', { sessionId: id, effort: 'high' })
    const fresh = claude.last
    expect(fresh).not.toBe(old)
    expect(old.disposed).toBe(true)

    // The old process finishes emitting the turn it was in the middle of, then dies carrying an error result
    old.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'late text from the old process' })
    old.emit({ type: 'turn_complete', sessionId: id })
    old.emit({
      type: 'error',
      sessionId: id,
      error: { code: 'adapter_crashed', message: 'Claude Code returned an error result: x', retryable: true },
    })

    expect(fresh.disposed).toBe(false)
    expect(mgr.isLive(id)).toBe(true)
    expect(events.some((e) => e.type === 'error' && e.error.code === 'adapter_crashed')).toBe(false)
    expect(events.some((e) => e.type === 'turn_complete')).toBe(false)
    expect(texts(id).some((t) => t.includes('late text from the old process'))).toBe(false)

    // The new handle's own crash is still handled the same way as before — the guard did not block the crash branch entirely
    fresh.emit({ type: 'error', sessionId: id, error: { code: 'adapter_crashed', message: 'gone', retryable: true } })
    expect(fresh.disposed).toBe(true)
    expect(mgr.isLive(id)).toBe(false)
  })

  it('still takes an approval card released by a discarded handle as it closes — so no card is left stuck', async () => {
    const id = await newSession('safe')
    const old = claude.last
    old.emit({ type: 'approval_request', sessionId: id, requestId: 'r1', detail: { kind: 'command', command: 'ls', cwd: '/' } })
    expect(mgr.listSessions().find((s) => s.id === id)!.pendingApproval?.requestId).toBe('r1')

    await rpc('agents.updateSettings', { sessionId: id, effort: 'high' })
    old.emit({ type: 'approval_resolved', sessionId: id, requestId: 'r1', decision: 'deny' })

    expect(mgr.listSessions().find((s) => s.id === id)!.pendingApproval ?? null).toBe(null)
  })
})

/*
 * A reply cut by replacing the process (#213). The manager closed the open message before it awaited the old
 * process's dispose, and the old handle was still registered while it went down — so the dying process's last
 * deltas opened a second row. One reply was stored as two, cut mid-word ("커|밋" in the owner's store).
 */
describe('A reply cut by replacing the process stays one row (#213)', () => {
  const replies = (sessionId: string) =>
    store
      .messages.loadMessages(sessionId, 100)
      .filter((r) => r.role === 'assistant')
      .map((r) => (r.payload as { text: string }).text)

  it.each([
    ['a restart', (id: string) => rpc('agents.restartSession', { sessionId: id })],
    ['a tool switch', (id: string) => rpc('agents.switchTool', { sessionId: id, tool: 'codex' })],
    ['shutting down', () => mgr.tenure.disposeAll()],
  ])("the dying process's last delta during %s grows the open row", async (_, replace) => {
    const id = await newSession()
    const old = claude.last
    await rpc('agents.send', { sessionId: id, text: 'commit it' })
    old.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'I will com' })
    let spoke = false
    old.lastWords = () => {
      spoke = true
      old.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'mit it now' })
    }

    await replace(id)

    expect(spoke).toBe(true)
    expect(replies(id)).toEqual(['I will commit it now'])
    // Closed and indexed once, whole — not the first half
    expect(store.messages.searchMessages('commit it now', 10).some((h) => h.sessionId === id)).toBe(true)
  })

  it('a shutdown cut short before the processes are down still leaves what was said so far on disk (#66)', async () => {
    const id = await newSession()
    const old = claude.last
    await rpc('agents.send', { sessionId: id, text: 'commit it' })
    old.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'I will com' })
    old.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'mit' }) // held in memory, under the flush bar

    const closing = mgr.tenure.disposeAll()
    // The supervisor may kill the host here, while the processes are still going down
    expect(replies(id)).toEqual(['I will commit'])
    await closing
  })

  it("the replacing process's first delta starts its own row, and the old process's words after it is gone are dropped", async () => {
    const id = await newSession()
    const old = claude.last
    await rpc('agents.send', { sessionId: id, text: 'commit it' })
    old.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'I will com' })
    old.lastWords = () => old.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'mit it' })

    await rpc('agents.restartSession', { sessionId: id })
    const fresh = claude.last
    expect(fresh).not.toBe(old)
    fresh.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: 'Resumed.' })
    old.emit({ type: 'message_delta', sessionId: id, role: 'assistant', text: ' too late' })

    expect(replies(id)).toEqual(['I will commit it', 'Resumed.'])
  })
})

/*
 * Settings changed while waking up (#162). Waking reads settings and hands them to the process,
 * then waits for the process — a large Codex conversation can take a dozen-plus seconds. If
 * permissions were switched to safe during that wait, the UI and the store said safe while the
 * process actually ran with auto, and picking safe again did nothing because the manager's record
 * (running) already said safe.
 */
describe('a setting changed while waking or restarting still reaches the process (#162)', () => {
  it('leaves a process that ends up running with safe if it is switched to safe while an asleep auto session is waking', async () => {
    const id = await newSession('auto')
    await mgr.tenure.disposeAll() // an asleep session (the same state as a host restart)
    claude.hold()
    const asked = claude.asked.length
    const waking = rpc('agents.resumeSession', { sessionId: id })
    await until(() => claude.asked.length > asked)
    expect(claude.asked.at(-1)!.permissionPreset).toBe('auto') // waking has already passed auto along

    const changing = rpc('agents.updateSettings', { sessionId: id, permissionPreset: 'safe' })
    claude.release()
    await waking
    await changing

    expect(mgr.isLive(id)).toBe(true)
    expect(claude.last.disposed).toBe(false)
    expect(claude.last.opts.permissionPreset).toBe('safe')
  })

  it('a second change that arrives while a restart is running also reaches the process', async () => {
    const id = await newSession('auto')
    claude.hold()
    const asked = claude.asked.length
    const first = rpc('agents.updateSettings', { sessionId: id, effort: 'high' })
    await until(() => claude.asked.length > asked)

    const second = rpc('agents.updateSettings', { sessionId: id, permissionPreset: 'safe' })
    claude.release()
    await first
    await second

    expect(mgr.isLive(id)).toBe(true)
    expect(claude.last.disposed).toBe(false)
    expect(claude.last.opts).toMatchObject({ effort: 'high', permissionPreset: 'safe' })
  })
})

/*
 * A report the Assistant asked for (#166). Neither adapter emits turn_complete for a failed turn, only error — so a manager
 * reporting only on turn_complete would never report the failure, and a leftover flag would report an unrelated later turn as
 * "finished." The task is the request (docs/plans/mailbox.md §10.6.3): its answer is a report on it, a stop is the stop
 * notice's.
 */
describe('a report goes exactly once, however the turn ends (#166)', () => {
  const tick = () => new Promise((r) => setTimeout(r, 0))
  const handleOf = (id: string) => claude.created.filter((h) => h.sessionId === id).at(-1)!

  async function setup() {
    // The host's mail, as main.ts wires it
    wireHostMail(mgr, store)
    const read = mailReader(store)
    const orc = await mgr.assistant()
    // A session the Assistant started, in its own home: mail to it is work, as mail to a session the sender did not start is not
    const worker = (await mgr.createSession({ projectId: null, cwd: tmpdir(), tool: 'claude', permissionPreset: 'normal', askedBy: orc.id })).id
    const tools = claude.asked.find((o) => o.sessionId === orc.id)!.centraluTools!
    /** Centralu's reports to the Assistant on the tasks it gave the worker: Centralu's words, which the UI and the record read */
    const reports = () =>
      read
        .tasks(addressOf(orc.id), worker)
        .flatMap((t) => read.reportsOn(t.id))
        .map((r) => r.body)
    /** The Assistant's tasks to the worker that a stop notice told it went unanswered */
    const unanswered = () =>
      read.between('centralu', addressOf(orc.id), 'notice').flatMap((n) => (n.facts.unanswered ?? []).filter((u) => u.recipient === addressOf(worker)).map((u) => [u.id, u.why]))
    /** The Assistant mails the worker: work it is told the end of, or with `note`, a note that asks for nothing back */
    const send = async (text: string, note = false) => {
      const r = await tools.run('mail', { action: 'send', args: { to: worker, text, ...(note ? { kind: 'note' } : {}) } })
      expect(r.isError, r.text).toBeFalsy()
    }
    return { worker, send, w: handleOf(worker), reports, unanswered, tasks: () => read.tasks(addressOf(orc.id), worker) }
  }

  it('a failed turn is told once, by the stop notice; the next turn that ends at rest answers that task, and none after it does again', async () => {
    const { worker, send, w, reports, unanswered, tasks } = await setup()
    await send('fix the build')
    w.emit({ type: 'error', sessionId: worker, error: { code: 'internal', message: 'API Error: 400 bad model', retryable: true } })
    await tick()

    const [task] = tasks()
    expect(unanswered()).toEqual([[task!.id, 'error']])
    expect(reports()).toEqual([])

    // The task stays open after the stop: the turn the person continues it with answers it, once (stop-notices.ts `sessionsStopped`)
    await rpc('agents.send', { sessionId: worker, text: 'something asked directly' })
    w.emit({ type: 'turn_complete', sessionId: worker })
    await tick()
    expect(reports()).toHaveLength(1)
    // A turn assigned without asking for a report is not reported, nor is the answered task answered again
    await send('keep it quiet', true)
    w.emit({ type: 'turn_complete', sessionId: worker })
    await tick()
    expect(reports()).toHaveLength(1)
    expect(unanswered()).toHaveLength(1)
  })

  /*
   * #1233: words sent while that turn still runs are a note into the same work, and keep the report asked for. They must not
   * clear it, or the Assistant never hears the end of work it asked to hear of.
   */
  it('keeps the task asked for when more words go into the running turn without one: its answer comes once', async () => {
    const { worker, send, w, reports } = await setup()
    await send('let me know when it is done')
    await send('no, do this instead', true)
    w.emit({ type: 'turn_complete', sessionId: worker })
    await tick()
    expect(reports()).toHaveLength(1)
  })

  it('reports a completed turn as ended, not as a finished piece of work (#1902)', async () => {
    const { worker, send, w, reports } = await setup()
    await send('let me know when it is done')
    w.emit({ type: 'turn_complete', sessionId: worker })
    await tick()
    expect(reports()).toHaveLength(1)
    expect(reports()[0]).toContain('ended its turn')
    expect(reports()[0]).not.toContain('finished')
  })
})

/*
 * A session deleted or switched to another tool while waiting (#163). A wake that waits for the process must not seat the
 * handle and rewrite the row without checking whether the session still exists and is still the same tool.
 */
describe('deleting or switching tools while a session is waking up (#163)', () => {
  async function sleeping() {
    const id = await newSession()
    await mgr.tenure.disposeAll()
    return id
  }
  const listed = () => store.sessions.listSessions().map((x) => x.id)

  it('a session deleted while waking does not come back to life, and the process that just came up is closed', async () => {
    const id = await sleeping()
    claude.hold()
    const asked = claude.asked.length
    const waking = rpc('agents.resumeSession', { sessionId: id }) as Promise<{ resumed: boolean }>
    await until(() => claude.asked.length > asked)
    const deleting = rpc('agents.deleteSession', { sessionId: id })
    claude.release()
    expect((await waking).resumed).toBe(false)
    await deleting

    expect(listed()).not.toContain(id)
    expect(claude.last.disposed).toBe(true)
    expect(mgr.isLive(id)).toBe(false)
    // It does not come back even after the host restarts
    const again = new SessionManager(store, new Map<ToolName, AgentAdapter>([['claude', claude]]), () => {})
    expect(again.listSessions().map((x) => x.id)).not.toContain(id)
  })

  it('when also deleting the tool-side conversation, it deletes after the waking process has closed — not blocked by the lock', async () => {
    const id = await sleeping()
    claude.hold()
    const asked = claude.asked.length
    const waking = rpc('agents.resumeSession', { sessionId: id })
    await until(() => claude.asked.length > asked)
    const deleting = rpc('agents.deleteSession', { sessionId: id, deleteExternal: true })
    claude.release()
    await waking
    await deleting

    expect(listed()).not.toContain(id)
  })

  it('if waking was started from a send, the agent of a deleted session never receives that message', async () => {
    const id = await sleeping()
    claude.hold()
    const asked = claude.asked.length
    const sending = rpc('agents.send', { sessionId: id, text: 'rm the old build dir' })
    const failed = sending.then(() => null, (e: Error) => e)
    await until(() => claude.asked.length > asked)
    const deleting = rpc('agents.deleteSession', { sessionId: id })
    claude.release()
    await deleting

    expect(await failed).toBeInstanceOf(Error)
    expect(claude.last.sent).toEqual([])
    expect(listed()).not.toContain(id)
  })

  it('switching tools while waking leaves no process of the old tool behind', async () => {
    const id = await sleeping()
    claude.hold()
    const asked = claude.asked.length
    const waking = rpc('agents.resumeSession', { sessionId: id }) as Promise<{ resumed: boolean }>
    await until(() => claude.asked.length > asked)
    const switching = rpc('agents.switchTool', { sessionId: id, tool: 'codex' })
    claude.release()
    await waking
    await switching

    expect(claude.last.disposed).toBe(true)
    expect(mgr.isLive(id)).toBe(false)
    const m = mgr.listSessions().find((x) => x.id === id)!
    expect(m.tool).toBe('codex')
    expect(m.externalId).toBe(null)
  })

  it('a wake started while a tool switch is confirming also does not seat the old tool\'s handle', async () => {
    const id = await sleeping()
    codex.detectGate = new Promise((r) => (codex.openDetect = r))
    const switching = rpc('agents.switchTool', { sessionId: id, tool: 'codex' })
    claude.hold()
    const asked = claude.asked.length
    const waking = rpc('agents.resumeSession', { sessionId: id }) as Promise<{ resumed: boolean }>
    await until(() => claude.asked.length > asked) // the wake still comes up with claude at this point
    codex.openDetect!()
    await switching
    claude.release()

    expect((await waking).resumed).toBe(false)
    expect(claude.last.disposed).toBe(true)
    expect(mgr.isLive(id)).toBe(false)
    expect(mgr.listSessions().find((x) => x.id === id)!.externalId).toBe(null)
  })

  it('switching tools mid-turn leaves meta and the store as idle too — not only the broadcast', async () => {
    const id = await newSession()
    await rpc('agents.send', { sessionId: id, text: 'a long job' })
    expect(mgr.listSessions().find((x) => x.id === id)!.state).toBe('working')

    await rpc('agents.switchTool', { sessionId: id, tool: 'codex' })
    expect(mgr.listSessions().find((x) => x.id === id)!.state).toBe('idle')
    expect(store.sessions.listSessions().find((x) => x.id === id)!.state).toBe('idle')
  })

  it('a worktree session deleted while checking its PR does not leave behind a row with no id', async () => {
    const p = (await trustedProject(rpc, tmpdir())) as { id: string }
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as { id: string }
    const internals = mgr as unknown as { meta: Map<string, { worktree: unknown }> }
    internals.meta.get(s.id)!.worktree = { path: tmpdir(), branch: 'centralu/x', base: 'main' }
    mgr.prLookup = async () => {
      await rpc('agents.deleteSession', { sessionId: s.id })
      return { number: 7, state: 'merged', url: 'u', headOid: 'abc' }
    }

    await mgr.merges.refreshMergedWorktrees(p.id)
    expect(mgr.listSessions().every((x) => typeof x.id === 'string')).toBe(true)
    expect(internals.meta.has(s.id)).toBe(false)
  })
})

/*
 * Changing settings mid-turn (#164). Neither adapter applies settings live, so changing a setting must not swap the process out
 * immediately: the running turn would vanish, while the UI still says "(from next turn)."
 */
describe('a setting changed mid-turn is applied once the turn ends (#164)', () => {
  it('does not bring the process down while working, and swaps it for one with the new settings once the turn ends', async () => {
    const id = await newSession()
    const running = claude.last
    await rpc('agents.send', { sessionId: id, text: 'a long job' })

    const r = (await rpc('agents.updateSettings', { sessionId: id, effort: 'high' })) as { applied?: string }
    expect(r.applied).toBe('after_turn')
    expect(running.disposed).toBe(false)
    expect(claude.last).toBe(running)

    running.emit({ type: 'turn_complete', sessionId: id })
    await until(() => claude.last !== running)
    expect(running.disposed).toBe(true)
    expect(claude.last.opts.effort).toBe('high')
  })

  it('does not cut off a turn waiting on approval either — applies the change once the turn ends, even if it ends with an error', async () => {
    const id = await newSession('safe')
    const running = claude.last
    running.emit({ type: 'approval_request', sessionId: id, requestId: 'r1', detail: { kind: 'command', command: 'ls', cwd: '/' } })

    const r = (await rpc('agents.updateSettings', { sessionId: id, permissionPreset: 'auto' })) as { applied?: string }
    expect(r.applied).toBe('after_turn')
    expect(running.disposed).toBe(false)

    running.emit({ type: 'error', sessionId: id, error: { code: 'internal', message: 'API Error: 500', retryable: true } })
    await until(() => claude.last !== running)
    expect(claude.last.opts.permissionPreset).toBe('auto')
  })

  it('edits and normal replace no process: the running one is told the preset at once (#1525)', async () => {
    const id = await newSession('edits')
    const running = claude.last
    const r = (await rpc('agents.updateSettings', { sessionId: id, permissionPreset: 'normal' })) as { applied?: string }
    expect(r.applied).toBe('saved')
    expect(claude.last).toBe(running)
    expect(running.disposed).toBe(false)
    expect(running.presets).toEqual(['normal'])
    await rpc('agents.updateSettings', { sessionId: id, permissionPreset: 'edits' })
    expect(claude.last).toBe(running)
    expect(running.presets).toEqual(['normal', 'edits'])
    // Anything that changes the launch still replaces the process
    const safe = (await rpc('agents.updateSettings', { sessionId: id, permissionPreset: 'safe' })) as { applied?: string }
    expect(safe.applied).toBe('restarted')
    expect(claude.last).not.toBe(running)
    expect(claude.last.opts.permissionPreset).toBe('safe')
  })

  it('an idle session is swapped right away, and the response says so', async () => {
    const id = await newSession()
    const r = (await rpc('agents.updateSettings', { sessionId: id, effort: 'high' })) as { applied?: string }
    expect(r.applied).toBe('restarted')
    expect(claude.last.opts.effort).toBe('high')
  })
})

/*
 * An old conversation outside the list (#165). The "is it still in the tool" check before waking
 * only looked at the latest 200 conversations the tool gave back — a conversation older than the
 * 201st was blocked with "no record," even with a perfectly intact file, and pressing again just
 * returned the same 200.
 */
describe('when a tool\'s list is full, being absent from the list does not mean it is gone (#165)', () => {
  class Listing extends Adapter {
    rows: { externalId: string; updatedAt: number }[] = []
    failWith: string | null = null
    async listExternalSessions(_cwd: string, limit: number) {
      return this.rows.slice(0, limit).map((r) => ({ ...r, title: r.externalId, messageCount: 1 }))
    }
    override async createSession(opts: CreateSessionOpts, emit: EventSink) {
      if (this.failWith && opts.resumeExternalId) throw new Error(this.failWith)
      return super.createSession(opts, emit)
    }
  }
  let listing: Listing

  beforeEach(() => {
    listing = new Listing('claude')
    const adapters = new Map<ToolName, AgentAdapter>([['claude', listing]])
    mgr = new SessionManager(store, adapters, (e) => events.push(e))
    rpc = createRpcHandler(mgr, adapters)
  })

  /** n conversations newer than this session's conversation (ext-1) */
  const newer = (n: number) => Array.from({ length: n }, (_, i) => ({ externalId: `newer-${i}`, updatedAt: 1_000_000 - i }))

  it('wakes a conversation even 250 newer conversations behind it', async () => {
    const id = await newSession()
    await mgr.tenure.disposeAll()
    listing.rows = newer(250)

    const r = (await rpc('agents.resumeSession', { sessionId: id })) as { resumed: boolean; reason?: string }
    expect(r.reason).toBeUndefined()
    expect(r.resumed).toBe(true)
  })

  it('when the list really is complete, still says "no record," as before', async () => {
    const id = await newSession()
    await mgr.tenure.disposeAll()
    listing.rows = newer(3)

    const r = (await rpc('agents.resumeSession', { sessionId: id })) as { resumed: boolean; reason?: string }
    expect(r.resumed).toBe(false)
    expect(r.reason).toMatch(/has no record of this conversation/)
  })

  it('when resuming fails for a different reason, returns the real error even with a full list', async () => {
    const id = await newSession()
    await mgr.tenure.disposeAll()
    listing.rows = newer(250)
    listing.failWith = 'API Error: 529 overloaded'

    const r = (await rpc('agents.resumeSession', { sessionId: id })) as { resumed: boolean; reason?: string }
    expect(r.resumed).toBe(false)
    expect(r.reason).toContain('529 overloaded')
  })
})

describe('shutting down gives closed processes a moment to leave (#353)', () => {
  it('asks each adapter to settle once every handle is disposed, and waits for it', async () => {
    await newSession()
    const order: string[] = []
    claude.last.lastWords = () => order.push('disposed')
    let settled = false
    claude.settle = async () => {
      order.push('settle')
      await new Promise((r) => setTimeout(r, 10))
      settled = true
    }
    await mgr.tenure.disposeAll()
    expect(order).toEqual(['disposed', 'settle'])
    expect(settled).toBe(true)
  })
})
