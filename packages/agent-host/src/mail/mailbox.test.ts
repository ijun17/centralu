import type Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { Store } from '../dev-services/store.js'
import { CENTRALU, PERSON } from '../kernel/address.js'
import { at, hostWorld } from './host-mail.test-helpers.js'
import { BODY_CHARS } from './rules.js'
import { DAY_MS } from '../kernel/time-constants.js'
import { ToolSignIns } from '../tool-sign-ins.js'
import { setupOfDetection } from '@cc/protocol'

/**
 * The mailbox through the real `mail` tool (#2633, docs/plans/mail-kinds.md): every mail is an ask, an answer or a note, only an answer ends
 * an ask, an answer picks a choice by number, and `handled` ends a mark from either side
 */

const worlds: ReturnType<typeof hostWorld>[] = []
afterEach(() => {
  for (const w of worlds.splice(0)) w.stop()
})
/** Sessions by ids the tool takes (8 characters and up), each shown by its first 8 */
const A = 'a1111111-0000-4000-8000-000000000001'
const B = 'b2222222-0000-4000-8000-000000000002'
const C = 'c3333333-0000-4000-8000-000000000003'
const X = 'e5555555-0000-4000-8000-000000000005'
const W = 'f6666666-0000-4000-8000-000000000006'
const world = (signIns?: ToolSignIns) => {
  const w = hostWorld({
    ...(signIns ? { signIns } : {}),
    extra: {
      [A]: { name: 'alpha', projectId: 'p1' },
      [B]: { name: 'beta', projectId: 'p1' },
      [C]: { name: 'gamma', projectId: 'p2' },
      [X]: { name: 'xi', projectId: 'px' },
      [W]: { name: 'worker', projectId: 'p1', askedBy: A },
    },
  })
  worlds.push(w)
  return w
}
/** The id a send's or reply's answer names */
const sentId = (text: string) => / as (\S+?)[.:,](?: |$)/.exec(text)?.[1] ?? ''
const newest = (w: ReturnType<typeof world>, to: string) => w.store.mailbox.messages.feedOf(to, { limit: 1 })[0]!

