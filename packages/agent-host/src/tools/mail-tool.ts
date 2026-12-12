import { z } from 'zod'
import type { ToolOutput } from '../adapters/contract/tool-contract.js'
import { isPerson, senderKind } from '../kernel/address.js'
import { MailRefused, type ReaderMail, type MailView } from '../mail/port.js'
import type { MailFindQuery, MailTo, MailPort } from '../mail/port.js'
import { action, findWords, type ActionSpec, type ToolSpec } from './action-tool.js'
import { toolRefusal, wordsRefused } from './answer.js'
import { givenWords, wordsTooLong } from '../kernel/find.js'
import { call, FILL } from '../kernel/call-shape.js'
import { others, sessionNamed, type ToolContext } from './context.js'
import { resolve, shortId, unresolvedText } from '../kernel/session-ref.js'
import { SINCE_FORMS, sinceOf, sinceRefused } from './since.js'
import { archivedRefusal, mailRefusal } from './mail-texts.js'
import { appName, listLine, mailText, partyText } from './mail-reading.js'
import { replied, sentText, toPerson } from './mail-results.js'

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

const CHOICES = z.array(z.string()).optional().describe('answers to pick from by number')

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

/** A send as the calling session from another tool (a session's create, #2829): the mail, or its refusal as the mail tool words it, `what` not done */
export async function sendAs(ctx: ToolContext, what: string, mail: Parameters<MailPort['send']>[1]): Promise<{ sent: { id: string } } | { refused: ToolOutput }> {
  const ops = opsOf(ctx)
  if ('text' in ops) return { refused: ops }
  try {
    return { sent: await ops.send(mail) }
  } catch (e) {
    if (e instanceof MailRefused) return { refused: mailRefusal(e.refusal, what, ops) }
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

/** The id the caller writes for the session at `address`, when its role reads that session; null for the person, an app or a session it may not read */
function readableId(ctx: ToolContext, address: string, ops: MailView): string | null {
  const id = ops.party(address)?.id
  return id && sessionNamed(ctx, id, others(ctx)).ok ? id : null
}

const ACTIONS: readonly ActionSpec<ToolContext>[] = [
  action({
    name: 'find',
    summary: 'mail, sent and received.',
    detail: 'With no args: your unread mail and mail waiting for your answer.',
    args: z.object({
      words: findWords().optional(),
      since: z.string().optional().describe(`sent since: ${SINCE_FORMS}`),
      unanswered: z.enum(['by me', 'by them']).optional().describe('"by me": mail waiting for your answer; "by them": mail you sent that waits for its answer'),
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
        if (items.length === 0) return a.words || a.since || a.unanswered || a.sessionId ? 'No mail matches.' : 'No unread mail, and none waits for your answer.'
        const { lines, more } = withinRead(items.map((i) => `- ${listLine(i, ops)}`))
        return [...lines, ...(more ? [`${more} more: add words or since.`] : []), `Read one: ${call('mail', 'read', { mailId: FILL })}.`].join('\n')
      }),
  }),
  action({
    name: 'read',
    summary: 'one mail, with what it answers and its replies.',
    detail: 'With no mailId: your unread mail.',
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
    summary: 'a new ask or note to "person", "assistant" (for what you cannot do yourself), "parent" or a session id.',
    detail:
      'kind is required. "ask": a task or question its reader must answer; add choices to offer answers to pick from. "note": it needs no answer. ' +
      'To the person, write Markdown: the question first, then short paragraphs or a list.',
    args: z.object({
      to: z.string().describe('"person", "assistant", "parent" (the session that started you) or a session id'),
      kind: z.enum(['ask', 'note']),
      text: z.string(),
      choices: CHOICES,
    }),
    example: { to: 'person', kind: 'ask', text: 'Merge now or wait for the review?', choices: ['Merge now', 'Wait for the review'] },
    tags: ['message', 'notify'],
    run: (a, ctx) =>
      withOps(ctx, 'send', async (ops) => {
        const r = recipient(ctx, a.to, { send: true })
        if ('refused' in r) return r.refused
        const sent = await ops.send({ to: r.to, text: a.text, needsReply: a.kind === 'ask', ...(a.choices ? { choices: a.choices } : {}) })
        return sentText(sent, a.kind, r.note, ops, readableId(ctx, sent.to, ops))
      }),
  }),
  action({
    name: 'reply',
    summary: 'an answer, ask or note to that mail.',
    detail:
      'kind is required. "answer": your answer or result; it ends the ask you owe at mailId or nearest above it. On an ask with choices give choice (its number), or text to answer in words. ' +
      '"ask": the other side must answer it; what you owe stays yours. "note": more to say; nobody owes anything for it.',
    args: z.object({
      mailId: MAIL_ID,
      kind: z.enum(['answer', 'ask', 'note']),
      text: z.string().optional(),
      choice: z.number().int().min(1).optional().describe("the number of the ask's choice you pick"),
      choices: CHOICES,
    }),
    run: (a, ctx) =>
      withOps(ctx, 'reply', async (ops) => {
        const r = await ops.reply({ mailId: a.mailId, kind: a.kind, ...(a.text !== undefined ? { text: a.text } : {}), ...(a.choice !== undefined ? { choice: a.choice } : {}), ...(a.choices ? { choices: a.choices } : {}) })
        return replied(r, a.kind, ops) + toPerson(r, a.kind === 'ask')
      }),
  }),
  action({
    name: 'handled',
    summary: 'a mail you got that needs nothing from you, or one you sent that no longer needs an answer.',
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
    'Use this for every message between agents, and to the person. Every mail has a kind. "ask": its reader must answer it. "answer": your answer or result to an ask you got. "note": nobody owes anything.',
  actions: ACTIONS,
}
