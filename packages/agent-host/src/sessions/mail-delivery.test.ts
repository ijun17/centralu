/**
 * The mailbox's delivery into real sessions (#1347, docs/plans/mailbox.md §5, §7.1, §9.2): a session at rest is woken with the
 * frame stamped as Centralu's channel and a compact line in its conversation, never a user message; one in a turn or asleep
 * keeps its mail until it can take it; and a session that is gone is not woken.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import type { NormalizedEvent, SessionInfo } from '@cc/protocol'
import type { InputObserver } from '../adapters/contract.js'
import { PERSON } from '../mail/address.js'
import type { HostMail } from '../mail/host-mail.js'
import { MAIL_ACCEPT_MS } from './mail-accept.js'
import { FakeHandle, managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import { addressOf, mailReader, wireHostMail } from './host-mail.test-helpers.js'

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
const send = (from: string, sessionId: string, text: string, needsReply = false) => m.mailbox.send(from, { to: addressOf(sessionId), text, needsReply })
/** Work the person gives the session through the mailbox, not yet delivered */
const personTask = (sessionId: string, text: string) => m.mailbox.send(PERSON, { to: addressOf(sessionId), text, needsReply: true })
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
  it('whole as the CLI’s input stamped as the channel of Centralu, a line in the conversation, and no message of the person’s', async () => {
    const giver = await create()
    const worker = await create()
    const sent = send(addressOf(giver.id), worker.id, 'please land it')
    const userRowsBefore = stored(worker.id).filter((m) => m.role === 'user').length
    await due(worker.id)

    const h = handleOf(worker.id)
    expect(h.sent).toHaveLength(1)
    // One mail is given whole, its words quoted after Centralu's line, and marked read (W7)
    expect(h.sent[0]).toContain('[Centralu] Mail from "')
    expect(h.sent[0]).toContain(`Id: ${sent.id}`)
    expect(h.sent[0]).toContain('> please land it')
    expect(h.origins[0]).toEqual({ kind: 'channel', server: 'centralu' })
    // The conversation keeps a compact line from Centralu's record, and no user row: nothing reads as the person
    expect(stored(worker.id).filter((m) => m.role === 'user')).toHaveLength(userRowsBefore)
    expect(mailLines(worker.id)).toHaveLength(1)
    expect(mailLines(worker.id)[0]!.payload).toMatchObject({ type: 'notice', level: 'info', from: 'Centralu', label: 'mail', text: '1 message from a session' })
    // The line names the message it stands for and its chain, so the window can fold it open to it (#2333)
    expect(mailLines(worker.id)[0]!.payload).toMatchObject({ mail: [{ messageId: sent.id }] })
    expect(w.events.some((e: NormalizedEvent) => e.type === 'user_message' && e.sessionId === worker.id)).toBe(false)
    expect(read.row(sent.id, addressOf(worker.id))).toMatchObject({ deliveredAt: expect.any(Number), readAt: expect.any(Number) })
  })

  // The fake tool gives every session the same conversation id, so a test that wakes a session uses one session and the person to give it work

  it('a session asleep is resumed to take it', async () => {
    // A tool whose sessions can sleep
    Object.assign(w.adapter.capabilities, { backgroundTasks: true })
    const worker = await create()
    expect(await w.mgr.processes.sleepSession(worker.id)).toBe(true)
    expect(w.mgr.mail.mailSessions().receiver(worker.id)).toEqual({ kind: 'ready', live: false, quiet: false })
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
    const empty = await w.mgr.runCentraluTool(worker.id, 'mail', { action: 'read' })
    expect(empty).toEqual({ text: 'No unread mail.' })
    // In a turn, so the task waits for its end and the inbox lists it: at rest it goes in at once, and read
    handleOf(worker.id).send('working')
    const task = personTask(worker.id, 'please')
    const listed = await w.mgr.runCentraluTool(worker.id, 'mail', { action: 'read' })
    expect(listed.isError).toBeUndefined()
    expect(listed.text).toContain(task.id)
    const opened = await w.mgr.runCentraluTool(worker.id, 'mail', { action: 'read', args: { mailId: task.id } })
    expect(opened.text).toContain('> please')
  })
})