describe('an ask', () => {
  it('is marked for its reader until it answers; the answer goes back to the sender, ends it, and needs none itself', async () => {
    const w = world()
    const sent = await w.tool(A, 'send', { to: B, text: 'Which branch?', kind: 'ask' })
    expect(sent.text).toBe(`Sent to "beta" (b2222222) as ${sentId(sent.text)}. You are woken when it answers; meanwhile do other work or end your turn. To see how it is going without interrupting it: sessions(action="read", args={sessionId: "b2222222"}).`)
    const id = sentId(sent.text)
    expect(w.row(id, at(B))).toMatchObject({ settled: null })
    const replied = await w.tool(B, 'reply', { mailId: id, kind: 'answer', text: 'main' })
    expect(replied.text).toBe(`Answered ${id} "Which branch?" from "alpha" (a1111111) as ${sentId(replied.text)}: it no longer waits on you.`)
    expect(w.row(id, at(B))).toMatchObject({ settled: 'answered', answerId: sentId(replied.text) })
    const answer = newest(w, at(A))
    expect(answer).toMatchObject({ sender: at(B), replyTo: id, needsReply: false, body: 'main' })
  })

  // docs/plans/mail-kinds.md §2.2 rule 2: an ask or a note ends nothing, on one's own mail too; the result names the other side
  it("a note or an answer said under the caller's own mail goes on to the one it was sent to and ends nothing", async () => {
    const w = world()
    const id = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch?', kind: 'ask' })).text)
    const note = await w.tool(A, 'reply', { mailId: id, kind: 'note', text: 'And which tag?' })
    expect(note.text).toBe(`Sent to "beta" (b2222222) as ${sentId(note.text)}, a note. It needs no answer.`)
    const answer = await w.tool(A, 'reply', { mailId: id, kind: 'answer', text: 'Never mind.' })
    expect(answer.text).toBe(`Sent to "beta" (b2222222) as ${sentId(answer.text)}, a note: nothing there waited for your answer.`)
    expect(w.row(id, at(B))).toMatchObject({ settled: null })
    expect(newest(w, at(B))).toMatchObject({ sender: at(A), replyTo: id, needsReply: false, body: 'Never mind.' })
  })

  it('a note needs no answer and takes no choices', async () => {
    const w = world()
    const r = await w.tool(A, 'send', { to: B, text: 'FYI: the queue is paused.', kind: 'note' })
    expect(r.text).toBe(`Sent to "beta" (b2222222) as ${sentId(r.text)}, a note. It needs no answer.`)
    expect(newest(w, at(B))).toMatchObject({ needsReply: false, choices: null })
    expect((await w.tool(A, 'send', { to: B, text: 'Which name?', kind: 'note', choices: ['short', 'long'] })).text).toBe(
      'Not sent: choices are answers to pick from, so they go with kind: "ask".',
    )
  })

  it('every send and reply names its kind; one without is answered with the usage', async () => {
    const w = world()
    expect((await w.tool(A, 'send', { to: B, text: 'Which branch?' })).text).toMatch(/^Wrong arguments for mail send\./)
    const id = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch?', kind: 'ask' })).text)
    expect((await w.tool(B, 'reply', { mailId: id, text: 'main' })).text).toMatch(/^Wrong arguments for mail reply\./)
    expect((await w.tool(B, 'reply', { mailId: id, kind: 'answer', text: ' ' })).text).toBe('Not sent: give text (an answer may give choice instead).')
    expect(w.row(id, at(B))).toMatchObject({ settled: null })
  })

  // Design §5.3: what the agent is given, Centralu's head, end line and all, fits one read: the longest fixed text + the body limit <= 20,000
  it('gives one mail of the longest body whole, with everything Centralu adds, within 20,000 characters', async () => {
    const w = world()
    const asked = sentId((await w.tool(A, 'send', { to: B, text: `${'q'.repeat(300)}\nmore`, kind: 'ask' })).text)
    // The body at the limit, on one line: its delivered form fits. A body of many short lines, each quoted under "> ", does not (owner question, S5.3-9)
    expect((await w.tool(B, 'reply', { mailId: asked, kind: 'answer', text: 'r'.repeat(BODY_CHARS) })).isError).toBeFalsy()
    expect((await w.tool(B, 'send', { to: A, text: 's'.repeat(BODY_CHARS), kind: 'ask' })).isError).toBeFalsy()
    for (const item of w.mail.pending(at(A))) {
      const { text } = w.mail.input(at(A), [item])
      expect(text).toContain(item.message.body)
      expect(text.length).toBeLessThanOrEqual(20_000)
    }
    expect(w.mail.pending(at(A))).toHaveLength(2)
  })

  it('refuses a body over the limit, counted as written', async () => {
    const w = world()
    expect(await w.tool(A, 'send', { to: B, text: 'x'.repeat(BODY_CHARS + 1), kind: 'note' })).toMatchObject({
      isError: true,
      text: 'Not sent: mail holds at most 19,000 characters.\nInstead: shorten it, or write the rest to a file and give its path.',
    })
  })
})

