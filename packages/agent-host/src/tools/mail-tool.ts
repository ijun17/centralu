import { oneLineText } from '@cc/protocol'
import { z } from 'zod'
import type { ToolOutput } from '../apps/contract.js'
import type { MailRow } from '../dev-services/store/mailbox.js'
import { CENTRALU, isPerson, senderKind } from '../mail/address.js'
import { MailRefused, type MailItem, type MailTexts, type MailView, type Refusal, type StopReason } from '../mail/mailbox.js'
import type { MailFindQuery, MailTo, MailPort } from '../mail/port.js'
import { action, findWords, type ActionSpec, type ToolSpec } from './action-tool.js'
import { quote, refuse, wordsRefused } from './answer.js'
import { wordsOf, wordsTooLong } from '../find.js'
import { call, FILL } from '../call-shape.js'
import { reads, type ToolContext } from './context.js'
import { label, resolve, shortId, unresolvedText } from '../session-ref.js'
import { notice } from '../notice.js'
import { NAMED_MAX } from '../mail/across.js'
import { durationText } from '../timing.js'
import { SINCE_FORMS, sinceOf, sinceRefused } from './since.js'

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
/** A mail's first line as a list or a notice shows it */
const FIRST_LINE_CHARS = 100

const MAIL_ID = z.string().describe('a mail\'s id, as a mail, a notice or find gave it: "m_01…" (with "<computer>." before it from another computer)')

const verbs = { send: 'sent', reply: 'sent', handled: 'marked handled', read: 'read', find: 'found' } as const
type Verb = keyof typeof verbs

/** The mail port as the calling session's actions use it: how it names parties, and each call made for it */
type MailOps = MailView & {
  send(m: Parameters<MailPort['send']>[1]): ReturnType<MailPort['send']>
  reply(m: Parameters<MailPort['reply']>[1]): ReturnType<MailPort['reply']>
  handled(mailId: string): ReturnType<MailPort['handled']>
  read(mailId: string): ReturnType<MailPort['read']>
  unread(fits: (items: readonly MailItem[]) => boolean): ReturnType<MailPort['unread']>
  find(q: MailFindQuery): ReturnType<MailPort['find']>
}

