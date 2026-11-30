/**
 * The mailbox's delivery into real sessions (#1347, docs/plans/mailbox.md §5, §7.1, §9.2): a session at rest is woken with the
 * frame stamped as Centralu's channel and a compact line in its conversation, never a user message; one in a turn or asleep
 * keeps its mail until it can take it; and a session that is gone is not woken.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { setupOfDetection, type NormalizedEvent, type SessionInfo } from '@cc/protocol'
import { signInRecheckFor, ToolSignIns } from '../tool-sign-ins.js'
import type { InputObserver } from '../adapters/contract.js'
import { PERSON } from '../mail/address.js'
import type { HostMail } from '../mail/host-mail.js'
import { MAIL_ACCEPT_MS } from './mail-accept.js'
import { FakeHandle, managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import { addressOf, mailReader, wireHostMail } from './host-mail.test-helpers.js'
import { turnsOf } from '../dev-services/store/mailbox-turns.test-helpers.js'

let w: ReturnType<typeof managerWorld>
let m: HostMail
let read: ReturnType<typeof mailReader>
let clock = { t: 1_800_000_000_000 }

beforeEach(() => {
  w = managerWorld()
  clock = { t: 1_800_000_000_000 }
  // The timers are not used: a test looks at a mailbox when it says so
  m = wireHostMail(w.mgr, w.store, { now: () => clock.t })
  read = mailReader(w.store)
  m.delivery.start()
})
afterEach(() => m.delivery.stop())

/** A message from `from` to the session, waiting for the mailbox to deliver it */
const send = (from: string, sessionId: string, text: string, needsReply = false) => m.service.send(from, { to: [addressOf(sessionId)], text, needsReply }).message
/** Work the person gives the session through the mailbox, not yet delivered */
const personTask = (sessionId: string, text: string) => m.service.task(PERSON, addressOf(sessionId), { text, origin: 'person', delivered: false })
const create = async () => {
  const project = (await trustedProject(w.rpc, tmpdir())) as { id: string }
  return (await w.rpc('agents.createSession', { projectId: project.id, cwd: tmpdir(), tool: 'claude' })) as SessionInfo
}
const handleOf = (id: string): FakeHandle => {
  const h = w.adapter.handleOf(id)
  if (!h) throw new Error(`no process for ${id}`)
  return h
}
const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve()
  await new Promise<void>((r) => setImmediate(r))
}
/** Moves the clock past the 2 s debounce and looks at the mailbox, as its timer would */
const due = async (sessionId: string) => {
  clock.t += 3_000
  await m.delivery.process(addressOf(sessionId))
  await settle()
}
const stored = (sessionId: string) => w.store.messages.loadMessages(sessionId, 200)
const mailLines = (sessionId: string) => stored(sessionId).filter((m) => m.kind === 'marker' && (m.payload as { label?: string }).label === 'mail')

