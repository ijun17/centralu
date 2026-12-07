import { z } from 'zod'
import type { ToolOutput } from '../adapters/contract/tool-contract.js'
import { isPerson, senderKind } from '../kernel/address.js'
import { MailRefused, type ReaderMail, type MailView } from '../mail/port.js'
import type { MailFindQuery, MailTo, MailPort } from '../mail/port.js'
import { action, findWords, type ActionSpec, type ToolSpec } from './action-tool.js'
import { toolRefusal, wordsRefused } from './answer.js'
import { givenWords, wordsTooLong } from '../kernel/find.js'
import { call, FILL } from '../kernel/call-shape.js'
import { others, type ToolContext } from './context.js'
import { resolve, shortId, unresolvedText } from '../kernel/session-ref.js'
import { SINCE_FORMS, sinceOf, sinceRefused } from './since.js'
import { archivedRefusal, mailRefusal } from './mail-texts.js'
import { appName, listLine, mailText, partyText } from './mail-reading.js'

/*
 * The `mail` tool (docs/agent-host/tool-profiles.md "Mail"): every message between agents and to the person. The mailbox keeps
 * the rules and hands over facts (mail/mailbox.ts); every word an agent reads of mail is written here, the notices the mailbox
 * writes too (`MAIL_TEXTS`).
 */

/** What one answer holds at most, as a read (design §5.3) */
const READ_CHARS = 20_000

/** The lines that fit one answer, and how many did not */
function withinRead(all: readonly string[]): { lines: string[]; more: number } {
  let chars = 0
  const lines = all.filter((l) => (chars += l.length + 1) <= READ_CHARS)
  return { lines, more: all.length - lines.length }
}

const MAIL_ID = z.string().describe('a mail\'s id, as a mail, a notice or find gave it: "m_01…" (with "<computer>." before it from another computer)')

const verbs = { send: 'sent', reply: 'sent', handled: 'marked handled', read: 'read', find: 'found' } as const
type Verb = keyof typeof verbs

/** The mail port as the calling session's actions use it: how it names parties, and each call made for it */
type MailOps = MailView & {
  send(m: Parameters<MailPort['send']>[1]): ReturnType<MailPort['send']>
  reply(m: Parameters<MailPort['reply']>[1]): ReturnType<MailPort['reply']>
  handled(mailId: string): ReturnType<MailPort['handled']>
  read(mailId: string): ReturnType<MailPort['read']>
  unread(fits: (items: readonly ReaderMail[]) => boolean): ReturnType<MailPort['unread']>
  find(q: MailFindQuery): ReturnType<MailPort['find']>
}

function opsOf(ctx: ToolContext): MailOps | ToolOutput {
  const port = ctx.mail
  if (!port) return toolRefusal('done', 'this session has no mailbox.')
  const c = ctx.sessionId
  return {
    ...port.view(c),
    send: (m) => port.send(c, m),
    reply: (m) => port.reply(c, m),
    handled: (id) => port.handled(c, id),
    read: (id) => port.read(c, id),
    unread: (fits) => port.unread(c, fits),
    find: (q) => port.find(c, q),
  }
}

async function withOps(ctx: ToolContext, verb: Verb, fn: (ops: MailOps) => Promise<string | ToolOutput> | string | ToolOutput): Promise<ToolOutput> {
  const ops = opsOf(ctx)
  if ('text' in ops) return ops
  try {
    const out = await fn(ops)
    return typeof out === 'string' ? { text: out } : out
  } catch (e) {
    if (e instanceof MailRefused) return mailRefusal(e.refusal, verbs[verb], ops)
    throw e
  }
}

/**
 * The party `to` names, as the tool reads it: a role word as it is, a session by its id or short id; a name is answered with the sessions it
 * may mean. `send`: a `<computer>.<id>` no session here has goes to the mailbox port, which asks the computer it names
 */