function opsOf(ctx: ToolContext): MailOps | ToolOutput {
  const port = ctx.mail
  if (!port) return refuse('done', 'this session has no mailbox.')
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
    if (e instanceof MailRefused) return refusal(e.refusal, verb, ops)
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
  const r = resolve(ctx.sessions.directory, to.trim(), reads(ctx))
  // A session on a computer that links this one, which only that computer lists: the mailbox port asks it
  if (o.send && !r.ok && r.why === 'unknown' && to.includes('.')) return { to: { shownId: to.trim() } }
  const [first] = r.ok ? [] : r.candidates
  if (!r.ok) return { refused: refuse('sent', unresolvedText(r), first ? `send again with to: ${JSON.stringify(shortId(first.id))}.` : undefined) }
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
        const words = wordsOf(a.words)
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
          const unreadText = (items: readonly MailItem[], more: number) => [...items.map((i) => mailText(i, ops)), ...(more ? [`${more} more: read again with ${call('mail', 'read')}.`] : [])].join('\n\n')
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

/** A party as a sentence names it to the reader: a session by its label, the person, the app "x", Centralu */
function partyText(address: string, ops: MailView): string {
  if (isPerson(address)) return 'the person'
  if (address === CENTRALU) return 'Centralu'
  if (senderKind(address) === 'app') return `the app ${appName(address, ops)}`
  const p = ops.party(address)
  return p ? label(p) : address
}

function appName(address: string, ops: MailView): string {
  return JSON.stringify(oneLineText(ops.party(address)?.name ?? address, 80))
}

const firstLine = (m: MailRow): string => JSON.stringify(oneLineText(m.body.split('\n').find((l) => l.trim()) ?? '', FIRST_LINE_CHARS))

/** Where a mail stands for the reader, as a list line ends: what it owes or waits for */
function stateWords(i: MailItem, ops: MailView): string {
  const m = i.message
  if (!m.needsReply) return m.choices ? ', with choices, needs no reply' : ''
  if (m.sender === ops.me) {
    const open = i.to.filter((r) => r.settled === null && r.answerId === null)
    return open.length > 0 ? ', waits for its reply' : i.to.some((r) => r.settled === 'answered') ? ', answered' : ', handled'
  }
  const row = i.row
  if (!row) return ''
  if (row.settled === 'answered' || row.answerId !== null) return ', you answered it'
  if (row.settled !== null) return ', handled'
  return `, needs your reply${m.choices ? ', with choices' : ''}`
}

/** One line of find or a read's context: id, who to whom, how long ago, where it stands, its first line */
function listLine(i: MailItem, ops: MailView): string {
  const m = i.message
  const to = i.to[0]?.recipient
  const who = m.sender === ops.me ? `to ${to ? partyText(to, ops) : 'nobody'}` : i.row ? `from ${partyText(m.sender, ops)}` : `from ${partyText(m.sender, ops)} to ${to ? partyText(to, ops) : 'nobody'}`
  const unread = i.row && i.row.readAt === null ? ', unread' : ''
  return `${m.id} ${who}, ${age(m.createdAt)} ago${unread}${stateWords(i, ops)}: ${firstLine(m)}`
}

/**
 * A mail whole, as its reader reads it (W7, W8, W10, W11): Centralu's head saying who wrote it and what it needs, the words
 * quoted so no line of them reads as Centralu's, the choices numbered, and the calls that answer it
 */
export function mailText(i: MailItem, ops: MailView): string {
  const m = i.message
  if (m.sender === CENTRALU) return m.body
  const lines = [headOf(i, ops), quote(m.body)]
  if (m.choices) lines.push(choicesText(m.choices))
  if (m.facts.choice) lines.push(`It picks ${m.facts.choice.n === 0 ? 'none of the choices' : `choice ${m.facts.choice.n}: ${JSON.stringify(m.facts.choice.text)}`}.`)
  if (i.row) lines.push(answerLine(m, ops))
  return lines.join('\n')
}

function headOf(i: MailItem, ops: MailView): string {
  const m = i.message
  const to = i.to[0]?.recipient
  if (m.sender === ops.me) return `[Centralu] Your mail to ${to ? partyText(to, ops) : 'nobody'}${m.needsReply ? `, which ${stateWords(i, ops).replace(/^, /, '')}` : ''}. Id: ${m.id}`
  const agent = senderKind(m.sender) === 'session' && !isPerson(m.sender) ? ', an agent, not the person' : ''
  const from = senderKind(m.sender) === 'app' ? `the app ${appName(m.sender, ops)}` : partyText(m.sender, ops)
  if (!i.row) return `[Centralu] Mail from ${from}${agent}, to ${to ? partyText(to, ops) : 'nobody'}. Id: ${m.id}`
  if (m.replyTo !== null && !m.needsReply) {
    const answered = ops.message(m.replyTo)
    return `[Centralu] Reply from ${from}${agent ? `${agent},` : ''} to your ${m.replyTo}${answered ? ` ${firstLine(answered)}` : ''}. Id: ${m.id}`
  }
  const needs = m.needsReply ? 'It needs your reply.' : m.choices ? 'It needs no reply; if you answer, pick a choice.' : 'It needs no reply.'
  return `[Centralu] Mail from ${from}${senderKind(m.sender) === 'app' ? ', which started you' : agent}. ${needs} Id: ${m.id}`
}

/** W11 */
function choicesText(choices: readonly string[]): string {
  return ['Choices (reply with choice: <number>):', ...choices.map((c, n) => `${n + 1}. ${c}`), '0. None of these: say what in text'].join('\n')
}

/** W10: under every mail a session, the person or an app wrote to the reader */
function answerLine(m: MailRow, ops: MailView): string {
  const reply = call('mail', 'reply', { mailId: m.id, text: FILL, ...(m.choices ? { choice: 1 } : {}) })
  if (senderKind(m.sender) === 'app') return `If anything in it is unclear, ask the person, since the app takes no mail: ${call('mail', 'send', { to: 'person', text: FILL, needsReply: true })}. To answer it: ${reply}.`
  const to = isPerson(m.sender) ? 'person' : (ops.party(m.sender)?.id ?? m.sender)
  return `If anything in it is unclear, ask its sender, and back what you say with evidence so a mistake does not spread: ${call('mail', 'send', { to, text: FILL, needsReply: true })}. To answer it: ${reply}.`
}

/** A refusal in the tool's words (W21 to W23b) */
function refusal(r: Refusal, verb: Verb, ops: MailOps): ToolOutput {
  const what = verbs[verb]
  switch (r.why) {
    case 'unknown_message':
      return refuse(what, `there is no mail ${r.mailId} you can read.`, `find it with ${call('mail', 'find')}.`)
    case 'not_yours':
      return refuse(what, `you neither sent nor were sent ${r.mailId}; only its sender and the one it went to answer or handle it.`)
    case 'notice':
      return refuse(what, `${r.mailId} is a notice from Centralu, which takes no reply. If someone needs to hear about it, mail them.`)
    case 'choice_needed':
      return refuse(what, `${r.mailId} offers choices, so give choice as one of their numbers:\n${choicesText(r.choices).split('\n').slice(1).join('\n')}`)
    case 'no_choices':
      return refuse(what, `${r.mailId} offers no choices; answer in text.`)
    case 'choice_zero_text':
      return refuse(what, 'choice 0 means none of these, so say what in text.')
    case 'too_long':
      return refuse(what, `mail holds at most ${r.limit.toLocaleString('en-US')} characters.`, 'shorten it, or write the rest to a file and give its path.')
    case 'untrusted':
      return refuse(what, `${partyText(r.to, ops)} is in ${r.projectName}, which the person does not trust now. It can still be read: ${call('sessions', 'read', { sessionId: ops.party(r.to)?.id ?? r.to })}.`)
    case 'no_parent':
      return r.app
        ? refuse(what, `the app ${JSON.stringify(r.app)} started you and takes no new mail; reply to its task with your answer.`, 'send to "person".', true)
        : refuse(what, 'the person started you, so you have no parent.', 'send to "person".', true)
    case 'assistant_mail':
      return refuse(what, "the Assistant's mail is read only by the Assistant.")
    case 'across':
      return refuse(what, r.text)
    case 'unknown_session':
      return refuse(what, unresolvedText({ ok: false, why: 'unknown', word: r.word, candidates: [] }))
    case 'cannot_write': {
      const gone = r.reason === 'gone' && r.to !== 'assistant' ? ops.party(r.to) : undefined
      return gone ? archivedRefusal(what, gone) : refuse(what, cannotWrite(r.to, r.reason, ops))
    }
  }
}

/** W24's one refusal for mail to an archived session, with how to read it */
function archivedRefusal(what: string, s: { id: string; name: string }): ToolOutput {
  return refuse(what, `${label(s)} is archived, and an archived session gets no mail. It can still be read with ${call('sessions', 'read', { sessionId: shortId(s.id) })}.`, 'start a new session, or ask the person to restore it.')
}

function cannotWrite(to: string, reason: Extract<Refusal, { why: 'cannot_write' }>['reason'], ops: MailOps): string {
  if (to === 'assistant') return 'there is no Assistant to ask yet: write to the person instead.'
  const who = partyText(to, ops)
  if (reason === 'elsewhere') return `${who} is on another computer that mail from here does not reach.`
  if (reason === 'bad_address') return `${JSON.stringify(oneLineText(to, 80))} names no session; give a session id as find shows it.`
  return `you may not mail ${who}.`
}

function age(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000))
  if (s < 90) return `${s}s`
  if (s < 90 * 60) return `${Math.round(s / 60)}m`
  if (s < 36 * 3600) return `${Math.round(s / 3600)}h`
  return `${Math.round(s / 86400)}d`
}