describe('a session at rest is woken by mail', () => {
  it('with the frame as the CLI’s input stamped as the channel of Centralu, a line in the conversation, and no message of the person’s', async () => {
    const giver = await create()
    const worker = await create()
    const sent = send(addressOf(giver.id), worker.id, 'please land it')
    const userRowsBefore = stored(worker.id).filter((m) => m.role === 'user').length
    await due(worker.id)

    const h = handleOf(worker.id)
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0]).toContain('[SYSTEM NOTIFICATION - NOT USER INPUT]')
    expect(h.sent[0]).toContain(`id="${sent.id}"`)
    // A session's words flow up: the wake names the message, and the receiver reads its words with the mail tool (§8.3)
    expect(h.sent[0]).not.toContain('please land it')
    expect(h.origins[0]).toEqual({ kind: 'channel', server: 'centralu' })
    // The conversation keeps a compact line from Centralu's record, and no user row: nothing reads as the person
    expect(stored(worker.id).filter((m) => m.role === 'user')).toHaveLength(userRowsBefore)
    expect(mailLines(worker.id)).toHaveLength(1)
    expect(mailLines(worker.id)[0]!.payload).toMatchObject({ type: 'notice', level: 'info', from: 'Centralu', label: 'mail', text: '1 message from a session of your project' })
    // The line names the message it stands for and its chain, so the window can fold it open to it (#2333)
    expect(mailLines(worker.id)[0]!.payload).toMatchObject({ mail: [{ threadId: sent.id, messageId: sent.id }] })
    expect(w.events.some((e: NormalizedEvent) => e.type === 'user_message' && e.sessionId === worker.id)).toBe(false)
    expect(read.row(sent.id, addressOf(worker.id))!.deliveredAt).not.toBeNull()
  })

  it("a delegated task shown as its sender's message is not in the line's messages too; the mail beside it is (#2333 review)", async () => {
    const giver = await create()
    const worker = await create()
    const task = m.service.task(addressOf(giver.id), addressOf(worker.id), { text: 'land the branch', origin: 'agent_session', delivered: false })
    const note = send(addressOf(giver.id), worker.id, 'and the docs')
    await due(worker.id)
    // The task stands in the conversation as the giver's message
    expect(stored(worker.id).filter((r) => r.role === 'user').map((r) => (r.payload as { text: string }).text)).toEqual(['land the branch'])
    // The line counts what it opens to: the note, not the task shown above it
    const line = mailLines(worker.id)[0]!.payload as { text: string; mail?: { messageId: string }[] }
    expect(line.text).toBe('1 message from a session of your project')
    expect(line.mail?.map((d) => d.messageId)).toEqual([note.id])
    expect(line.mail?.map((d) => d.messageId)).not.toContain(task.id)
  })

  it("a delegated task shown alone leaves no mail line: the giver's message is the whole of it (#2333 review)", async () => {
    const giver = await create()
    const worker = await create()
    m.service.task(addressOf(giver.id), addressOf(worker.id), { text: 'land the branch', origin: 'agent_session', delivered: false })
    await due(worker.id)
    expect(stored(worker.id).filter((r) => r.role === 'user').map((r) => (r.payload as { text: string }).text)).toEqual(['land the branch'])
    expect(mailLines(worker.id)).toEqual([])
  })

  // The fake tool gives every session the same conversation id, so a test that wakes a session uses one session and the person to give it work

  it('a session asleep is resumed to take it', async () => {
    // A tool whose sessions can sleep (as app-notice.test.ts puts one to sleep)
    Object.assign(w.adapter.capabilities, { backgroundTasks: true })
    const worker = await create()
    expect(await w.mgr.processes.sleepSession(worker.id)).toBe(true)
    expect(w.mgr.mail.mailSessions().receiver(worker.id)).toEqual({ kind: 'ready', live: false, quiet: false, auto: false })
    personTask(worker.id, 'wake up')
    await due(worker.id)
    expect(handleOf(worker.id).sent.some((t) => t.includes('> wake up'))).toBe(true)
  })

  it('mail for a session in a turn waits for the turn’s end, which pokes it', async () => {
    const worker = await create()
    handleOf(worker.id).send('working')
    expect(w.mgr.sessionInfo(worker.id)?.state).toBe('working')
    personTask(worker.id, 'after this turn')
    await due(worker.id)
    expect(handleOf(worker.id).sent).toEqual(['working'])

    handleOf(worker.id).finishTurn()
    await settle()
    expect(handleOf(worker.id).sent.some((t) => t.includes('> after this turn'))).toBe(true)
  })

  it('mail for a session with a card standing waits: it is never taken as the answer, and goes once the card is answered', async () => {
    const worker = await create()
    handleOf(worker.id).emitApproval('req-1')
    expect(w.mgr.sessionInfo(worker.id)?.state).toBe('waiting_approval')
    personTask(worker.id, 'after the card')
    await due(worker.id)
    expect(handleOf(worker.id).sent).toEqual([])
    // The card is answered by the person's decision, and only then does the session take the mail
    handleOf(worker.id).respondApproval('req-1', 'deny')
    await settle()
    expect(handleOf(worker.id).sent.filter((t) => t.includes('> after the card'))).toHaveLength(1)
  })
})

describe('the mail tool of an ordinary session', () => {
  it('answers through the real tool bundle the host gives the session, not a fake: its inbox, and a task it was given', async () => {
    const worker = await create()
    const empty = await w.mgr.runCentraluTool(worker.id, 'mail', { action: 'inbox' })
    expect(empty).toEqual({ text: 'Your mailbox is empty.' })
    // In a turn, so the task waits for its end and the inbox lists it: at rest it goes in at once, and read
    handleOf(worker.id).send('working')
    const task = personTask(worker.id, 'please')
    const listed = await w.mgr.runCentraluTool(worker.id, 'mail', { action: 'inbox' })
    expect(listed.isError).toBeUndefined()
    expect(listed.text).toContain(task.id)
    const opened = await w.mgr.runCentraluTool(worker.id, 'mail', { action: 'read', thread: task.id })
    expect(opened.text).toContain('> please')
  })
})