describe('choices', () => {
  const asked = async (w: ReturnType<typeof world>) => sentId((await w.tool(A, 'send', { to: B, text: 'Keep the flag?', kind: 'ask', choices: ['Keep it', 'Remove it'] })).text)

  it('an answer picks one by its number, stored with its words', async () => {
    const w = world()
    const id = await asked(w)
    expect((await w.tool(B, 'reply', { mailId: id, kind: 'answer', choice: 2, text: 'it is unused' })).isError).toBeFalsy()
    expect(newest(w, at(A))).toMatchObject({ body: 'it is unused', facts: { choice: { n: 2, text: 'Remove it' } } })
  })

  // §2.2 rule 1: with choice and no text, the text is the choice's words, set before anything is stored
  it("an answer by choice alone takes the choice's words as its text", async () => {
    const w = world()
    const id = await asked(w)
    expect((await w.tool(B, 'reply', { mailId: id, kind: 'answer', choice: 1 })).isError).toBeFalsy()
    expect(newest(w, at(A))).toMatchObject({ body: 'Keep it', facts: { choice: { n: 1, text: 'Keep it' } } })
    expect(w.row(id, at(B))).toMatchObject({ settled: 'answered' })
  })

  it('an answer in words ends an ask with choices; a number not listed is refused with the list', async () => {
    const w = world()
    const id = await asked(w)
    const r = await w.tool(B, 'reply', { mailId: id, kind: 'answer', choice: 3, text: 'remove' })
    expect(r).toMatchObject({ isError: true })
    expect(r.text).toBe(`Not sent: ${id} offers choices, so give choice as one of their numbers:\n1. Keep it\n2. Remove it`)
    expect(w.row(id, at(B))).toMatchObject({ settled: null })
    expect((await w.tool(B, 'reply', { mailId: id, kind: 'answer', text: 'Rename it' })).isError).toBeFalsy()
    expect(newest(w, at(A))).toMatchObject({ body: 'Rename it', facts: {} })
    expect(w.row(id, at(B))).toMatchObject({ settled: 'answered' })
  })

  it('choice goes only with an answer, and only to an ask with choices; choices go only with an ask', async () => {
    const w = world()
    const id = await asked(w)
    expect((await w.tool(B, 'reply', { mailId: id, kind: 'note', choice: 1, text: 'hm' })).text).toBe('Not sent: choice picks from the ask you answer, so it goes with kind: "answer".')
    expect((await w.tool(B, 'reply', { mailId: id, kind: 'answer', choice: 0, text: 'x' })).text).toMatch(/^Wrong arguments for mail reply\./)
    const plain = sentId((await w.tool(A, 'send', { to: B, text: 'Ready?', kind: 'ask' })).text)
    expect((await w.tool(B, 'reply', { mailId: plain, kind: 'answer', choice: 1, text: 'yes' })).text).toBe(`Not sent: ${plain} offers no choices; answer in text.`)
    expect((await w.tool(B, 'reply', { mailId: plain, kind: 'note', text: 'Which?', choices: ['a', 'b'] })).text).toBe('Not sent: choices are answers to pick from, so they go with kind: "ask".')
    expect(w.row(plain, at(B))).toMatchObject({ settled: null })
  })
})

describe('the bounds of choices (owner, #2813)', () => {
  const REFUSED = 'An ask offers 2 to 6 choices, each one line of at most 80 characters, none empty and no two the same; nothing was sent.'
  const BAD = [['one'], ['1', '2', '3', '4', '5', '6', '7'], ['ok', 'x'.repeat(81)], ['ok', 'two\nlines'], ['ok', 'two\u2028lines'], ['ok', '  '], ['same', ' same ']]

  it('refuses an ask whose choices are outside them, sent or said in reply, and writes nothing', async () => {
    const w = world()
    const before = newest(w, at(B))
    for (const choices of BAD) {
      expect(await w.tool(A, 'send', { to: B, text: 'Which?', kind: 'ask', choices })).toEqual({ text: REFUSED, isError: true })
    }
    expect(newest(w, at(B))).toEqual(before)
    const id = sentId((await w.tool(A, 'send', { to: B, text: 'Ready?', kind: 'ask' })).text)
    expect(await w.tool(B, 'reply', { mailId: id, kind: 'ask', text: 'Which?', choices: ['one'] })).toEqual({ text: REFUSED, isError: true })
    expect(w.row(id, at(B))).toMatchObject({ settled: null })
  })

  it('refuses them for an app and any sender the mailbox writes for, and keeps choices at the bounds as given', () => {
    const w = world()
    let thrown: unknown
    try {
      w.mailbox.send(at(A), { to: at(B), text: 'Which?', needsReply: true, choices: ['one'] })
    } catch (e) {
      thrown = e
    }
    expect(thrown).toMatchObject({ refusal: { why: 'bad_choices' } })
    const edge = ['a', 'x'.repeat(80), '3', '4', '5', '6']
    expect(w.mailbox.send(at(A), { to: at(B), text: 'Which?', needsReply: true, choices: edge }).choices).toEqual(edge)
  })
})

