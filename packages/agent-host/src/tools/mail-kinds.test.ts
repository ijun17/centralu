import { CONTINUE_WORDS, sessionLiveDefaults, withMailFiles } from '@cc/protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PERSON } from '../kernel/address.js'
import { DAY_MS } from '../kernel/time-constants.js'
import { at, hostWorld, MailPerson, REMINDER_MS } from '../mail/mail.test-helpers.js'
import { MAIL_TEXTS } from './mail-texts.js'

const worlds: ReturnType<typeof hostWorld>[] = []
afterEach(() => {
  for (const w of worlds.splice(0)) w.stop()
})
const world = (o: { texts?: typeof MAIL_TEXTS } = {}) => {
  const w = hostWorld(o)
  worlds.push(w)
  w.afterReady()
  return w
}
type World = ReturnType<typeof world>
const [A, B, C] = [at('a'), at('b'), at('c')]
const ask = (w: World, from: string, to: string, text: string, choices?: string[]) => {
  w.clock.t += 10
  return w.mailbox.send(from, { to, text, needsReply: true, ...(choices ? { choices } : {}) })
}
const reply = (w: World, from: string, mailId: string, kind: 'answer' | 'ask' | 'note', text: string, choice?: number) => {
  w.clock.t += 10
  return w.mailbox.reply(from, { mailId, kind, text, ...(choice !== undefined ? { choice } : {}) })
}
const sentId = (text: string) => / as (\S+?)[.:,](?: |$)/.exec(text)?.[1] ?? ''
const reminders = (w: World, id: string) => w.to(id).filter((d) => d.input.line === 'A reminder from Centralu').map((d) => d.input.text)
const rests = async (w: World, id: string) => {
  await w.advance(0)
  w.endTurn(id)
}
function personWrites(w: World, id: string, text: string): void {
  if (!w.store.sessions.listSessions().some((s) => s.id === id)) {
    w.store.sessions.upsertSession({
      id, projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: id, autoNamed: false, state: 'idle', lastSeq: 0, createdAt: w.clock.t,
      waitingSince: null, live: true, model: null, effort: null, verbosity: null, serviceTier: null, importedFrom: null, worktree: null,
      parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(),
    })
  }
  w.clock.t += 10
  w.store.messages.appendMessages([{ sessionId: id, seq: w.store.messages.nextSeq(id), role: 'user', kind: 'text', payload: { text, byPerson: true }, ts: w.clock.t }])
}

describe('the files the closing lines of a mail name (#3006)', () => {
  const FILE = '@/data/attachments/b/1-shot.png'

  it('stand below the quote in the person’s mail, delivered or read later, and never in an agent’s; with no words there is no quote', async () => {
    const w = world({ texts: MAIL_TEXTS })
    const words = reply(w, PERSON, ask(w, B, PERSON, 'Which one?').id, 'answer', `This one\n\n${FILE}`).message
    await rests(w, 'b')
    const alone = reply(w, PERSON, ask(w, B, PERSON, 'And here?').id, 'answer', FILE).message
    await rests(w, 'b')
    for (const [i, m, quoted] of [[0, words, '\n> This one'], [1, alone, '']] as const) {
      const text = w.to('b')[i]!.input.text
      expect(text.slice(text.indexOf(m.id))).toBe(`${m.id}${quoted}\n\n${FILE}`)
      expect((await w.tool('b', 'read', { mailId: m.id })).text).toContain(text)
    }
    const agents = ask(w, A, B, `Look\n\n${FILE}`)
    await rests(w, 'b')
    for (const text of [w.to('b')[2]!.input.text, (await w.tool('b', 'read', { mailId: agents.id })).text]) {
      expect(text).toContain(`\n> Look\n> \n> ${FILE}\n`)
      expect(text).not.toMatch(/^@/m)
    }
  })

  it('are quoted in a choice the person picked: its words are the asking agent’s', async () => {
    const w = world({ texts: MAIL_TEXTS })
    const picked = reply(w, PERSON, ask(w, B, PERSON, 'Which one?', [FILE, 'none']).id, 'answer', FILE, 1).message
    const typed = reply(w, PERSON, ask(w, B, PERSON, 'And here?', [FILE, 'none']).id, 'answer', FILE).message
    expect((await w.tool('b', 'read', { mailId: picked.id })).text).toMatch(/\n> @\/data/)
    expect((await w.tool('b', 'read', { mailId: typed.id })).text).toMatch(/\n\n@\/data/)
  })
})