function recipient(ctx: ToolContext, to: string, o: { send?: boolean } = {}): { to: MailTo; note?: string } | { refused: ToolOutput } {
  const t = to.trim().toLowerCase()
  if (t === 'person' || t === 'assistant' || t === 'parent') return { to: t }
  const r = resolve(ctx.sessions.directory, to.trim(), others(ctx))
  // A session on a computer that links this one, which only that computer lists: the mailbox port asks it
  if (o.send && !r.ok && r.why === 'unknown' && to.includes('.')) return { to: { shownId: to.trim() } }
  const [first] = r.ok ? [] : r.candidates
  if (!r.ok) return { refused: toolRefusal('sent', unresolvedText(r), first ? `send again with to: ${JSON.stringify(shortId(first.id))}.` : undefined) }
  // Mail to a session that was handed off goes to the one that took over from it, and the answer says so
  if (r.heir) return { to: { sessionId: r.heir.id }, note: `it took over from ${shortId(r.session.id)} by handoff, so use ${shortId(r.heir.id)} from now on.` }
  if (r.session.archived) return { refused: archivedRefusal('sent', r.session) }
  return { to: { sessionId: r.session.id } }
}

const ACTIONS: readonly ActionSpec<ToolContext>[] = [
  action({
    name: 'find',
    summary: 'mail, sent and received. With no args: your unread mail and mail waiting for your reply. With sessionId: that session\'s mail.',
    args: z.object({
      words: findWords().optional(),
      since: z.string().optional().describe(`sent since: ${SINCE_FORMS}`),
      unanswered: z.enum(['by me', 'by them']).optional().describe('"by me": mail waiting for your reply; "by them": mail you sent that waits for its reply'),
      sessionId: z.string().optional().describe("that session's mail, sent and received"),
    }),
    run: (a, ctx) =>
      withOps(ctx, 'find', async (ops) => {
        if (wordsTooLong(a.words)) return wordsRefused('found')
        const since = sinceOf(a.since, Date.now())
        if (since === null) return sinceRefused('found', a.since ?? '')
        const party = a.sessionId === undefined ? undefined : recipient(ctx, a.sessionId)
        if (party && 'refused' in party) return party.refused
        const words = givenWords(a.words)
        const items = await ops.find({
          ...(words.length ? { words } : {}),
          ...(since !== undefined ? { since } : {}),
          ...(a.unanswered ? { unanswered: a.unanswered } : {}),
          ...(party && typeof party.to === 'object' && 'sessionId' in party.to ? { sessionId: party.to.sessionId } : {}),
        })
        if (items.length === 0) return a.words || a.since || a.unanswered || a.sessionId ? 'No mail matches.' : 'No unread mail, and none waits for your reply.'
        const { lines, more } = withinRead(items.map((i) => `- ${listLine(i, ops)}`))
        return [...lines, ...(more ? [`${more} more: add words or since.`] : []), `Read one: ${call('mail', 'read', { mailId: FILL })}.`].join('\n')
      }),
  }),
  action({
    name: 'read',
    summary: 'one mail, with what it answers and its replies. With no mailId: your unread mail.',
    args: z.object({ mailId: MAIL_ID.optional() }),
    run: (a, ctx) =>
      withOps(ctx, 'read', async (ops) => {
        if (!a.mailId?.trim()) {
          // Design §3, §5.3: the whole text counts, the line that says what is left included; what does not fit is read by the next read
          const unreadText = (items: readonly ReaderMail[], more: number) => [...items.map((i) => mailText(i, ops)), ...(more ? [`${more} more: read again with ${call('mail', 'read')}.`] : [])].join('\n\n')
          const { items, more } = await ops.unread((some) => unreadText(some, Number.MAX_SAFE_INTEGER).length <= READ_CHARS)
          if (items.length === 0) return 'No unread mail.'
          return unreadText(items, more)
        }
        const r = await ops.read(a.mailId)
        const lines = [
          ...(r.answers ? [`It answers: ${listLine(r.answers, ops)}`, ''] : []),
          mailText(r.mail, ops),
          ...(r.replies.length ? ['', 'Replies:', ...r.replies.map((i) => `- ${listLine(i, ops)}`)] : []),
        ]
        return lines.join('\n')
      }),
  }),
  action({
    name: 'send',
    summary: 'a new mail to "person", "assistant" (the one who manages Centralu itself), "parent" or a session id.',
    detail: 'needsReply is required: true when you need an answer. choices: answers the reply picks from by number; 0 is always "none of these".',
    args: z.object({
      to: z.string().describe('"person", "assistant", "parent" (the session that started you) or a session id'),
      text: z.string(),
      needsReply: z.boolean().describe('true: the reader must answer; false: it needs no reply'),
      choices: z.array(z.string()).optional().describe('answers the reply picks from by number'),
    }),
    example: { to: 'person', text: 'Merge now or wait for the review?', needsReply: true, choices: ['Merge now', 'Wait for the review'] },
    run: (a, ctx) =>
      withOps(ctx, 'send', async (ops) => {
        const r = recipient(ctx, a.to, { send: true })
        if ('refused' in r) return r.refused
        const sent = await ops.send({ to: r.to, text: a.text, needsReply: a.needsReply, ...(a.choices ? { choices: a.choices } : {}) })
        // W12; W24 for a session that was handed off
        if (r.note) return `Sent to ${partyText(sent.to, ops)} as ${sent.id}: ${r.note}${a.needsReply ? ' You are woken when it answers.' : ' It needs no reply.'}`
        return `Sent to ${partyText(sent.to, ops)} as ${sent.id}.${a.needsReply ? ' You are woken when it answers; meanwhile do other work or end your turn.' : ' It needs no reply.'}`
      }),
  }),
  action({
    name: 'reply',
    summary: 'answer that mail.',
    detail: 'Mail with choices needs choice: the number of one, or 0 (none of these) with text saying what.',
    args: z.object({ mailId: MAIL_ID, text: z.string(), choice: z.number().int().optional().describe("the number of the mail's choice you pick; 0 is none of these") }),
    run: (a, ctx) =>
      withOps(ctx, 'reply', async (ops) => {
        const r = await ops.reply({ mailId: a.mailId, text: a.text, ...(a.choice !== undefined ? { choice: a.choice } : {}) })
        // W13, one text for every reply: the other side of the mail it answers is the one the reply went to
        return `Replied to ${r.answers.id} from ${partyText(r.to, ops)}.`
      }),
  }),
  action({
    name: 'handled',
    summary: 'a mail you got that needs nothing from you (its sender is told), or one you sent that no longer needs an answer.',
    args: z.object({ mailId: MAIL_ID }),
    run: (a, ctx) =>
      withOps(ctx, 'handled', async (ops) => {
        const r = await ops.handled(a.mailId)
        const id = r.mail.id
        if (r.how === 'already') return `${id} is already handled; nothing changed.`
        if (r.how === 'withdrawn') return `Withdrawn: ${id} no longer waits for an answer from ${r.from.map((f) => partyText(f, ops)).join(', ')}. ${r.from.length === 1 ? 'It is' : 'They are'} not told; if it should stop, mail it.`
        const sender = r.mail.sender
        if (senderKind(sender) === 'app') return `${id} marked handled. The app ${appName(sender, ops)} sees it as handled without a reply.`
        if (isPerson(sender)) return `${id} marked handled. The person sees it as handled without a reply.`
        return `${id} marked handled. ${partyText(sender, ops)} is told you marked it handled without replying; if there is a reason, mail it.`
      }),
  }),
]

export const MAIL_TOOL: ToolSpec<ToolContext> = {
  name: 'mail',
  title: 'messages between agents and the person',
  purpose:
    "Use this for every message between agents, and to the person. Set needsReply on every send: true marks mail the reader must answer; replying to it clears the mark, and a reader who rests with it unanswered is reminded. To ask something before you can answer a mail, send a new one. To offer choices, add choices; the reply picks one by its number. Do not mail only to acknowledge, thank or report progress nobody asked for. To see how another session's work is going, read it with sessions.",
  actions: ACTIONS,
}