describe('mail to a session whose tool is signed out here (owner, #2813)', () => {
  /** Sessions all on Claude, whose detect a test sets (a fake adapter's: no tool is signed out for it) */
  const signedOutWorld = () => {
    const detects: boolean[] = []
    const found = { loggedIn: true }
    const signIns = new ToolSignIns(() => {}, () => 'claude', async () => (detects.push(found.loggedIn), { label: 'Claude Code', setup: setupOfDetection(true, found.loggedIn) }))
    return { w: world(signIns), signIns, detects, found }
  }
  const outFor = (id: string) => ({ type: 'error', sessionId: id, error: { code: 'not_logged_in', message: '', retryable: false } }) as const

  it('is refused with what to do once a detect asked again still finds it signed out, and nothing is sent or kept', async () => {
    const { w, signIns, detects, found } = signedOutWorld()
    signIns.observe(outFor(B))
    found.loggedIn = false
    const r = await w.tool(A, 'send', { to: B, text: 'Which branch?', kind: 'ask' })
    expect(r).toEqual({
      text: 'Claude Code is signed out on this computer, so "beta" (b2222222) cannot read mail now; nothing was sent or kept. The person signs it in; to tell them: mail(action="send", args={to: "person", kind: "note", text: "…"}).',
      isError: true,
    })
    expect(detects).toEqual([false])
    expect(w.store.mailbox.messages.feedOf(at(B), { limit: 1 })).toEqual([])
  })

  it('goes when the detect asked again finds the tool signed in, and asks no detect for a tool never found signed out', async () => {
    const { w, signIns, detects } = signedOutWorld()
    expect((await w.tool(A, 'send', { to: B, text: 'Ready?', kind: 'ask' })).isError).toBeFalsy()
    expect(detects).toEqual([])
    signIns.observe(outFor(B))
    expect((await w.tool(A, 'send', { to: B, text: 'Ready now?', kind: 'ask' })).isError).toBeFalsy()
    // The detect cleared the fact: the next send asks none
    expect((await w.tool(A, 'send', { to: B, text: 'And now?', kind: 'ask' })).isError).toBeFalsy()
    expect(detects).toEqual([true])
  })

  it('goes again once a turn of the tool completes, and mail to the person is never held for it', async () => {
    const { w, signIns, detects, found } = signedOutWorld()
    signIns.observe(outFor(B))
    found.loggedIn = false
    expect((await w.tool(A, 'send', { to: 'person', text: 'FYI', kind: 'note' })).isError).toBeFalsy()
    signIns.observe({ type: 'turn_complete', sessionId: C })
    expect((await w.tool(A, 'send', { to: B, text: 'Ready?', kind: 'ask' })).isError).toBeFalsy()
    expect(detects).toEqual([])
  })
})