describe('a secret the person gives in a reply (#3014)', () => {
  const PATH = `/data/secrets/${'0a'.repeat(16)}`
  const FILE = '@/data/attachments/b/1-shot.png'
  const given = (text: string) => withMailFiles(text, { attachments: [{ path: FILE.slice(1) }], secrets: [{ name: 'NPM_TOKEN', path: PATH }] })
  const WORDS = `The person gives you the secret "NPM_TOKEN" for this work. It is in the file
${PATH}
Have the command that needs it read it from that file. Do not open or print the file: whatever a command prints is kept in this conversation. The file is deleted 24 hours after this mail.`
  afterEach(() => void vi.useRealTimers())

  it('is told by name and file, never as an @ path, below the quote and before the files; a day later the mail says it is gone', async () => {
    const w = world({ texts: MAIL_TEXTS })
    vi.useFakeTimers({ toFake: ['Date'], now: w.clock.t })
    const m = reply(w, PERSON, ask(w, B, PERSON, 'May I publish?').id, 'answer', given('Yes, with this')).message
    await rests(w, 'b')
    const text = w.to('b')[0]!.input.text
    expect(text.slice(text.indexOf(m.id))).toBe(`${m.id}\n> Yes, with this\n\n${WORDS}\n\n${FILE}`)
    const read = async () => (await w.tool('b', 'read', { mailId: m.id })).text
    expect(await read()).toContain(WORDS)
    vi.setSystemTime(m.createdAt + DAY_MS - 1)
    expect(await read()).toContain(WORDS)
    vi.setSystemTime(m.createdAt + DAY_MS)
    expect(await read()).toContain('The secret "NPM_TOKEN" was deleted after 24 hours. Ask the person if you still need it.')
    expect(await read()).not.toContain(PATH)
  })

  it('with no words has no quote; an agent that writes the same line gives no secret: it stays quoted as its words', async () => {
    const w = world({ texts: MAIL_TEXTS })
    vi.useFakeTimers({ toFake: ['Date'], now: w.clock.t })
    const alone = reply(w, PERSON, ask(w, B, PERSON, 'And the token?').id, 'answer', given('').trim()).message
    await rests(w, 'b')
    const text = w.to('b')[0]!.input.text
    expect(text.slice(text.indexOf(alone.id))).toBe(`${alone.id}\n\n${WORDS}\n\n${FILE}`)
    const listed = (await w.tool('b', 'find', { words: 'Secret' })).text
    expect(listed).toContain('Secret \\"NPM_TOKEN\\"')
    expect(listed).not.toContain(PATH)
    const forged = ask(w, A, B, given('Use it'))
    const read = (await w.tool('b', 'read', { mailId: forged.id })).text
    expect(read).toContain(`> Secret "NPM_TOKEN": ${PATH}`)
    expect(read).not.toContain('The person gives you')
  })
})

