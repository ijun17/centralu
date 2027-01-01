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
import { READ_CHARS, appName, listLine, mailText, partyText, withinRead } from './mail-reading.js'
import { readableId, replied, sentText, toPerson } from './mail-results.js'
import { SCHEDULE_ARGS, SCHEDULE_HELP, SCHEDULE_TARGETS, endSchedule, isScheduled, schedule, scheduledList } from './mail-schedule.js'

const MAIL_ID = z.string().describe('a mail\'s id, as a mail, a notice or find gave it: "m_01…" (with "<computer>." before it from another computer)')

const CHOICES = z.array(z.string()).optional().describe('answers to pick from by number')

const verbs = { send: 'sent', reply: 'sent', handled: 'marked handled', read: 'read', find: 'found', create: 'started' } as const

type MailOps = MailView & Pick<MailPort, 'schedules'> & {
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
    schedules: port.schedules,
  }
}

export async function withOps(ctx: ToolContext, verb: keyof typeof verbs, fn: (ops: MailOps) => Promise<string | ToolOutput> | string | ToolOutput): Promise<ToolOutput> {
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

function recipient(ctx: ToolContext, to: string, o: { send?: boolean } = {}): { to: MailTo; note?: string } | { refused: ToolOutput } {
  const t = to.trim().toLowerCase()
  if (t === 'person' || t === 'assistant' || t === 'parent') return { to: t }
  const r = resolve(ctx.sessions.directory, to.trim(), others(ctx))
  if (o.send && !r.ok && (r.why === 'unknown' || r.why === 'on_hub') && (to.includes('.') || !resolve(ctx.sessions.directory, to.trim(), () => true).ok)) return { to: { shownId: to.trim() } }
  const [first] = r.ok ? [] : r.candidates
  if (!r.ok) return { refused: toolRefusal('sent', unresolvedText(r), first ? `send again with to: ${JSON.stringify(shortId(first.id))}.` : undefined) }
  if (r.heir) return { to: { sessionId: r.heir.id }, note: `it took over from ${shortId(r.session.id)} by handoff, so use ${shortId(r.heir.id)} from now on.` }
  if (r.session.archived) return { refused: archivedRefusal('sent', r.session) }
  return { to: { sessionId: r.session.id } }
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
      scheduled: z.boolean().optional().describe('true: what you scheduled or what is scheduled for you, instead of mail'),
    }),
    run: (a, ctx) =>
      withOps(ctx, 'find', async (ops) => {
        if (a.scheduled) return scheduledList(ops.schedules, ctx.sessionId)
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
        const { lines, more } = withinRead(items, ops)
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
    summary: 'an ask or note, now or at a set time, to "person", "assistant" (for what you cannot do yourself), "parent" or a session id.',
    detail:
      'kind is required. "ask": a task or question its reader must answer; add choices to offer answers to pick from. "note": it needs no answer. ' +
      'To the person, write Markdown: the question first, then short paragraphs or a list. ' +
      SCHEDULE_HELP,
    args: z.object({
      to: z.string().describe('"person", "assistant", "parent" (the session that started you) or a session id' + SCHEDULE_TARGETS),
      kind: z.enum(['ask', 'note']),
      text: z.string(),
      choices: CHOICES,
      ...SCHEDULE_ARGS,
    }),
    example: { to: 'person', kind: 'ask', text: 'Merge now or wait for the review?', choices: ['Merge now', 'Wait for the review'] },
    tags: ['message', 'notify'],
    run: (a, ctx) =>
      withOps(ctx, 'send', async (ops) => {
        if (isScheduled(a)) return schedule(ctx, a, ops.schedules, () => recipient(ctx, a.to, { send: true }))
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
      later: z.number().int().min(1).max(1440).optional().describe('with kind "note": minutes until you answer this ask (at most 1440); no reminder until then.'),
    }),
    run: (a, ctx) =>
      withOps(ctx, 'reply', async (ops) => {
        const r = await ops.reply({ mailId: a.mailId, kind: a.kind, text: a.text, choice: a.choice, choices: a.choices, later: a.later })
        return replied(r, a.kind, ops) + toPerson(r, a.kind === 'ask')
      }),
  }),
  action({
    name: 'handled',
    summary: 'a mail you got that needs nothing from you, or one you sent that no longer needs an answer.',
    detail: 'With the id of a schedule of yours ("s_01…"): it ends.',
    args: z.object({ mailId: MAIL_ID }),
    run: (a, ctx) =>
      withOps(ctx, 'handled', async (ops) => {
        const ended = endSchedule(ops.schedules, ctx.sessionId, a.mailId)
        if (ended) return ended
        const r = await ops.handled(a.mailId)
        const id = r.mail.id
        if (r.how === 'already') return `${id} is already handled; nothing changed.`
        if (r.how === 'withdrawn') return `Withdrawn: ${id} no longer waits for an answer from ${r.from.map((f) => partyText(f, ops)).join(', ')}. ${r.from.length === 1 ? 'It is' : 'They are'} not told; if it should stop, mail it.`
        const sender = r.mail.sender
        if (senderKind(sender) === 'app') return `${id} marked handled. The mini app ${appName(sender, ops)} sees it as handled without a reply.`
        if (isPerson(sender)) return `${id} marked handled. The person sees it as handled without a reply.`
        return `${id} marked handled. ${partyText(sender, ops)} is told you marked it handled without replying; if there is a reason, mail it.`
      }),
  }),
]

export const MAIL_TOOL: ToolSpec<ToolContext> = {
  name: 'mail',
  title: 'messages between agents and the person',
  purpose:
    'Use this for every message between agents, and to the person. "ask": its reader must answer it. "answer": your answer or result to an ask you got. "note": nobody owes anything.',
  actions: ACTIONS,
}