describe('handled', () => {
  it('on mail sent to the caller ends its mark and tells the sender once, as a notice from Centralu that takes no reply', async () => {
    const w = world()
    const id = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch?', kind: 'ask' })).text)
    expect((await w.tool(B, 'handled', { mailId: id })).text).toBe(`${id} marked handled. "alpha" (a1111111) is told you marked it handled without replying; if there is a reason, mail it.`)
    expect(w.row(id, at(B))).toMatchObject({ settled: 'done' })
    const notice = newest(w, at(A))
    expect(notice).toMatchObject({ sender: CENTRALU, needsReply: false })
    expect(notice.body).toBe(`handled-without-reply ${id} by b2222222`)
    expect((await w.tool(B, 'handled', { mailId: id })).text).toBe(`${id} is already handled; nothing changed.`)
    expect((await w.tool(A, 'reply', { mailId: notice.id, kind: 'note', text: 'ok' })).text).toBe(`Not sent: ${notice.id} is a notice from Centralu, which takes no reply. If someone needs to hear about it, mail them.`)
  })

  it('on the caller\'s own mail withdraws it, and its reader is not told', async () => {
    const w = world()
    const id = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch?', kind: 'ask' })).text)
    expect((await w.tool(A, 'handled', { mailId: id })).text).toBe(`Withdrawn: ${id} no longer waits for an answer from "beta" (b2222222). It is not told; if it should stop, mail it.`)
    expect(w.row(id, at(B))).toMatchObject({ settled: 'withdrawn' })
    expect(w.store.mailbox.messages.feedOf(at(B), { limit: 5 }).filter((m) => m.sender === CENTRALU)).toEqual([])
  })

  it('is refused on mail the caller neither sent nor was sent', async () => {
    const w = world()
    const id = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch?', kind: 'ask' })).text)
    expect((await w.tool(C, 'handled', { mailId: id })).isError).toBe(true)
  })
})

describe('who mail goes to', () => {
  it('a session the person started has no parent; one a session started does', async () => {
    const w = world()
    expect((await w.tool(A, 'send', { to: 'parent', text: 'Done?', kind: 'ask' })).text).toBe('Not sent: the person started you, so you have no parent. Instead: send to "person".')
    expect((await w.tool(W, 'send', { to: 'parent', text: 'Done?', kind: 'ask' })).text).toMatch(/^Sent to "alpha" \(a1111111\) as /)
  })

  it('a session in a project the person does not trust takes no new mail, and can still be read', async () => {
    const w = world()
    expect((await w.tool(A, 'send', { to: X, text: 'Hello', kind: 'note' })).text).toBe('Not sent: "xi" (e5555555) is in Pex, which the person does not trust now. It can still be read: sessions(action="read", args={sessionId: "e5555555"}).')
  })

  it('the person and the Assistant by their role words', async () => {
    const w = world()
    expect((await w.tool(A, 'send', { to: 'person', text: 'Merge?', kind: 'ask' })).text).toMatch(/^Sent to the person as /)
    expect((await w.tool(A, 'send', { to: 'assistant', text: 'Can you look?', kind: 'ask' })).text).toMatch(/^Sent to "Assistant" \(orc\) as /)
    expect(w.store.mailbox.messages.feedOf(PERSON, { limit: 1 })[0]).toMatchObject({ body: 'Merge?' })
  })
})