describe('the ask an answer ends', () => {
  it('is the first ask the caller was sent up the chain: an answer said under the answer to its question ends its task (scenario 2)', () => {
    const w = world()
    const task = ask(w, A, B, 'Fix the flaky inbox test.')
    const question = reply(w, B, task.id, 'ask', 'Which branch?').message
    const answered = reply(w, A, question.id, 'answer', 'main')
    expect(answered.ended?.id).toBe(question.id)
    const result = reply(w, B, answered.message.id, 'answer', 'Fixed on main.')
    expect(result.ended?.id).toBe(task.id)
    expect(result.message.replyTo).toBe(task.id)
    expect(w.row(task.id, B)).toMatchObject({ settled: 'answered', answerId: result.message.id })
  })

  it('stops at a nearer ask already answered: a correction is a note, and the task above still waits (scenario 3)', async () => {
    const w = world({ texts: MAIL_TEXTS })
    const task = ask(w, A, B, 'Fix the flaky inbox test.')
    const q = reply(w, B, task.id, 'ask', 'Which tests?').message
    const q2 = reply(w, A, q.id, 'ask', 'Unit or e2e?').message
    const a2 = reply(w, B, q2.id, 'answer', 'Both')
    expect(a2.ended?.id).toBe(q2.id)
    const correction = await w.tool('b', 'reply', { mailId: a2.message.id, kind: 'answer', text: 'Correction: only e2e' })
    expect(correction.text).toBe(
      `Sent to "alpha" (a) as ${sentId(correction.text)}, a note: nothing there waited for your answer. ${task.id} "Fix the flaky inbox test." still waits for your answer.`,
    )
    expect(w.row(task.id, B)).toMatchObject({ settled: null })
    expect(w.row(q.id, A)).toMatchObject({ settled: null })
    expect(w.store.mailbox.messages.message(sentId(correction.text))).toMatchObject({ replyTo: a2.message.id, needsReply: false })
  })

  it('ends an ask marked handled: a late answer is the answer (scenario 5)', () => {
    const w = world()
    const task = ask(w, A, B, 'Fix it.')
    w.mailbox.handled(B, task.id)
    expect(w.row(task.id, B)).toMatchObject({ settled: 'done' })
    const late = reply(w, B, task.id, 'answer', 'Fixed after all.')
    expect(late.ended?.id).toBe(task.id)
    expect(w.row(task.id, B)).toMatchObject({ settled: 'answered', answerId: late.message.id })
  })

  it('is no ask its sender withdrew: the answer goes as a note', () => {
    const w = world()
    const task = ask(w, A, B, 'Fix it.')
    w.mailbox.handled(A, task.id)
    const r = reply(w, B, task.id, 'answer', 'Done.')
    expect(r.ended).toBeNull()
    expect(w.row(task.id, B)).toMatchObject({ settled: 'withdrawn', answerId: null })
  })

  it('an ask or a note under an ask ends nothing; the result of a question back says the task stays the caller’s', async () => {
    const w = world({ texts: MAIL_TEXTS })
    const task = ask(w, A, B, 'Fix it.')
    const asked = await w.tool('b', 'reply', { mailId: task.id, kind: 'ask', text: 'Which branch?' })
    expect(asked.text).toBe(
      `Asked "alpha" (a) as ${sentId(asked.text)}. You are woken when it answers; meanwhile do other work or end your turn. ${task.id} stays yours to answer; no reminder of it comes while this waits.`,
    )
    const note = await w.tool('b', 'reply', { mailId: task.id, kind: 'note', text: 'Started.' })
    expect(note.text).toBe(`Sent to "alpha" (a) as ${sentId(note.text)}, a note. It needs no answer. ${task.id} "Fix it." still waits for your answer.`)
    expect(w.row(task.id, B)).toMatchObject({ settled: null })
    expect(w.store.mailbox.messages.message(sentId(asked.text))).toMatchObject({ needsReply: true, replyTo: task.id })
  })

  it('a send to a party the caller owes says where the result goes', async () => {
    const w = world({ texts: MAIL_TEXTS })
    const task = ask(w, A, at('w'), 'Fix it.')
    const sent = await w.tool('w', 'send', { to: 'parent', kind: 'note', text: 'Done' })
    expect(sent.text).toBe(
      `Sent to "alpha" (a) as ${sentId(sent.text)}, a note. It needs no answer. You still owe it the answer to ${task.id} "Fix it.": the result goes there as mail(action="reply", args={mailId: "${task.id}", kind: "answer", text: "…"}), a question about it with kind: "ask".`,
    )
    const other = await w.tool('w', 'send', { to: 'person', kind: 'note', text: 'FYI' })
    expect(other.text).toBe(`Sent to the person as ${sentId(other.text)}, a note. It needs no answer. The person reads it as Markdown. The person sees this mail in full in this conversation and can answer it there. Do not say it again in your reply: add only what the mail does not say, or end with one short line.`)
  })
})