describe('the mail tool of the Assistant', () => {
  it("is its own tool, as every session's, answered by the real tool bundle", async () => {
    const orc = await w.mgr.createSession({ projectId: null, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask', kind: 'orchestrator' })
    // In a turn, so the task waits for its end and the inbox lists it
    handleOf(orc.id).send('working')
    const task = personTask(orc.id, 'tell me when it lands')
    const run = (args?: Record<string, unknown>) => w.mgr.runCentraluTool(orc.id, 'mail', { action: 'read', ...(args ? { args } : {}) })
    expect((await run()).text).toContain(task.id)
    expect((await run({ mailId: task.id })).text).toContain('> tell me when it lands')
  })
})

describe('a session restored from the trash', () => {
  // Handled takes only the mark off (design 5.4): the mail itself is still the reader's
  it('takes the mail that waited for it, the work it held among it, marked handled', async () => {
    const worker = await create()
    // In a turn, so the mail waits for its end
    handleOf(worker.id).send('working')
    const task = personTask(worker.id, 'the work it held')
    send(PERSON, worker.id, 'while you were away')
    await w.rpc('agents.deleteSession', { sessionId: worker.id })
    expect(read.row(task.id, addressOf(worker.id))).toMatchObject({ settled: 'done' })
    clock.t += 3_000
    await w.rpc('trash.restore', { sessionId: worker.id })
    await settle()
    // Both in one input, listed (W9)
    expect(handleOf(worker.id).sent.some((t) => t.includes('2 messages') && t.includes('"while you were away"') && t.includes('"the work it held"'))).toBe(true)
    expect(read.row(task.id, addressOf(worker.id))).toMatchObject({ settled: 'done' })
  })
})

describe('what a session is to the delivery', () => {
  it('working is a turn, a standing card a card, a turn’s end is ready for its next message, gone is gone, idle is ready with whether it is live and takes quiet input', async () => {
    const s = await create()
    const port = w.mgr.mail.mailSessions()
    expect(port.receiver(s.id)).toEqual({ kind: 'ready', live: true, quiet: false })
    ;(w.adapter as { quietInput?: boolean }).quietInput = true
    expect(port.receiver(s.id)).toEqual({ kind: 'ready', live: true, quiet: true })
    handleOf(s.id).send('go')
    expect(port.receiver(s.id)).toEqual({ kind: 'busy', why: 'turn' })
    // A standing card is a turn: mail waits for its end, as the person's typing does into a tool that takes none mid-turn
    handleOf(s.id).emitApproval('r')
    expect(port.receiver(s.id)).toEqual({ kind: 'busy', why: 'turn' })
    handleOf(s.id).respondApproval('r', 'deny')
    handleOf(s.id).finishTurn()
    // "Awaiting input": the turn is over
    expect(w.mgr.sessionInfo(s.id)?.state).toBe('waiting_input')
    expect(port.receiver(s.id)).toEqual({ kind: 'ready', live: true, quiet: true })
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

})

/** A usage limit or a tool signed out holds back no typing, so no mail either (design §5.3): it goes in, and the tool's refusal is the tool's */
describe('mail to a session at its usage limit or signed out', () => {
  it('goes in as the person\'s typing does, with no hold of its own', async () => {
    const worker = await create()
    handleOf(worker.id).send('go')
    w.mgr.events.onEvent({ type: 'state_change', sessionId: worker.id, state: 'limited' })
    expect(w.mgr.sessionInfo(worker.id)?.state).toBe('limited')
    expect(w.mgr.mail.mailSessions().receiver(worker.id)).toMatchObject({ kind: 'ready' })
    w.mgr.events.onEvent({ type: 'error', sessionId: worker.id, error: { code: 'not_logged_in', message: 'Not signed in.', retryable: false } })
    expect(w.mgr.mail.mailSessions().receiver(worker.id)).toMatchObject({ kind: 'ready' })
    personTask(worker.id, 'land it')
    await due(worker.id)
    expect(handleOf(worker.id).sent.some((t) => t.includes('> land it'))).toBe(true)
  })
})

/*
 * A stop by the person (owner 12-06): what waited at the stop waits on, across a new delivery as a new host would start one, until the session
 * runs again; the stop is kept as `mail_stopped:<session>` and a turn opening clears it
 */
describe('a session the person stopped', () => {
  const stop = (id: string) => {
    handleOf(id).emitEvent({ type: 'state_change', sessionId: id, state: 'working' })
    handleOf(id).emitEvent({ type: 'state_change', sessionId: id, state: 'waiting_input', reason: 'interrupted' })
  }

  it('is not woken by what waited at the stop, also by a new delivery, until a turn opens', async () => {
    const giver = await create()
    const s = await create()
    handleOf(s.id).emitEvent({ type: 'state_change', sessionId: s.id, state: 'working' })
    const asked = send(addressOf(giver.id), s.id, 'Which branch?', true)
    stop(s.id)
    await due(s.id)
    expect(w.store.settings.appSetting(`mail_stopped:${s.id}`)).not.toBeNull()
    expect(handleOf(s.id).sent).toEqual([])
    m.delivery.stop()
    m = wireHostMail(w.mgr, w.store, { now: () => clock.t })
    m.delivery.start()
    await due(s.id)
    expect(handleOf(s.id).sent).toEqual([])
    // The person's message runs it again: the stop is cleared, and what waited goes at its next rest
    handleOf(s.id).emitEvent({ type: 'state_change', sessionId: s.id, state: 'working' })
    expect(w.store.settings.appSetting(`mail_stopped:${s.id}`)).toBeNull()
    handleOf(s.id).emitEvent({ type: 'turn_complete', sessionId: s.id })
    await due(s.id)
    expect(handleOf(s.id).sent.join('\n')).toContain(asked.id)
  })
})
