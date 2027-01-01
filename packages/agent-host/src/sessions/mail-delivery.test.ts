import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import type { NormalizedEvent, SessionInfo } from '@cc/protocol'
import type { InputObserver } from '../adapters/contract.js'
import { SERVER_OVERLOADED } from '../adapters/overloaded.js'
import { PERSON } from '../kernel/address.js'
import type { HostMail } from '../mail/port.js'
import { MAIL_ACCEPT_MS, MAIL_KEPT_MS } from '../mail/mail.test-helpers.js'
import { FakeHandle, managerWorld } from './manager.test-helpers.js'
import { testHost } from '../test-host.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import { addressOf, mailReader, wireHostMail } from './host-mail.test-helpers.js'

let w: ReturnType<typeof managerWorld>
let m: HostMail
let read: ReturnType<typeof mailReader>
let clock = { t: 1_800_000_000_000 }

beforeEach(() => {
  w = managerWorld()
  clock = { t: 1_800_000_000_000 }
  m = wireHostMail(w.mgr, w.store, { now: () => clock.t })
  read = mailReader(w.store)
  m.delivery.start()
})
afterEach(() => {
  vi.useRealTimers()
  m.delivery.stop()
})

const send = (from: string, sessionId: string, text: string, needsReply = false) => m.mailbox.send(from, { to: addressOf(sessionId), text, needsReply })
const personTask = (sessionId: string, text: string) => m.mailbox.send(PERSON, { to: addressOf(sessionId), text, needsReply: true })
const create = async () => {
  const project = (await trustedProject(w.rpc, tmpdir())) as { id: string }
  return (await w.rpc('agents.createSession', { projectId: project.id, cwd: tmpdir(), tool: 'claude' })) as SessionInfo
}
const ask = (id: string, requestId: string) => void w.mgr.cards.hostCards.askHost(id, { kind: 'other', raw: 'May I?' }, undefined, { requestId })
const handleOf = (id: string): FakeHandle => {
  const h = w.adapter.handleOf(id)
  if (!h) throw new Error(`no process for ${id}`)
  return h
}
const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve()
  await new Promise<void>((r) => setImmediate(r))
}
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
    expect(h.sent[0]).toContain('[Centralu] Note from agent "')
    expect(h.sent[0]).toContain(`Id: ${sent.id}`)
    expect(h.sent[0]).toContain('> please land it')
    expect(h.origins[0]).toEqual({ kind: 'channel', server: 'centralu' })
    expect(stored(worker.id).filter((m) => m.role === 'user')).toHaveLength(userRowsBefore)
    expect(mailLines(worker.id)).toHaveLength(1)
    expect(mailLines(worker.id)[0]!.payload).toMatchObject({ type: 'notice', level: 'info', from: 'Centralu', label: 'mail', text: '1 message from a session' })
    expect(mailLines(worker.id)[0]!.payload).toMatchObject({ mail: [{ messageId: sent.id }] })
    expect(w.events.some((e: NormalizedEvent) => e.type === 'user_message' && e.sessionId === worker.id)).toBe(false)
    expect(read.row(sent.id, addressOf(worker.id))).toMatchObject({ deliveredAt: expect.any(Number), readAt: expect.any(Number) })
  })

  it('a session asleep is resumed to take it', async () => {
    const worker = await create()
    expect(await w.mgr.processes.sleepSession(worker.id)).toBe(true)
    expect(w.mgr.mail.view.mailSessions().receiver(worker.id)).toEqual({ kind: 'ready', live: false, quiet: false })
    personTask(worker.id, 'wake up')
    await due(worker.id)
    expect(handleOf(worker.id).sent.some((t) => t.includes('> wake up'))).toBe(true)
  })

  it('mail for a session whose turn is being stopped waits for its end, which pokes it', async () => {
    const worker = await create()
    handleOf(worker.id).send('working')
    Object.assign(handleOf(worker.id), { stopping: () => true })
    expect(w.mgr.table.sessionInfo(worker.id)?.state).toBe('working')
    personTask(worker.id, 'after this turn')
    await due(worker.id)
    expect(handleOf(worker.id).sent).toEqual(['working'])

    handleOf(worker.id).finishTurn()
    await settle()
    expect(handleOf(worker.id).sent.some((t) => t.includes('> after this turn'))).toBe(true)
  })

  it('a card that outlives its turn holds back sleep, which goes on after its answer (#3340)', async () => {
    const worker = await create()
    handleOf(worker.id).send('working')
    ask(worker.id, 'req-1')
    handleOf(worker.id).finishTurn()
    expect(w.mgr.table.sessionInfo(worker.id)).toMatchObject({ state: 'waiting_input', pendingApproval: { requestId: 'req-1' } })
    expect(await w.mgr.processes.sleepSession(worker.id)).toBe(false)
    w.mgr.inputs.respondApproval(worker.id, 'req-1', 'deny')
    expect(await w.mgr.processes.sleepSession(worker.id)).toBe(true)
  })
})