describe("what ends with an answer: the answerer's own questions under it", () => {
  it('withdraws them, and the result names them', async () => {
    const w = world({ texts: MAIL_TEXTS })
    const task = ask(w, A, B, 'Fix it.')
    const question = reply(w, B, task.id, 'ask', 'Which branch?').message
    const r = await w.tool('b', 'reply', { mailId: task.id, kind: 'answer', text: 'Fixed on main.' })
    expect(r.text).toBe(
      `Answered ${task.id} "Fix it." from "alpha" (a) as ${sentId(r.text)}: it no longer waits on you. Withdrawn with it: your ${question.id} "Which branch?".`,
    )
    expect(w.row(question.id, A)).toMatchObject({ settled: 'withdrawn' })
  })

  it('keeps a question about a follow-up the answerer still owes', () => {
    const w = world()
    const task = ask(w, A, B, 'Fix it.')
    const followUp = reply(w, A, task.id, 'ask', 'Also add a test?').message
    const aboutIt = reply(w, B, followUp.id, 'ask', 'Unit or e2e?').message
    const r = reply(w, B, task.id, 'answer', 'Fixed.')
    expect(r.ended?.id).toBe(task.id)
    expect(r.withdrawn).toEqual([])
    expect(w.row(aboutIt.id, A)).toMatchObject({ settled: null })
  })

  it('leaves an ask or note that ended nothing without withdrawing anything', () => {
    const w = world()
    const task = ask(w, A, B, 'Fix it.')
    const question = reply(w, B, task.id, 'ask', 'Which branch?').message
    expect(reply(w, B, task.id, 'note', 'Started.').withdrawn).toEqual([])
    expect(w.row(question.id, A)).toMatchObject({ settled: null })
  })
})

describe('the pause', () => {
  it("never pauses both sides of a question: the requester who forgets its worker's question is reminded of it (scenario 7)", async () => {
    const w = world()
    const task = ask(w, A, B, 'Fix it.')
    await rests(w, 'b')
    const question = reply(w, B, task.id, 'ask', 'Which branch?').message
    await rests(w, 'a')
    ask(w, A, C, 'Review the docs.')
    ask(w, A, at('w'), 'Update the changelog.')
    w.endTurn('a')
    await w.advance(REMINDER_MS.first + 2 * 60_000)
    expect(reminders(w, 'a')).toEqual([`reminder ${question.id}`])
    expect(reminders(w, 'b')).toEqual([])
  })

  it('reads every open ask, not the newest only: one under the debt sets it aside though a later one is not, and a debt with none under it is reminded', async () => {
    const w = world()
    const task = ask(w, A, B, 'Fix it.')
    const question = reply(w, A, task.id, 'ask', 'And add a test?').message
    const other = reply(w, A, task.id, 'ask', 'Which branch?').message
    await rests(w, 'b')
    reply(w, B, question.id, 'ask', 'Unit or e2e?')
    w.clock.t += 1_000
    ask(w, B, C, 'Can you look at the test runner?')
    await rests(w, 'b')
    await w.advance(REMINDER_MS.first + 2 * 60_000)
    const said = reminders(w, 'b').join('\n')
    expect(said).not.toContain(question.id)
    expect(said).toContain(other.id)
  })

  it('sets a task aside while its reader waits on the person, until it has what the person writes to it; then the reminder names the open ask to the person', async () => {
    const w = world()
    const task = ask(w, A, B, 'Fix it.')
    await rests(w, 'b')
    const card = (await w.tool('b', 'send', { to: 'person', kind: 'ask', text: 'Target main or dev?' })).text
    const p = sentId(card)
    await rests(w, 'b')
    await w.advance(REMINDER_MS.first + 2 * 60_000)
    expect(reminders(w, 'b')).toEqual([])
    personWrites(w, 'b', '  /compact')
    personWrites(w, 'b', CONTINUE_WORDS)
    const asked = w.clock.t
    personWrites(w, 'b', 'dev')
    expect(w.store.messages.personWroteSince('b', asked, 'an answer')).toBe(true)
    w.store.messages.markUndelivered('b', w.store.messages.nextSeq('b') - 1)
    expect((['an answer', 'taking part'] as const).map((as) => w.store.messages.personWroteSince('b', asked, as))).toEqual([false, true])
    await w.advance(REMINDER_MS.first + 2 * 60_000)
    expect(reminders(w, 'b')).toEqual([])
    personWrites(w, 'b', 'main')
    await w.advance(REMINDER_MS.first + 2 * 60_000)
    expect(reminders(w, 'b')).toEqual([`reminder ${task.id}; to the person ${p}`])
  })

  it('sets a task aside while its reader delegates it to another agent, as a new conversation, and not a question said under it', async () => {
    const w = world()
    const task = ask(w, A, B, 'Fix it.')
    const question = reply(w, A, task.id, 'ask', 'Which branch?').message
    await rests(w, 'b')
    ask(w, B, C, 'Write the fix for me.')
    await w.advance(REMINDER_MS.first + 2 * 60_000)
    const said = reminders(w, 'b').join('\n')
    expect(said).not.toContain(task.id)
    expect(said).toContain(question.id)
  })
})

