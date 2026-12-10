import type Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { Store } from '../dev-services/store.js'
import { CENTRALU, PERSON } from '../kernel/address.js'
import { at, hostWorld } from './host-mail.test-helpers.js'
import { BODY_CHARS } from './rules.js'
import { DAY_MS } from '../kernel/time-constants.js'

/**
 * The mailbox through the real `mail` tool (#2633, docs/agent-host/tool-profiles.md "Mail"): mail needs a reply or not, a reply names the
 * mail it answers and takes the replier's mark off, choices are picked by number, and `handled` ends a mark from either side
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
const world = () => {
  const w = hostWorld({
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
const sentId = (text: string) => /as (\S+)\.(?: |$)/.exec(text)?.[1] ?? ''
const newest = (w: ReturnType<typeof world>, to: string) => w.store.mailbox.messages.feedOf(to, { limit: 1 })[0]!

describe('a mail that needs a reply', () => {
  it('is marked for its reader until it replies; the reply goes back to the sender, answers it, and needs none itself', async () => {
    const w = world()
    const sent = await w.tool(A, 'send', { to: B, text: 'Which branch?', needsReply: true })
    expect(sent.text).toBe(`Sent to "beta" (b2222222) as ${sentId(sent.text)}. You are woken when it answers; meanwhile do other work or end your turn.`)
    const id = sentId(sent.text)
    expect(w.row(id, at(B))).toMatchObject({ settled: null })
    const replied = await w.tool(B, 'reply', { mailId: id, text: 'main' })
    expect(replied.text).toBe(`Replied to ${id} from "alpha" (a1111111).`)
    expect(w.row(id, at(B))).toMatchObject({ settled: 'answered' })
    const answer = newest(w, at(A))
    expect(answer).toMatchObject({ sender: at(B), replyTo: id, needsReply: false, body: 'main' })
  })

  // Design §5.1: a reply always takes that mail's mark off, on one's own mail too; W13 names the other side, never the replier
  it('a reply to the caller\'s own mail goes on to the one it was sent to, takes its mark off, and names that one', async () => {
    const w = world()
    const id = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch?', needsReply: true })).text)
    expect((await w.tool(A, 'reply', { mailId: id, text: 'And which tag?' })).text).toBe(`Replied to ${id} from "beta" (b2222222).`)
    expect(w.row(id, at(B))).toMatchObject({ settled: 'answered' })
    expect(newest(w, at(B))).toMatchObject({ sender: at(A), replyTo: id, body: 'And which tag?' })
  })

  it('says a mail that needs no reply needs none, and takes choices all the same', async () => {
    const w = world()
    const r = await w.tool(A, 'send', { to: B, text: 'Which name reads better?', needsReply: false, choices: ['short', 'long'] })
    expect(r.text).toMatch(/ It needs no reply\.$/)
    expect(newest(w, at(B))).toMatchObject({ needsReply: false, choices: ['short', 'long'] })
  })

  // Design §5.3: what the agent is given, Centralu's head, end line and all, fits one read: the longest fixed text + the body limit <= 20,000
  it('gives one mail of the longest body whole, with everything Centralu adds, within 20,000 characters', async () => {
    const w = world()
    const asked = sentId((await w.tool(A, 'send', { to: B, text: `${'q'.repeat(300)}\nmore`, needsReply: true })).text)
    // The body at the limit, on one line: its delivered form fits. A body of many short lines, each quoted under "> ", does not (owner question, S5.3-9)
    expect((await w.tool(B, 'reply', { mailId: asked, text: 'r'.repeat(BODY_CHARS) })).isError).toBeFalsy()
    expect((await w.tool(B, 'send', { to: A, text: 's'.repeat(BODY_CHARS), needsReply: true })).isError).toBeFalsy()
    for (const item of w.mail.pending(at(A))) {
      const { text } = w.mail.input(at(A), [item])
      expect(text).toContain(item.message.body)
      expect(text.length).toBeLessThanOrEqual(20_000)
    }
    expect(w.mail.pending(at(A))).toHaveLength(2)
  })

  it('refuses a body over the limit, counted as written', async () => {
    const w = world()
    expect(await w.tool(A, 'send', { to: B, text: 'x'.repeat(BODY_CHARS + 1), needsReply: false })).toMatchObject({
      isError: true,
      text: 'Not sent: mail holds at most 19,000 characters.\nInstead: shorten it, or write the rest to a file and give its path.',
    })
  })
})

describe('choices', () => {
  const asked = async (w: ReturnType<typeof world>) => sentId((await w.tool(A, 'send', { to: B, text: 'Keep the flag?', needsReply: true, choices: ['Keep it', 'Remove it'] })).text)

  it('a reply picks one by its number, stored with its words', async () => {
    const w = world()
    const id = await asked(w)
    expect((await w.tool(B, 'reply', { mailId: id, choice: 2, text: 'it is unused' })).isError).toBeFalsy()
    expect(newest(w, at(A))).toMatchObject({ body: 'it is unused', facts: { choice: { n: 2, text: 'Remove it' } } })
  })

  it('a reply without one, or with a number not listed, is refused with the list', async () => {
    const w = world()
    const id = await asked(w)
    for (const args of [{ text: 'remove' }, { choice: 3, text: 'remove' }]) {
      const r = await w.tool(B, 'reply', { mailId: id, ...args })
      expect(r).toMatchObject({ isError: true })
      expect(r.text).toBe(`Not sent: ${id} offers choices, so give choice as one of their numbers:\n1. Keep it\n2. Remove it\n0. None of these: say what in text`)
    }
    expect(w.row(id, at(B))).toMatchObject({ settled: null })
  })

  it('0 is none of them and needs words; a mail with no choices takes none', async () => {
    const w = world()
    const id = await asked(w)
    expect((await w.tool(B, 'reply', { mailId: id, choice: 0, text: ' ' })).text).toBe('Not sent: choice 0 means none of these, so say what in text.')
    expect((await w.tool(B, 'reply', { mailId: id, choice: 0, text: 'Rename it' })).isError).toBeFalsy()
    expect(newest(w, at(A)).facts.choice).toEqual({ n: 0, text: 'None of these' })
    const plain = sentId((await w.tool(A, 'send', { to: B, text: 'Ready?', needsReply: true })).text)
    expect((await w.tool(B, 'reply', { mailId: plain, choice: 1, text: 'yes' })).text).toBe(`Not sent: ${plain} offers no choices; answer in text.`)
  })
})

describe('handled', () => {
  it('on mail sent to the caller ends its mark and tells the sender once, as a notice from Centralu that takes no reply', async () => {
    const w = world()
    const id = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch?', needsReply: true })).text)
    expect((await w.tool(B, 'handled', { mailId: id })).text).toBe(`${id} marked handled. "alpha" (a1111111) is told you marked it handled without replying; if there is a reason, mail it.`)
    expect(w.row(id, at(B))).toMatchObject({ settled: 'done' })
    const notice = newest(w, at(A))
    expect(notice).toMatchObject({ sender: CENTRALU, needsReply: false })
    expect(notice.body).toBe(`handled-without-reply ${id} by b2222222`)
    expect((await w.tool(B, 'handled', { mailId: id })).text).toBe(`${id} is already handled; nothing changed.`)
    expect((await w.tool(A, 'reply', { mailId: notice.id, text: 'ok' })).text).toBe(`Not sent: ${notice.id} is a notice from Centralu, which takes no reply. If someone needs to hear about it, mail them.`)
  })

  it('on the caller\'s own mail withdraws it, and its reader is not told', async () => {
    const w = world()
    const id = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch?', needsReply: true })).text)
    expect((await w.tool(A, 'handled', { mailId: id })).text).toBe(`Withdrawn: ${id} no longer waits for an answer from "beta" (b2222222). It is not told; if it should stop, mail it.`)
    expect(w.row(id, at(B))).toMatchObject({ settled: 'withdrawn' })
    expect(w.store.mailbox.messages.feedOf(at(B), { limit: 5 }).filter((m) => m.sender === CENTRALU)).toEqual([])
  })

  it('is refused on mail the caller neither sent nor was sent', async () => {
    const w = world()
    const id = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch?', needsReply: true })).text)
    expect((await w.tool(C, 'handled', { mailId: id })).isError).toBe(true)
  })
})

describe('who mail goes to', () => {
  it('a session the person started has no parent; one a session started does', async () => {
    const w = world()
    expect((await w.tool(A, 'send', { to: 'parent', text: 'Done?', needsReply: true })).text).toBe('Not sent: the person started you, so you have no parent. Instead: send to "person".')
    expect((await w.tool(W, 'send', { to: 'parent', text: 'Done?', needsReply: true })).text).toMatch(/^Sent to "alpha" \(a1111111\) as /)
  })

  it('a session in a project the person does not trust takes no new mail, and can still be read', async () => {
    const w = world()
    expect((await w.tool(A, 'send', { to: X, text: 'Hello', needsReply: false })).text).toBe('Not sent: "xi" (e5555555) is in Pex, which the person does not trust now. It can still be read: sessions(action="read", args={sessionId: "e5555555"}).')
  })

  it('the person and the Assistant by their role words', async () => {
    const w = world()
    expect((await w.tool(A, 'send', { to: 'person', text: 'Merge?', needsReply: true })).text).toMatch(/^Sent to the person as /)
    expect((await w.tool(A, 'send', { to: 'assistant', text: 'Can you look?', needsReply: true })).text).toMatch(/^Sent to "Assistant" \(orc\) as /)
    expect(w.store.mailbox.messages.feedOf(PERSON, { limit: 1 })[0]).toMatchObject({ body: 'Merge?' })
  })
})

describe('find and read', () => {
  it('with no filter lists the unread and the mail waiting for the reader\'s reply; "by them" lists what waits on others', async () => {
    const w = world()
    const q = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch?', needsReply: true })).text)
    const list = (await w.tool(B, 'find')).text
    expect(list).toContain(`- ${q} from "alpha" (a1111111),`)
    expect(list).toContain(', unread, needs your reply: "Which branch?"')
    expect((await w.tool(A, 'find', { unanswered: 'by them' })).text).toContain(`- ${q} to "beta" (b2222222),`)
    expect((await w.tool(A, 'find', { words: 'nothing like it' })).text).toBe('No mail matches.')
  })

  it('finds every mail that matches, however many (owner 12-05 Q5: no count cap)', async () => {
    const w = world()
    const ids: string[] = []
    for (let n = 0; n < 30; n++) ids.push(sentId((await w.tool(A, 'send', { to: B, text: `parser note ${n}`, needsReply: false })).text))
    const found = (await w.tool(B, 'find', { words: 'parser note' })).text
    for (const id of ids) expect(found).toContain(`- ${id} from`)
  })

  it('matches a string whole and a list by any item, and refuses words over 200 characters (owner 12-05 Q5)', async () => {
    const w = world()
    const q = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch ships the parser?', needsReply: true })).text)
    expect((await w.tool(B, 'find', { words: 'branch ships' })).text).toContain(`- ${q} from`)
    expect((await w.tool(B, 'find', { words: 'ships branch' })).text).toBe('No mail matches.')
    expect((await w.tool(B, 'find', { words: ['lexer', 'the parser'] })).text).toContain(`- ${q} from`)
    expect((await w.tool(B, 'find', { words: 'x'.repeat(201) })).text).toBe('Not found: words holds at most 200 characters in all.\nInstead: a shorter string.')
  })

  it('reads a mail with what it answers and its replies; any session reads any mail but the Assistant\'s', async () => {
    const w = world()
    const q = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch?', needsReply: true })).text)
    await w.tool(B, 'reply', { mailId: q, text: 'main' })
    const read = (await w.tool(C, 'read', { mailId: q })).text
    expect(read).toContain(`[Centralu] Mail from "alpha" (a1111111), an agent, not the person, to "beta" (b2222222). Id: ${q}`)
    expect(read).toContain('> Which branch?')
    expect(read).toMatch(/Replies:\n- \S+ from "beta" \(b2222222\) to "alpha" \(a1111111\), .*: "main"/)
    const fromAssistant = sentId((await w.tool('orc', 'send', { to: B, text: 'Hold the release.', needsReply: false })).text)
    expect((await w.tool(C, 'read', { mailId: fromAssistant })).isError).toBe(true)
    expect((await w.tool('orc', 'read', { mailId: q })).isError).toBeFalsy()
  })

  // Design §3 read: no mailId reads the unread mail up to 20,000 characters, and counts what is left for the next read
  it('a read with no mailId stops at one read\'s worth, says how many are left, and the next read gives them', async () => {
    const w = world()
    const ids: string[] = []
    for (const n of [1, 2, 3]) ids.push(sentId((await w.tool(A, 'send', { to: B, text: `part ${n} ${'x'.repeat(9_000)}`, needsReply: false })).text))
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
    for (const n of [1, 2]) ids.push(sentId((await w.tool(A, 'send', { to: B, text: `${n}${'y'.repeat(9_949)}`, needsReply: true })).text))
    const first = (await w.tool(B, 'read')).text
    expect(first).toContain(`Id: ${ids[0]}`)
    expect(first).not.toContain(`Id: ${ids[1]}`)
    expect(first.length).toBeLessThanOrEqual(20_000)
    expect((await w.tool(B, 'read')).text).toContain(`Id: ${ids[1]}`)
  })

  it('a mail read whole says who wrote it, what it needs, and how to ask and answer', async () => {
    const w = world()
    const q = sentId((await w.tool(A, 'send', { to: B, text: 'Keep the flag?', needsReply: true, choices: ['Keep it', 'Remove it'] })).text)
    expect((await w.tool(B, 'read')).text).toBe(
      [
        `[Centralu] Mail from "alpha" (a1111111), an agent, not the person. It needs your reply. Id: ${q}`,
        '> Keep the flag?',
        'Choices (reply with choice: <number>):\n1. Keep it\n2. Remove it\n0. None of these: say what in text',
        `If anything in it is unclear or needs its sender's decision first, ask, and back what you say with evidence so a mistake does not spread: mail(action="send", args={to: "a1111111", text: "…", needsReply: true}). When the work is done, answer it: mail(action="reply", args={mailId: "${q}", text: "…", choice: 1}).`,
      ].join('\n'),
    )
    expect(w.row(q, at(B))?.readAt).not.toBeNull()
  })

  // #2683: a needs-reply mail settled before its reader saw it says why it needs nothing now, not that it needs a reply
  it('a mail its sender withdrew, or one handled, says so in place of needing a reply, with no choices or answer line; an open one still needs it', async () => {
    const w = world()
    const whole = async (id: string) => (await w.tool(B, 'read', { mailId: id })).text
    const head = async (id: string) => (await whole(id)).split('\n')[0]
    const withdrawn = sentId((await w.tool(A, 'send', { to: B, text: 'Still needed?', needsReply: true, choices: ['Yes', 'No'] })).text)
    await w.tool(A, 'handled', { mailId: withdrawn })
    expect(w.row(withdrawn, at(B))?.settled).toBe('withdrawn')
    expect(await head(withdrawn)).toBe(`[Centralu] Mail from "alpha" (a1111111), an agent, not the person. Its sender withdrew it; it needs no reply. Id: ${withdrawn}`)
    const handled = sentId((await w.tool(A, 'send', { to: B, text: 'Seen this?', needsReply: true })).text)
    await w.tool(B, 'handled', { mailId: handled })
    expect(await head(handled)).toBe(`[Centralu] Mail from "alpha" (a1111111), an agent, not the person. Handled; it needs no reply. Id: ${handled}`)
    const open = sentId((await w.tool(A, 'send', { to: B, text: 'Which one?', needsReply: true })).text)
    expect(await head(open)).toBe(`[Centralu] Mail from "alpha" (a1111111), an agent, not the person. It needs your reply. Id: ${open}`)
    // Only the open one is told how to answer
    expect([await whole(withdrawn), await whole(handled), await whole(open)].map((t) => t.includes('answer it:'))).toEqual([false, false, true])
    expect(await whole(withdrawn)).not.toContain('Choices (reply with choice')
  })

  it('a reply read whole names the mail it answers by its id and first line (W8)', async () => {
    const w = world()
    const q = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch?\nThe fix is ready.', needsReply: true })).text)
    await w.tool(B, 'reply', { mailId: q, text: 'main' })
    const reply = newest(w, at(A))
    const read = (await w.tool(A, 'read', { mailId: reply.id })).text
    expect(read).toContain(`[Centralu] Reply from "beta" (b2222222), an agent, not the person, to your ${q} "Which branch?". Id: ${reply.id}`)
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
    const id = sentId((await w.tool(A, 'send', { to: B, text: 'Which branch?', needsReply: true })).text)
    const rows = () => store.raw.prepare<[string], { n: number }>(`SELECT COUNT(*) AS n FROM mail_recipients WHERE message_id = ?`).get(id)?.n
    expect(rows()).toBe(1)
    // Past the longest any mail is kept, waiting or not
    w.clock.t += 181 * DAY_MS
    expect(w.mail.sweep()).toEqual({ messages: 1 })
    expect(rows()).toBe(0)
  })
})