describe('the mail tool of an ordinary session', () => {
  it('answers through the real tool bundle the host gives the session, not a fake: its inbox, and a task it was given', async () => {
    const worker = await create()
    const empty = await w.mgr.assistantSlot.runCentraluTool(worker.id, 'mail', { action: 'read' })
    expect(empty).toEqual({ text: 'No unread mail.' })
    handleOf(worker.id).send('working')
    const task = personTask(worker.id, 'please')
    const listed = await w.mgr.assistantSlot.runCentraluTool(worker.id, 'mail', { action: 'read' })
    expect(listed.isError).toBeUndefined()
    expect(listed.text).toContain(task.id)
    const opened = await w.mgr.assistantSlot.runCentraluTool(worker.id, 'mail', { action: 'read', args: { mailId: task.id } })
    expect(opened.text).toContain('> please')
  })
})

describe('the line of a mail a session sent (#2985)', () => {
  it('is for the person only: it reaches no agent, as input or a read, and moves no state, wait or mail news', async () => {
    const giver = await create()
    const worker = await create()
    handleOf(giver.id).send('working')
    const sentBefore = handleOf(giver.id).sent.length
    const marks = () => {
      const s = w.mgr.table.sessionInfo(giver.id)!
      return { state: s.state, waitingSince: s.waitingSince }
    }
    const before = marks()
    const eventsBefore = w.events.length
    const sent = await w.mgr.assistantSlot.runCentraluTool(giver.id, 'mail', { action: 'send', args: { to: worker.id, kind: 'note', text: 'The parser is ported; the lexer is next.' } })
    const id = / as (\S+?)[.:,](?: |$)/.exec(sent.text)![1]!
    const lines = stored(giver.id).filter((r) => r.kind === 'marker' && (r.payload as { sent?: boolean }).sent === true)
    expect(lines.map((r) => r.payload)).toEqual([expect.objectContaining({ type: 'notice', from: 'Centralu', label: 'mail', text: 'Sent a mail', mail: [{ messageId: id }] })])
    expect(JSON.stringify(lines)).not.toMatch(/parser|lexer/)
    expect(handleOf(giver.id).sent.slice(sentBefore)).toEqual([])
    const read = await w.mgr.assistantSlot.runCentraluTool(worker.id, 'sessions', { action: 'read', args: { sessionId: giver.id } })
    expect(read.isError).toBeFalsy()
    expect(read.text).not.toMatch(new RegExp(`${id}|Sent a mail`))
    expect(marks()).toEqual(before)
    const news = w.events.slice(eventsBefore).filter((e: NormalizedEvent) => (e.type === 'state_change' && e.sessionId === giver.id) || (e.type === 'mail_changed' && e.arrived))
    expect(news).toEqual([])
  })
})

describe('the mail tool of the Assistant', () => {
  it("is its own tool, as every session's, answered by the real tool bundle", async () => {
    const orc = await w.mgr.starts.createSession({ projectId: null, cwd: tmpdir(), tool: 'claude', kind: 'orchestrator' })
    handleOf(orc.id).send('working')
    const task = personTask(orc.id, 'tell me when it lands')
    const run = (args?: Record<string, unknown>) => w.mgr.assistantSlot.runCentraluTool(orc.id, 'mail', { action: 'read', ...(args ? { args } : {}) })
    expect((await run()).text).toContain(task.id)
    expect((await run({ mailId: task.id })).text).toContain('> tell me when it lands')
  })
})