describe('the mail tool of the Assistant', () => {
  it('is a command behind centralu_run, answered by the real tool bundle; called bare it is refused naming centralu_run', async () => {
    const orc = await w.mgr.createSession({ projectId: null, cwd: tmpdir(), tool: 'claude', permissionPreset: 'normal', kind: 'orchestrator' })
    // In a turn, so the task waits for its end and the inbox lists it
    handleOf(orc.id).send('working')
    const task = personTask(orc.id, 'tell me when it lands')
    const run = (args: Record<string, unknown>) => w.mgr.runCentraluTool(orc.id, 'centralu_run', { command: 'mail', args })
    expect((await run({ action: 'inbox' })).text).toContain(task.id)
    expect((await run({ action: 'read', thread: task.id })).text).toContain('> tell me when it lands')
    await expect(w.mgr.runCentraluTool(orc.id, 'mail', { action: 'inbox' })).rejects.toThrow('centralu_run(command="mail"')
  })
})

describe('the turn mail starts (§7.9)', () => {
  it('is recorded when the session is woken, with its work message, and ends with the session’s turn: empty when nothing was called, acted when a tool was', async () => {
    const worker = await create()
    const task = personTask(worker.id, 'first')
    await due(worker.id)
    expect(m.turns.current(worker.id)).toMatchObject({ by: 'mail', messageId: task.id, starter: task.id })
    expect(read.row(task.id, addressOf(worker.id))!.turnSeq).toBe(m.turns.current(worker.id)!.turnSeq)
    handleOf(worker.id).finishTurn()
    await settle()
    expect(m.turns.current(worker.id)).toBeUndefined()
    expect(turnsOf(w.store, worker.id)).toMatchObject([{ startedBy: 'mail', messageId: task.id, starterId: task.id, endedAt: expect.any(Number) }])
    const outcomes = () => turnsOf(w.store, worker.id).map((t) => t.outcome)
    expect(outcomes()).toEqual(['empty'])

    send(PERSON, worker.id, 'second')
    await due(worker.id)
    handleOf(worker.id).emitToolCall('Bash', 'ls')
    handleOf(worker.id).finishTurn()
    await settle()
    expect(outcomes()).toEqual(['empty', 'acted'])
  })
})

describe('a session restored from the trash', () => {
  it('takes the mail that waited for it, and the work it held is not given back', async () => {
    const worker = await create()
    const task = personTask(worker.id, 'the work it held')
    send(PERSON, worker.id, 'while you were away')
    await w.rpc('agents.deleteSession', { sessionId: worker.id })
    expect(read.row(task.id, addressOf(worker.id))).toMatchObject({ settled: 'gone' })
    clock.t += 3_000
    await w.rpc('trash.restore', { sessionId: worker.id })
    await settle()
    expect(handleOf(worker.id).sent.some((t) => t.includes('> while you were away'))).toBe(true)
    expect(handleOf(worker.id).sent.some((t) => t.includes('the work it held'))).toBe(false)
    expect(read.row(task.id, addressOf(worker.id))).toMatchObject({ settled: 'gone' })
  })
})