describe('the rest clock', () => {
  const works = async (w: World, id: string, ms: number) => {
    w.states.set(id, { kind: 'busy', why: 'turn' })
    await w.advance(ms)
    w.states.delete(id)
    w.endTurn(id)
  }

  it('adds up short rests between turns, so a session woken often is still reminded', async () => {
    const w = world()
    const task = ask(w, A, B, 'Fix it.')
    await rests(w, 'b')
    for (let i = 0; i < 4; i++) {
      await w.advance(2 * 60_000)
      await works(w, 'b', 60_000)
    }
    expect(reminders(w, 'b')).toEqual([`reminder ${task.id}`])
  })

  it('counts a machine’s sleep as one sweep, and its rest after it in full', async () => {
    const w = world()
    const task = ask(w, A, B, 'Fix it.')
    await rests(w, 'b')
    w.clock.t += 60 * 60_000
    await w.advance(60_000)
    expect(reminders(w, 'b')).toEqual([])
    await w.advance(REMINDER_MS.first)
    expect(reminders(w, 'b')).toEqual([`reminder ${task.id}`])
  })

  it('names a fresh ask only after its own first interval with its reader', async () => {
    const w = world()
    const first = ask(w, A, B, 'Fix it.')
    await rests(w, 'b')
    await w.advance(REMINDER_MS.first - 90_000)
    const fresh = ask(w, C, B, 'And the docs?')
    await rests(w, 'b')
    await w.advance(3 * 60_000)
    expect(reminders(w, 'b')).toEqual([`reminder ${first.id}`])
    expect(w.row(fresh.id, B)).toMatchObject({ reminded: 0 })
  })
})