describe('what a session is to the delivery', () => {
  it('a turn and a standing card take it into the turn unless a Stop runs, a turn’s end is ready for its next message, gone is gone, idle is ready with whether it is live and takes quiet input', async () => {
    const s = await create()
    const port = w.mgr.mail.view.mailSessions()
    expect(port.receiver(s.id)).toEqual({ kind: 'ready', live: true, quiet: false })
    ;(w.adapter as { quietInput?: boolean }).quietInput = true
    expect(port.receiver(s.id)).toEqual({ kind: 'ready', live: true, quiet: true })
    handleOf(s.id).send('go')
    expect(port.receiver(s.id)).toEqual({ kind: 'ready', live: true, quiet: true, joins: 'turn' })
    Object.assign(handleOf(s.id), { stopping: () => true })
    expect(port.receiver(s.id)).toEqual({ kind: 'busy', why: 'turn' })
    Object.assign(handleOf(s.id), { stopping: () => false })
    ask(s.id, 'r')
    expect(port.receiver(s.id)).toEqual({ kind: 'ready', live: true, quiet: true, joins: 'turn' })
    w.mgr.inputs.respondApproval(s.id, 'r', 'deny')
    handleOf(s.id).finishTurn()
    expect(w.mgr.table.sessionInfo(s.id)?.state).toBe('waiting_input')
    expect(port.receiver(s.id)).toEqual({ kind: 'ready', live: true, quiet: true })
    expect(port.receiver('no-such-session')).toEqual({ kind: 'gone' })
  })

  it('a turn that waits to be tried again is none to join: a mail that fails there goes again at the sweep only (#3612)', async () => {
    const { id } = await create()
    const handle = handleOf(id)
    handle.send('go')
    const failing: InputObserver[] = []
    Object.assign(handle, { tellsReads: () => true, sendTracked: (_: string, o: InputObserver) => (failing.push(o), new Promise<void>(() => {})) })
    handle.emitEvent({ type: 'error', sessionId: id, error: { code: 'internal', message: 'At capacity', retryable: true, data: { reason: SERVER_OVERLOADED } } })
    expect(w.mgr.table.sessionInfo(id)?.state).toBe('working')
    personTask(id, 'also the docs')
    await settle()
    expect(failing).toHaveLength(1)
    handle.emitEvent({ type: 'state_change', sessionId: id, state: 'working' })
    failing[0]!.fail(new Error('at capacity'))
    await settle()
    await m.delivery.process(addressOf(id))
    expect(failing).toHaveLength(1)
  })

  it('a host that is leaving delivers nothing more, also to a session it was in the middle of waking', async () => {
    const worker = await create()
    const h = handleOf(worker.id)
    const before = h.sent.length
    await w.mgr.tenure.disposeAll()
    const input = { text: 'mail', line: '✉ 1 message' }
    await expect(w.mgr.mail.view.mailSessions().deliver(worker.id, input)).rejects.toThrow()
    expect(h.sent.length).toBe(before)
    expect(w.mgr.mail.view.mailSessions().receiver(worker.id)).toEqual({ kind: 'busy', why: 'turn' })
  })

  it('a failure the tool tells after the wait for it ran out reaches the delivery, through the sessions module’s port', async () => {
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
      const delivered = w.mgr.mail.view.mailSessions().deliver(worker.id, { text: 'mail', line: '✉ 1 message' }, late)
      await vi.advanceTimersByTimeAsync(MAIL_ACCEPT_MS + 1_000)
      await delivered
      observer.fail(new Error('the session closed with it queued'))
      expect(late).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("the person's own mail stands in the conversation when it is sent (#3361)", () => {
  const words = (id: string) =>
    stored(id).flatMap((row) => {
      const p = row.payload as { text?: string; mail?: { messageId: string }[]; summary?: string | { title: string } }
      return p.mail ? p.mail.map((d) => d.messageId) : [typeof p.summary === 'string' ? p.summary : (p.summary?.title ?? p.text ?? '')]
    })
  const inACall = async () => {
    const { id } = await create()
    handleOf(id).send('go')
    handleOf(id).emitToolCall('Bash', 'a long command')
    Object.assign(handleOf(id), { stopping: () => true })
    return id
  }

  it('while a turn is being stopped: once, where it was sent, above what the agent does after', async () => {
    const id = await inACall()
    const first = send(PERSON, id, 'also the docs')
    const second = send(PERSON, id, 'and the tests')
    expect(words(id)).toEqual(['echo:go', 'a long command', first.id, second.id])
    handleOf(id).emitDelta('more of the turn')
    handleOf(id).finishTurn()
    await settle()
    const given = handleOf(id).sent.at(-1)!
    expect([first.id, second.id].every((mailId) => given.includes(mailId))).toBe(true)
    expect(words(id)).toEqual(['echo:go', 'a long command', first.id, second.id, 'more of the turn', '(cut off before it finished)', expect.stringContaining('echo:')])
  })

  it('as a chat message does: a text being written is closed above it and goes on below', async () => {
    const id = await inACall()
    handleOf(id).emitDelta('one ')
    const mailed = send(PERSON, id, 'also the docs')
    handleOf(id).emitDelta('two ')
    await w.mgr.inputs.send(id, 'a chat message')
    expect(words(id).slice(2)).toEqual(['one ', mailed.id, 'two ', 'a chat message', 'echo:a chat message'])
  })

  it('while a card waits', async () => {
    const { id } = await create()
    ask(id, 'req-1')
    const mailed = send(PERSON, id, 'after the card')
    expect(words(id).at(-1)).toBe(mailed.id)
    expect(w.mgr.table.sessionInfo(id)?.pendingApproval).toMatchObject({ requestId: 'req-1' })
  })

  it('while the session sleeps, before it wakes', async () => {
    const { id } = await create()
    expect(await w.mgr.processes.sleepSession(id)).toBe(true)
    const mailed = send(PERSON, id, 'wake up')
    expect(words(id)).toEqual([mailed.id])
    expect(w.mgr.table.isLive(id)).toBe(false)
    await vi.waitFor(() => expect(handleOf(id).sent.some((t) => t.includes('> wake up'))).toBe(true))
    expect(words(id).filter((t) => t === mailed.id)).toHaveLength(1)
  })

  it('once over a restart of the host between the sending and the reading', async () => {
    const id = await inACall()
    const mailed = send(PERSON, id, 'also the docs')
    expect(words(id).at(-1)).toBe(mailed.id)
    m.delivery.stop()
    await w.mgr.tenure.disposeAll()
    const next = testHost(w.store, w.adapters, () => {})
    const again = wireHostMail(next, w.store, { now: () => clock.t })
    await vi.waitFor(() => expect(handleOf(id).sent.at(-1)).toContain(mailed.id))
    again.delivery.stop()
    expect(words(id).filter((t) => t === mailed.id)).toHaveLength(1)
  })

  it("alone: the mail of a session and of Centralu that waits beside it has its line where it is given, without the person's", async () => {
    const id = await inACall()
    const own = send(PERSON, id, 'from me')
    const theirs = send(addressOf((await create()).id), id, 'from a session')
    const notice = m.mailbox.notice(addressOf(id), { body: 'from Centralu', facts: {} })!
    const persons = { text: '1 message from the person', mail: [{ messageId: own.id }] }
    expect(mailLines(id).map((row) => row.payload)).toMatchObject([persons])
    handleOf(id).finishTurn()
    await settle()
    expect(mailLines(id).map((row) => row.payload)).toMatchObject([persons, { text: '2 messages from a session and Centralu', mail: [{ messageId: theirs.id }, { messageId: notice.id }] }])
  })

  it('one handed over before it was read keeps its line, and has one in the session that took over once it is given there', async () => {
    const [from, to] = [await inACall(), await inACall()]
    const mailed = send(PERSON, from, 'also the docs')
    m.mailbox.handoffs.handOver(addressOf(from), addressOf(to), 'all')
    expect(words(from)).toContain(mailed.id)
    expect(words(to)).not.toContain(mailed.id)
    handleOf(to).finishTurn()
    await settle()
    expect(words(to).filter((t) => t === mailed.id)).toHaveLength(1)
  })

  it('wakes a session whose tool was changed since: the line is no conversation that was lost', async () => {
    const id = await inACall()
    handleOf(id).finishTurn()
    await w.mgr.processes.switchTool(id, 'codex')
    expect(w.mgr.table.sessionInfo(id)).toMatchObject({ tool: 'codex', externalId: null })
    const mailed = send(PERSON, id, 'go on')
    expect(words(id).at(-1)).toBe(mailed.id)
    await vi.waitFor(() => expect(read.row(mailed.id, addressOf(id))).toMatchObject({ deliveredAt: expect.any(Number), lastError: null }))
    expect(w.codexAdapter.handleOf(id)!.sent.at(-1)).toContain(mailed.id)
  })
})

describe('a mail given to a turn that runs, to a tool that tells when it read it (#3044)', () => {
  const inTurn = async () => {
    const { id } = await create()
    const inputs: { text: string; o: InputObserver }[] = []
    handleOf(id).send('a long command')
    Object.assign(handleOf(id), {
      tellsReads: () => true,
      sendTracked: (text: string, o: InputObserver) => {
        inputs.push({ text, o })
        return new Promise<void>(() => {})
      },
    })
    const deliveredAt = (messageId: string) => read.row(messageId, addressOf(id))?.deliveredAt
    return { id, inputs, deliveredAt }
  }
  const handOver = async (id: string) => {
    clock.t += 3_000
    void m.delivery.process(addressOf(id))
    await settle()
  }
  const later = (ms: number) => vi.advanceTimersByTimeAsync(ms)

  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
  afterEach(() => vi.useRealTimers())

  it('is not counted as given while a command runs on, and is given once, with one line and no failure, when the tool reads it after', async () => {
    const { id, inputs, deliveredAt } = await inTurn()
    const m1 = send(addressOf((await create()).id), id, 'also the docs')
    await handOver(id)
    await later(10 * MAIL_ACCEPT_MS)
    expect(inputs).toHaveLength(1)
    expect(deliveredAt(m1.id)).toBeNull()
    expect(mailLines(id)).toEqual([])
    inputs[0]!.o.read?.()
    expect(mailLines(id)).toHaveLength(1)
    inputs[0]!.o.accepted?.()
    await settle()
    expect(read.row(m1.id, addressOf(id))).toMatchObject({ deliveredAt: expect.any(Number), lastError: null, attempts: 1 })
    expect(mailLines(id)).toHaveLength(1)
    await handOver(id)
    expect(inputs).toHaveLength(1)
  })

  it('is given again, with one line, when a long command was stopped before the tool read it', async () => {
    const { id, inputs, deliveredAt } = await inTurn()
    const m1 = personTask(id, 'also the docs')
    await handOver(id)
    await later(MAIL_ACCEPT_MS + 1_000)
    inputs[0]!.o.fail(new Error('stopped'))
    await settle()
    expect(deliveredAt(m1.id)).toBeNull()
    await handOver(id)
    expect(inputs).toHaveLength(2)
    inputs[1]!.o.read?.()
    inputs[1]!.o.accepted?.()
    await settle()
    expect(deliveredAt(m1.id)).toEqual(expect.any(Number))
    expect(mailLines(id)).toHaveLength(1)
  })

  it('is given again, still with one line, when the process crashed after the tool read it', async () => {
    const { id, inputs, deliveredAt } = await inTurn()
    const m1 = send(PERSON, id, 'also the docs')
    await handOver(id)
    inputs[0]!.o.read?.()
    const m2 = send(PERSON, id, 'and the tests')
    inputs[0]!.o.fail(new Error('the process ended'))
    handleOf(id).emitEvent({ type: 'error', sessionId: id, error: { code: 'adapter_crashed', message: 'the process ended', retryable: true } })
    expect(deliveredAt(m1.id)).toBeNull()
    await handOver(id)
    await vi.waitFor(() => {
      for (const mail of [m1, m2]) expect(handleOf(id).sent.join('\n')).toContain(mail.id)
    })
    expect(inputs).toHaveLength(1)
    expect(mailLines(id).map((l) => (l.payload as { mail: unknown }).mail)).toEqual([[{ messageId: m1.id }], [{ messageId: m2.id }]])
  })

  it('counts as given a moment after it was read, while the turn runs on', async () => {
    const { id, inputs, deliveredAt } = await inTurn()
    const m1 = personTask(id, 'also the docs')
    await handOver(id)
    inputs[0]!.o.read?.()
    expect(deliveredAt(m1.id)).toBeNull()
    await later(MAIL_KEPT_MS)
    expect(deliveredAt(m1.id)).toEqual(expect.any(Number))
  })

  it('makes way for the next mail while it waits behind a long command; a stop then gives only the unread one again', async () => {
    const { id, inputs, deliveredAt } = await inTurn()
    const m1 = personTask(id, 'also the docs')
    await handOver(id)
    const m2 = personTask(id, 'and the tests')
    await handOver(id)
    expect(inputs).toHaveLength(1)
    await later(MAIL_ACCEPT_MS)
    await settle()
    expect(inputs).toHaveLength(2)
    expect(inputs[1]!.text).toContain(m2.id)
    expect(inputs[1]!.text).not.toContain(m1.id)
    expect(deliveredAt(m1.id)).toBeNull()
    await handOver(id)
    expect(inputs).toHaveLength(2)
    inputs[0]!.o.read?.()
    inputs[0]!.o.accepted?.()
    for (const { o } of inputs) o.fail(new Error('stopped'))
    await settle()
    expect([deliveredAt(m1.id), deliveredAt(m2.id)]).toEqual([expect.any(Number), null])
    await handOver(id)
    expect(inputs).toHaveLength(3)
    expect(inputs[2]!.text).not.toContain(m1.id)
    expect(inputs[2]!.text).toContain(m2.id)
  })

  it.each([
    ['the mail before it was not read', (o: InputObserver) => o.fail(new Error('stopped'))],
    ['the mail before it was just read', (o: InputObserver) => (o.read?.(), o.accepted?.(), o.fail(new Error('stopped')))],
  ])('does not go into a turn that a stop is ending: %s', async (_, stop) => {
    const { id, inputs } = await inTurn()
    personTask(id, 'also the docs')
    await handOver(id)
    personTask(id, 'and the tests')
    await handOver(id)
    Object.assign(handleOf(id), { stopping: () => true })
    stop(inputs[0]!.o)
    await settle()
    await handOver(id)
    handleOf(id).emitEvent({ type: 'state_change', sessionId: id, state: 'waiting_input', reason: 'interrupted' })
    await settle()
    expect(inputs).toHaveLength(1)
  })

  it('has its line beside the line of having sent it, in a session that wrote to itself under another name', async () => {
    const { id, inputs } = await inTurn()
    const m1 = send(PERSON, id, 'also the docs')
    w.mgr.mail.view.mailSessions().note(id, { text: 'Sent a mail', sent: true, mail: [{ messageId: m1.id }] })
    await handOver(id)
    inputs[0]!.o.read?.()
    expect(mailLines(id)).toHaveLength(2)
  })

  it('of Centralu, whose line names no mail, has its line only once it was taken: one line, also when it is given again', async () => {
    const { id, inputs } = await inTurn()
    const note = () => w.mgr.events.deliverMail(id, { text: 'go on', line: 'Going on' })
    const first = expect(note()).rejects.toThrow('the process ended')
    await settle()
    inputs[0]!.o.read?.()
    inputs[0]!.o.fail(new Error('the process ended'))
    await first
    void note()
    await settle()
    inputs[1]!.o.read?.()
    expect(mailLines(id)).toEqual([])
    await later(MAIL_KEPT_MS)
    expect(mailLines(id)).toHaveLength(1)
  })
})

describe('mail to a session at its usage limit or signed out', () => {
  it('goes in as the person\'s typing does, with no hold of its own', async () => {
    const worker = await create()
    handleOf(worker.id).send('go')
    w.mgr.events.onEvent({ type: 'state_change', sessionId: worker.id, state: 'limited' })
    expect(w.mgr.table.sessionInfo(worker.id)?.state).toBe('limited')
    expect(w.mgr.mail.view.mailSessions().receiver(worker.id)).toMatchObject({ kind: 'ready' })
    w.mgr.events.onEvent({ type: 'error', sessionId: worker.id, error: { code: 'not_logged_in', message: 'Not signed in.', retryable: false } })
    expect(w.mgr.mail.view.mailSessions().receiver(worker.id)).toMatchObject({ kind: 'ready' })
    personTask(worker.id, 'land it')
    await due(worker.id)
    expect(handleOf(worker.id).sent.some((t) => t.includes('> land it'))).toBe(true)
  })
})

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
    handleOf(s.id).emitEvent({ type: 'state_change', sessionId: s.id, state: 'working' })
    expect(w.store.settings.appSetting(`mail_stopped:${s.id}`)).toBeNull()
    handleOf(s.id).emitEvent({ type: 'turn_complete', sessionId: s.id })
    await due(s.id)
    expect(handleOf(s.id).sent.join('\n')).toContain(asked.id)
  })

  it('gets what was written after the Stop was pressed, also before its tool ended the turn, and what waited with it (#3368)', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: clock.t })
    const giver = await create()
    const s = await create()
    handleOf(s.id).emitEvent({ type: 'state_change', sessionId: s.id, state: 'working' })
    const before = send(addressOf(giver.id), s.id, 'Which branch?')
    w.mgr.inputs.interrupt(s.id)
    clock.t += 1_000
    const after = send(addressOf(giver.id), s.id, 'Use main.')
    clock.t += 1_000
    vi.setSystemTime(clock.t)
    w.mgr.inputs.interrupt(s.id)
    handleOf(s.id).emitEvent({ type: 'state_change', sessionId: s.id, state: 'waiting_input', reason: 'interrupted' })
    await due(s.id)
    const [sent = ''] = handleOf(s.id).sent
    expect([sent.includes(before.id), sent.includes(after.id)]).toEqual([true, true])
  })

  it('tells the giver of what joined the turn after a Stop its tool refused, by the Stop that ended it', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: clock.t })
    const [parent, giver, s] = [await create(), await create(), await create()]
    const h = Object.assign(handleOf(s.id), { stopping: () => false })
    h.emitEvent({ type: 'state_change', sessionId: s.id, state: 'working' })
    w.mgr.inputs.interrupt(s.id, addressOf(parent.id))
    clock.t += 1_000
    const asked = send(addressOf(giver.id), s.id, 'Which branch?', true)
    await due(s.id)
    expect(h.sent.join()).toContain(asked.id)
    vi.setSystemTime(clock.t)
    w.mgr.inputs.interrupt(s.id)
    h.emitEvent({ type: 'state_change', sessionId: s.id, state: 'waiting_input', reason: 'interrupted' })
    await due(giver.id)
    expect(handleOf(giver.id).sent.join()).toContain('was stopped (the person stopped it) before answering')
  })

  it.each(['in a turn that ended', 'at rest'])('forgets a Stop pressed %s', async (when) => {
    vi.useFakeTimers({ toFake: ['Date'], now: clock.t })
    const giver = await create()
    const s = await create()
    if (when !== 'at rest') handleOf(s.id).emitEvent({ type: 'state_change', sessionId: s.id, state: 'working' })
    w.mgr.inputs.interrupt(s.id)
    if (when !== 'at rest') handleOf(s.id).emitEvent({ type: 'turn_complete', sessionId: s.id })
    handleOf(s.id).emitEvent({ type: 'state_change', sessionId: s.id, state: 'working' })
    clock.t += 1_000
    send(addressOf(giver.id), s.id, 'Which branch?')
    clock.t += 1_000
    handleOf(s.id).emitEvent({ type: 'state_change', sessionId: s.id, state: 'waiting_input', reason: 'interrupted' })
    await due(s.id)
    expect(handleOf(s.id).sent).toEqual([])
  })
})