describe('what a session is to the delivery', () => {
  it('working is a turn, a standing card a card, a turn’s end is ready for its next message, gone is gone, idle is ready with whether it is live and takes quiet input', async () => {
    const s = await create()
    const port = w.mgr.mail.mailSessions()
    expect(port.receiver(s.id)).toEqual({ kind: 'ready', live: true, quiet: false, auto: false })
    ;(w.adapter as { quietInput?: boolean }).quietInput = true
    expect(port.receiver(s.id)).toEqual({ kind: 'ready', live: true, quiet: true, auto: false })
    handleOf(s.id).send('go')
    expect(port.receiver(s.id)).toEqual({ kind: 'busy', why: 'turn' })
    handleOf(s.id).emitApproval('r')
    expect(port.receiver(s.id)).toEqual({ kind: 'busy', why: 'card' })
    handleOf(s.id).respondApproval('r', 'deny')
    handleOf(s.id).finishTurn()
    // "Awaiting input": the turn is over
    expect(w.mgr.sessionInfo(s.id)?.state).toBe('waiting_input')
    expect(port.receiver(s.id)).toEqual({ kind: 'ready', live: true, quiet: true, auto: false })
    expect(port.receiver('no-such-session')).toEqual({ kind: 'gone' })
  })

  it('a host that is leaving delivers nothing more, also to a session it was in the middle of waking', async () => {
    const worker = await create()
    const h = handleOf(worker.id)
    const before = h.sent.length
    await w.mgr.tenure.disposeAll()
    const input = { text: 'mail', quiet: false, line: '✉ 1 message' }
    await expect(w.mgr.mail.mailSessions().deliver(worker.id, input)).rejects.toThrow()
    await expect(w.mgr.mail.mailSessions().deliver(worker.id, { ...input, quiet: true })).rejects.toThrow()
    expect(h.sent.length).toBe(before)
    // And it says it is not at rest, so the delivery does not even try
    expect(w.mgr.mail.mailSessions().receiver(worker.id)).toEqual({ kind: 'busy', why: 'turn' })
  })

  it('a failure the tool tells after the wait for it ran out reaches the delivery, through the manager’s port', async () => {
    const worker = await create()
    let observer!: InputObserver
    Object.assign(handleOf(worker.id), {
      sendTracked: (_text: string, o: InputObserver) => {
        observer = o
        return new Promise<void>(() => {})
      },
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const late = vi.fn()
      const delivered = w.mgr.mail.mailSessions().deliver(worker.id, { text: 'mail', quiet: false, line: '✉ 1 message' }, late)
      await vi.advanceTimersByTimeAsync(MAIL_ACCEPT_MS + 1_000)
      await delivered
      observer.fail(new Error('the session closed with it queued'))
      expect(late).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a session in the trash is not woken, and its mail stays', async () => {
    const giver = await create()
    const worker = await create()
    const sent = send(addressOf(giver.id), worker.id, 'x')
    await w.rpc('agents.deleteSession', { sessionId: worker.id })
    await due(worker.id)
    expect(w.mgr.mail.mailSessions().receiver(worker.id)).toEqual({ kind: 'gone' })
    expect(read.row(sent.id, addressOf(worker.id))).toMatchObject({ deliveredAt: null, settled: null })
  })
})

/** A tool a turn found signed out holds the mail to its sessions until it is signed in again (#2445), rather than failing turn after turn */
describe('mail to a session whose tool is signed out', () => {
  it('waits, starting no turn, and goes once a detect finds the tool signed in', async () => {
    const tools = { sessions: () => w.mgr.listSessions(), adapters: new Map(), mail: () => w.mgr.mail.hooks }
    const recheck = signInRecheckFor(tools)
    const signIns = new ToolSignIns(() => {}, (id) => w.mgr.sessionInfo(id)?.tool, recheck)
    m.delivery.stop()
    w = managerWorld({ signIns })
    m = wireHostMail(w.mgr, w.store, { now: () => clock.t })
    m.delivery.start()
    const worker = await create()
    handleOf(worker.id).finishTurn()
    signIns.observe({ type: 'error', sessionId: worker.id, error: { code: 'not_logged_in', message: 'Not signed in.', retryable: false } })
    expect(w.mgr.mail.mailSessions().receiver(worker.id)).toEqual({ kind: 'busy', why: 'signed_out' })
    const before = handleOf(worker.id).sent.length
    personTask(worker.id, 'land it')
    await due(worker.id)
    expect(handleOf(worker.id).sent).toHaveLength(before)
    // The re-check sees it waiting; a detect that cannot tell keeps it held
    expect(recheck.held('claude')).toBe(true)
    signIns.detected('claude', setupOfDetection(false, false))
    expect(w.mgr.mail.mailSessions().receiver(worker.id)).toEqual({ kind: 'busy', why: 'signed_out' })
    // Signed in from a terminal, as the next detect finds: the mail goes
    signIns.detected('claude', setupOfDetection(true, true))
    await due(worker.id)
    expect(handleOf(worker.id).sent.some((t) => t.includes('> land it'))).toBe(true)
  })

  /*
   * A host that starts while the store holds mail for a session of a tool still signed out (#2614): its sign-in record is new, as a
   * restart's or an update's is, so only the start's own detect can hold the mail before delivery gives it to a turn that ends signed out
   */
  it('a new host holds mail waiting for a tool still signed out until a detect finds it signed in', async () => {
    let signedIn = false
    const claude = { detect: async () => ({ tool: 'claude' as const, installed: true, loggedIn: signedIn, detail: '' }) }
    const signIns = new ToolSignIns(() => {}, (id) => w.mgr.sessionInfo(id)?.tool, signInRecheckFor({ sessions: () => w.mgr.listSessions(), adapters: new Map([['claude', claude]]), mail: () => w.mgr.mail.hooks }))
    m.delivery.stop()
    w = managerWorld({ signIns })
    m = wireHostMail(w.mgr, w.store, { now: () => clock.t })
    const worker = await create()
    handleOf(worker.id).finishTurn()
    const before = handleOf(worker.id).sent.length
    personTask(worker.id, 'land it')
    const checked = signIns.checkAtStart(['claude'])
    m.delivery.start()
    await checked
    await due(worker.id)
    expect(handleOf(worker.id).sent).toHaveLength(before)
    expect(w.mgr.mail.mailSessions().receiver(worker.id)).toEqual({ kind: 'busy', why: 'signed_out' })
    signedIn = true
    signIns.detected('claude', setupOfDetection(true, true))
    await due(worker.id)
    expect(handleOf(worker.id).sent.some((t) => t.includes('> land it'))).toBe(true)
  })
})