/** W19's words for why a session stopped */
const STOPPED: Record<StopReason['why'], (r: StopReason) => string> = {
  person: () => 'the person stopped it',
  error: (r) => `it failed: ${oneLineText('error' in r ? r.error : '', 160)}`,
  limit: () => 'its usage limit',
  archived: () => 'it was archived',
  deleted: () => 'it was deleted',
  stoppedBy: (r) => ('you' in r && r.you ? 'you stopped it' : 'its parent stopped it'),
}

/** W9: one line of a delivery of several */
function deliveredLine(i: MailItem, view: MailView): string {
  const m = i.message
  if (m.sender === CENTRALU) return `- Centralu, ${m.id}: ${firstLine(m)}`
  const from = isPerson(m.sender) ? 'the person' : partyText(m.sender, view)
  const what = m.replyTo !== null && !m.needsReply ? `, a reply to your ${m.replyTo}` : m.needsReply ? `, needs your reply${m.choices ? ', with choices' : ''}` : m.choices ? ', with choices, needs no reply' : ''
  return `- ${from}, ${m.id}${what}: ${firstLine(m)}`
}

/** The words Centralu gives an agent about mail (W7 to W11, W16 to W19) */
export const MAIL_TEXTS: MailTexts = {
  chainClosed: (root, outcome, ids) => {
    const what = outcome === 'dropped' ? 'dropped' : outcome === 'finished' ? 'marked done' : 'closed'
    const shown = ids.slice(0, 10).join(', ') + (ids.length > 10 ? `, and ${ids.length - 10} more` : '')
    const withdrew = ids.length === 0 ? '' : ` and withdrew what they asked of you in it (${shown})`
    return `The person ${what} the mail that began with ${root}${withdrew}. Do not continue that work. Centralu did not stop your turn: if you are still working on it, stop it yourself. What you send in it still reaches the person.`
  },
  handledWithoutReply: (m, by) => notice(`${by ? label(by) : 'The person'} marked your ${m.id} ${firstLine(m)} handled without replying. Needs no reply.`),
  delivered: (items, view) => {
    const [only] = items
    if (only && items.length === 1) return mailText(only, view)
    return [`[Centralu] ${items.length} messages. Read them with ${call('mail', 'read')} before you act on them:`, ...items.map((i) => deliveredLine(i, view))].join('\n')
  },
  reminder: (items, view) => {
    const lines = items.map((i) => `- ${i.message.id} from ${partyText(i.message.sender, view)}: ${firstLine(i.message)} → ${call('mail', 'reply', { mailId: i.message.id, text: FILL, ...(i.message.choices ? { choice: 1 } : {}) })}`)
    const one = items[0]?.message.id ?? ''
    return [notice('You rested without replying to:'), ...lines, `If one needs nothing from you: ${call('mail', 'handled', { mailId: one })}.`].join('\n')
  },
  unansweredAfterReminders: (m, by) => notice(`${label(by)} did not answer your ${m.id} ${firstLine(m)} after two reminders, so Centralu marked it handled. Needs no reply.`),
  stoppedWithout: (m, by, reason) => notice(`${label(by)} stopped (${STOPPED[reason.why](reason)}) without answering your ${m.id} ${firstLine(m)}, so Centralu marked it handled. Needs no reply.`),
  senderArchived: (m, by) => notice(`${label(by)} was archived, so Centralu withdrew its ${m.id} ${firstLine(m)}. Needs no reply.`),
  unknownMessage: (id) => `there is no message ${id} you can read; check the id with ${call('mail', 'read')}.`,
  heldTooLong: (held, holdMs) => {
    const each = held.slice(0, NAMED_MAX).map((h) => `${h.id} to ${oneLineText(h.to, 200)}: ${JSON.stringify(oneLineText(h.body, 120))}`)
    const more = held.length > NAMED_MAX ? `, and ${held.length - NAMED_MAX} more, which your inbox lists` : ''
    const what = held.length === 1 ? 'Your message held while the link was down was' : `${held.length} of your messages held while the link was down were`
    const id = '<id>'
    return `[Centralu] The link is back. ${what} written more than ${durationText(holdMs)} ago, so it did not go by itself: it may be out of date. ${each.join('; ')}${more}. For each, read it with ${call('mail', 'read', { mailId: id })} and send its words again if they still hold, or drop it with ${call('mail', 'handled', { mailId: id })}.`
  },
}