describe("a mail a session sends, in its sender's conversation (#2985)", () => {
  it('is one line with the mail id and no word of the mail, on a send and a reply, to the person and to an agent; a refused send leaves none', async () => {
    const w = world({ texts: MAIL_TEXTS })
    const line = (id: string) => ({ text: 'Sent a mail', sent: true, mail: [{ messageId: id }] })
    const sent = await w.tool('a', 'send', { to: 'person', kind: 'ask', text: 'Target main or dev?\n\nThe tests pass on both.' })
    expect(sent.text).toMatch(/ The person reads it as Markdown\. The person sees this mail in full in this conversation and can answer it there\. Do not say it again in your reply: add only what the mail does not say, or end with one short line\. If they answer with a message of their own instead of a reply to this mail, close it: mail\(action="handled", args=\{mailId: "[^"]+"\}\)\.$/)
    const sentLines = () => w.notes.filter((n) => n.line.sent)
    expect(w.notes).toEqual([{ sessionId: 'a', line: line(sentId(sent.text)) }])
    const asked = w.mailbox.send(PERSON, { to: A, text: 'Merge now?', needsReply: true, choices: ['Yes', 'Later'] })
    const answered = await w.tool('a', 'reply', { mailId: asked.id, kind: 'answer', choice: 2 })
    expect(answered.text).toMatch(/ The person reads it as Markdown\. The person sees this mail in full in this conversation and can answer it there\. Do not say it again in your reply: add only what the mail does not say, or end with one short line\.$/)
    expect(sentLines()[1]).toEqual({ sessionId: 'a', line: line(sentId(answered.text)) })
    expect((await w.tool('a', 'send', { to: 'person', kind: 'note', text: 'x', choices: ['a'] })).isError).toBe(true)
    expect(sentLines()).toHaveLength(2)
    const toParent = await w.tool('w', 'send', { to: 'parent', kind: 'ask', text: 'Which branch?' })
    expect(toParent.text).toMatch(/^Sent /)
    expect(sentLines()[2]).toEqual({ sessionId: 'w', line: line(sentId(toParent.text)) })
  })
})

describe("a mail to the person, in its sender's conversation", () => {
  it("is answered by the person when they owe it, and is a note otherwise (rule 8)", async () => {
    const w = world()
    const person = new MailPerson(w.mail, w.store.mailbox, { session: (address) => ({ name: address, state: 'idle' }) })
    const p = ask(w, A, PERSON, 'Target main or dev?', ['main', 'dev'])
    const answer = await person.answer(p.id, 'main', 1)
    expect(w.row(p.id, PERSON)).toMatchObject({ settled: 'answered', answerId: answer.id })
    const again = await person.answer(p.id, 'and dev later')
    expect(w.store.mailbox.messages.message(again.id)).toMatchObject({ replyTo: p.id, needsReply: false })
    expect(w.store.mailbox.replies.isAnswer(w.store.mailbox.messages.message(again.id)!)).toBe(false)
  })

  it('refuses a late pick on an ask already closed, writing nothing, as the same pick across is refused', async () => {
    const w = world()
    const person = new MailPerson(w.mail, w.store.mailbox, { session: (address) => ({ name: address, state: 'idle' }) })
    const p = ask(w, A, PERSON, 'Target main or dev?', ['main', 'dev'])
    await person.answer(p.id, 'main', 1)
    const before = w.store.mailbox.messages.repliesTo(p.id).length
    await expect(person.answer(p.id, '', 2)).rejects.toThrow()
    expect(w.store.mailbox.messages.repliesTo(p.id)).toHaveLength(before)
  })
})

describe('an app takes only an answer', () => {
  it('refuses an ask or a note to an app, with the call that asks the person', async () => {
    const w = world({ texts: MAIL_TEXTS })
    const app = 'app:hub-aaaaaaaa/p1/board'
    w.clock.t += 10
    const task = w.mailbox.send(app, { to: B, text: 'Merge #77.', needsReply: true })
    for (const kind of ['note', 'ask'] as const) {
      expect((await w.tool('b', 'reply', { mailId: task.id, kind, text: 'Started' })).text).toBe(
        'Not sent: the Centralu mini app takes no mail, so only an answer goes to it. To ask something first, ask the person: mail(action="send", args={to: "person", kind: "ask", text: "…"}).',
      )
    }
    expect((await w.tool('b', 'reply', { mailId: task.id, kind: 'answer', text: 'Merged' })).isError).toBeFalsy()
    expect(w.mailbox.reads.appAnswers(app, task.id)).toMatchObject({ state: 'answered', replies: [{ text: 'Merged' }] })
  })
})