describe('find and read', () => {
  it('with no filter lists the unread and the mail waiting for the reader\'s answer; "by them" lists what waits on others', async () => {
    const w = world()
    const q = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch?', kind: 'ask' })).text)
    const list = (await w.tool(B, 'find')).text
    expect(list).toContain(`- ${q} from "alpha" (a1111111),`)
    expect(list).toContain(', unread, needs your answer: "Which branch?"')
    expect((await w.tool(A, 'find', { unanswered: 'by them' })).text).toContain(`- ${q} to "beta" (b2222222),`)
    expect((await w.tool(A, 'find', { words: 'nothing like it' })).text).toBe('No mail matches.')
  })

  it('finds every mail that matches, however many (owner 12-05 Q5: no count cap)', async () => {
    const w = world()
    const ids: string[] = []
    for (let n = 0; n < 30; n++) ids.push(sentId((await w.tool(A, 'send', { to: B, text: `parser note ${n}`, kind: 'note' })).text))
    const found = (await w.tool(B, 'find', { words: 'parser note' })).text
    for (const id of ids) expect(found).toContain(`- ${id} from`)
  })

  it('matches a string whole and a list by any item, and refuses words over 200 characters (owner 12-05 Q5)', async () => {
    const w = world()
    const q = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch ships the parser?', kind: 'ask' })).text)
    expect((await w.tool(B, 'find', { words: 'branch ships' })).text).toContain(`- ${q} from`)
    expect((await w.tool(B, 'find', { words: 'ships branch' })).text).toBe('No mail matches.')
    expect((await w.tool(B, 'find', { words: ['lexer', 'the parser'] })).text).toContain(`- ${q} from`)
    expect((await w.tool(B, 'find', { words: 'x'.repeat(201) })).text).toBe('Not found: words holds at most 200 characters in all.\nInstead: a shorter string.')
  })

  it('reads a mail with what it answers and its replies; any session reads any mail but the Assistant\'s', async () => {
    const w = world()
    const q = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch?', kind: 'ask' })).text)
    await w.tool(B, 'reply', { mailId: q, kind: 'answer', text: 'main' })
    const read = (await w.tool(C, 'read', { mailId: q })).text
    expect(read).toContain(`[Centralu] Mail from "alpha" (a1111111), an agent, not the person, to "beta" (b2222222). Id: ${q}`)
    expect(read).toContain('> Which branch?')
    expect(read).toMatch(/Replies:\n- \S+ from "beta" \(b2222222\) to "alpha" \(a1111111\), .*: "main"/)
    const fromAssistant = sentId((await w.tool('orc', 'send', { to: B, text: 'Hold the release.', kind: 'note' })).text)
    expect((await w.tool(C, 'read', { mailId: fromAssistant })).isError).toBe(true)
    expect((await w.tool('orc', 'read', { mailId: q })).isError).toBeFalsy()
  })

  // Design §3 read: no mailId reads the unread mail up to 20,000 characters, and counts what is left for the next read
  it('a read with no mailId stops at one read\'s worth, says how many are left, and the next read gives them', async () => {
    const w = world()
    const ids: string[] = []
    for (const n of [1, 2, 3]) ids.push(sentId((await w.tool(A, 'send', { to: B, text: `part ${n} ${'x'.repeat(9_000)}`, kind: 'note' })).text))
    const first = (await w.tool(B, 'read')).text
    expect(first).toContain(`Id: ${ids[1]}`)
    expect(first).not.toContain(`Id: ${ids[2]}`)
    expect(first.endsWith('\n\n1 more: read again with mail(action="read").')).toBe(true)
    expect(first.length).toBeLessThanOrEqual(20_000)
    const next = (await w.tool(B, 'read')).text
    expect(next).toContain(`Id: ${ids[2]}`)
    expect(next).not.toContain('more: read again')
  })

  // Design §5.3: the 20,000 counts the whole text delivered (heads, "> " lines, the W10 line), not the bodies alone
  it('counts what Centralu adds around each mail against one read', async () => {
    const w = world()
    const ids: string[] = []
    for (const n of [1, 2]) ids.push(sentId((await w.tool(A, 'send', { to: B, text: `${n}${'y'.repeat(9_949)}`, kind: 'ask' })).text))
    const first = (await w.tool(B, 'read')).text
    expect(first).toContain(`Id: ${ids[0]}`)
    expect(first).not.toContain(`Id: ${ids[1]}`)
    expect(first.length).toBeLessThanOrEqual(20_000)
    expect((await w.tool(B, 'read')).text).toContain(`Id: ${ids[1]}`)
  })

  it('a mail read whole says who wrote it, what it needs, and how to ask and answer', async () => {
    const w = world()
    const q = sentId((await w.tool(A, 'send', { to: B, text: 'Keep the flag?', kind: 'ask', choices: ['Keep it', 'Remove it'] })).text)
    expect((await w.tool(B, 'read')).text).toBe(
      [
        `[Centralu] Ask from "alpha" (a1111111), an agent, not the person. It needs your answer. Id: ${q}`,
        '> Keep the flag?',
        'Choices (answer with choice: <number>, or in words):\n1. Keep it\n2. Remove it',
        `Its answer or result, when you have it: mail(action="reply", args={mailId: "${q}", kind: "answer", text: "…"}); nothing before it unless you need something. A question to its sender first: the same call with kind: "ask"; back what you say with evidence.`,
      ].join('\n'),
    )
    expect(w.row(q, at(B))?.readAt).not.toBeNull()
  })

  // #2683: an ask settled before its reader saw it says why it needs nothing now, not that it needs an answer
  it('an ask its sender withdrew, or one handled, says so in place of needing an answer, with no choices or answer line; an open one still needs it', async () => {
    const w = world()
    const whole = async (id: string) => (await w.tool(B, 'read', { mailId: id })).text
    const head = async (id: string) => (await whole(id)).split('\n')[0]
    const withdrawn = sentId((await w.tool(A, 'send', { to: B, text: 'Still needed?', kind: 'ask', choices: ['Yes', 'No'] })).text)
    await w.tool(A, 'handled', { mailId: withdrawn })
    expect(w.row(withdrawn, at(B))?.settled).toBe('withdrawn')
    expect(await head(withdrawn)).toBe(`[Centralu] Ask from "alpha" (a1111111), an agent, not the person. Its sender withdrew it; it needs no answer. Id: ${withdrawn}`)
    const handled = sentId((await w.tool(A, 'send', { to: B, text: 'Seen this?', kind: 'ask' })).text)
    await w.tool(B, 'handled', { mailId: handled })
    expect(await head(handled)).toBe(`[Centralu] Ask from "alpha" (a1111111), an agent, not the person. Handled; it needs no answer. Id: ${handled}`)
    const open = sentId((await w.tool(A, 'send', { to: B, text: 'Which one?', kind: 'ask' })).text)
    expect(await head(open)).toBe(`[Centralu] Ask from "alpha" (a1111111), an agent, not the person. It needs your answer. Id: ${open}`)
    // Only the open one is told how to answer
    expect([await whole(withdrawn), await whole(handled), await whole(open)].map((t) => t.includes('Its answer or result'))).toEqual([false, false, true])
    expect(await whole(withdrawn)).not.toContain('Choices (answer with choice')
  })

  it('an answer read whole names the ask it ends by its id and first line, and how to say it is not what was asked (W8)', async () => {
    const w = world()
    const q = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch?\nThe fix is ready.', kind: 'ask' })).text)
    await w.tool(B, 'reply', { mailId: q, kind: 'answer', text: 'main' })
    const reply = newest(w, at(A))
    const read = (await w.tool(A, 'read', { mailId: reply.id })).text
    expect(read).toContain(`[Centralu] Answer from "beta" (b2222222), an agent, not the person, in reply to ${q} "Which branch?". Id: ${reply.id}\n> main\nIt ends your ${q} and needs no reply. If it is not what you asked for, say so: mail(action="reply", args={mailId: "${reply.id}", kind: "ask", text: "…"}).`)
    // The one mail it answers, not the chain above it (design §3 read)
    expect(read.match(/^It answers: /gm)).toHaveLength(1)
    expect(read).toContain(`It answers: ${q} to "beta" (b2222222),`)
  })
})

/** The store, its tables readable: a row the mailbox's reads never show (a recipient row without its mail) is counted here */
class Readable extends Store {
  get raw(): Database.Database {
    return this.db
  }
}

describe('the sweep', () => {
  it('drops each recipient row of a mail it drops: none is left behind without its mail', async () => {
    const store = new Readable()
    const w = hostWorld({ store, extra: { [A]: { name: 'alpha', projectId: 'p1' }, [B]: { name: 'beta', projectId: 'p1' } } })
    worlds.push(w)
    const id = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch?', kind: 'ask' })).text)
    const rows = () => store.raw.prepare<[string], { n: number }>(`SELECT COUNT(*) AS n FROM mail_recipients WHERE message_id = ?`).get(id)?.n
    expect(rows()).toBe(1)
    // Past the longest any mail is kept, waiting or not
    w.clock.t += 181 * DAY_MS
    expect(w.mail.sweep()).toEqual({ messages: 1 })
    expect(rows()).toBe(0)
  })
})
