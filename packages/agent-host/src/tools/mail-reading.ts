import { MAIL_SECRET_NAME_MAX, closingFiles, displayName, oneLineText, sentenceStart, withAttachmentPaths, type MailSecret } from '@cc/protocol'
import type { MailRow } from '../dev-services/store/mailbox.js'
import { CENTRALU, isPerson, senderKind } from '../kernel/address.js'
import { mailKind, shownWords, type ReaderMail, type MailView } from '../mail/port.js'
import { quote } from './answer.js'
import { sessionLabel } from '../kernel/session-ref.js'
import { DAY_MS } from '../kernel/time-constants.js'

export const READ_CHARS = 20_000

const FIRST_LINE_CHARS = 100

export function partyText(address: string, ops: MailView): string {
  if (isPerson(address)) return 'the person'
  if (address === CENTRALU) return 'Centralu'
  if (senderKind(address) === 'app') return `the mini app ${appName(address, ops)}`
  const p = ops.party(address)
  return p ? sessionLabel(p) : address
}

export function appName(address: string, ops: MailView): string {
  return JSON.stringify(displayName(ops.party(address)?.name ?? address, 80))
}

export const quotedFirstLine = (m: MailRow): string => JSON.stringify(oneLineText(shownWords(m).split('\n').find((l) => l.trim()) ?? '', FIRST_LINE_CHARS))

function stateWords(i: ReaderMail, ops: MailView): string {
  const m = i.message
  if (!m.needsReply) return ''
  if (m.sender === ops.me) {
    const open = i.to.filter((r) => r.settled === null && r.answerId === null)
    const later = open.map((r) => ops.later(m.id, r.recipient)).find((l) => l !== null && l.until > Date.now())
    if (later) return `, answers later by about ${later.clock}`
    return open.length > 0 ? ', waits for its answer' : i.to.some((r) => r.settled === 'answered') ? ', answered' : ', handled'
  }
  const row = i.row
  if (!row) return ''
  if (row.settled === 'answered' || row.answerId !== null) return ', you answered it'
  if (row.settled !== null) return ', handled'
  return `, needs your answer${m.choices ? ', with choices' : ''}`
}

export function listLine(i: ReaderMail, ops: MailView): string {
  const m = i.message
  const to = i.to[0]?.recipient
  const who = m.sender === ops.me ? `to ${to ? partyText(to, ops) : 'nobody'}` : i.row ? `from ${partyText(m.sender, ops)}` : `from ${partyText(m.sender, ops)} to ${to ? partyText(to, ops) : 'nobody'}`
  const unread = i.row && i.row.readAt === null ? ', unread' : ''
  return `${m.id} ${who}, ${age(m.createdAt)} ago${unread}${stateWords(i, ops)}: ${quotedFirstLine(m)}`
}

export function withinRead(all: readonly (() => ReaderMail)[], ops: MailView): { lines: string[]; more: number } {
  const lines: string[] = []
  let chars = 0
  for (const read of all) {
    const line = `- ${listLine(read(), ops)}`
    if ((chars += line.length + 1) > READ_CHARS) break
    lines.push(line)
  }
  return { lines, more: all.length - lines.length }
}

export function mailText(i: ReaderMail, ops: MailView): string {
  const m = i.message
  if (m.sender === CENTRALU) return m.body
  const kind = mailKind(i)
  const open = !settledWords(i)
  const owed = kind === 'ask' && i.row !== null && open
  const { text, attachments, secrets } = isPerson(m.sender) ? closingFiles({ body: m.body, choice: m.facts.choice }) : { text: m.body, attachments: [], secrets: [] }
  const lines = [headOf(i, ops), ...(text || attachments.length + secrets.length === 0 ? [quote(text)] : [])]
  if (m.choices && open) lines.push(choicesText(m.choices))
  if (kind === 'answer' && m.facts.choice && m.facts.choice.n > 0) lines.push(`It picks choice ${m.facts.choice.n}: ${JSON.stringify(m.facts.choice.text)}.`)
  if (owed) lines.push(askLine(m))
  const facts = kind === 'answer' && i.row ? answerLine(m, ops) : null
  if (facts) lines.push(facts)
  return withAttachmentPaths([lines.join('\n'), ...secrets.map((s) => secretWords(s, m.createdAt))].join('\n\n'), attachments)
}

function secretWords({ name, path }: MailSecret, sentAt: number): string {
  const secret = `secret ${JSON.stringify(displayName(name, MAIL_SECRET_NAME_MAX))}`
  if (Date.now() - sentAt >= DAY_MS) return `The ${secret} was deleted after 24 hours. Ask the person if you still need it.`
  return [
    `The person gives you the ${secret} for this work. It is in the file`,
    path,
    'Have the command that needs it read it from that file. Do not open or print the file: whatever a command prints is kept in this conversation. The file is deleted 24 hours after this mail.',
  ].join('\n')
}

function headOf(i: ReaderMail, ops: MailView): string {
  const m = i.message
  const to = i.to[0]?.recipient
  if (m.sender === ops.me) return `[Centralu] Your mail to ${to ? partyText(to, ops) : 'nobody'}${m.needsReply ? `, which ${stateWords(i, ops).replace(/^, /, '')}` : ''}. Id: ${m.id}`
  const app = senderKind(m.sender) === 'app'
  const agent = senderKind(m.sender) === 'session' && !isPerson(m.sender)
  const named = app ? `the mini app ${appName(m.sender, ops)}` : partyText(m.sender, ops)
  if (!i.row) return `[Centralu] Mail from ${agent ? `agent ${named}` : named}, to ${to ? partyText(to, ops) : 'nobody'}. Id: ${m.id}`
  const kind = mailKind(i)
  const said = m.replyTo === null ? undefined : ops.message(m.replyTo)
  const quoted = `${m.replyTo}${said ? ` ${quotedFirstLine(said)}` : ''}`
  const inReply = m.replyTo === null ? '' : kind === 'answer' ? ` to your ${quoted}` : `, in reply to ${quoted}`
  const settled = settledWords(i)
  const needs = kind === 'ask' ? (settled ? `${sentenceStart(settled)}.` : 'Needs your answer.') : kind === 'answer' ? 'Needs no reply.' : m.facts.later ? `Answers later, by about ${m.facts.later.clock}.` : ''
  const startedYou = app && kind === 'ask' ? ', which started you' : ''
  const from = agent && kind === 'ask' && m.sender === ops.starter ? `your starter ${named}, at the person's request` : agent ? `agent ${named}` : named
  return `[Centralu] ${sentenceStart(kind)} from ${from}${startedYou}${inReply}.${needs ? ` ${needs}` : ''} Id: ${m.id}`
}

export function settledWords(i: ReaderMail): string | null {
  const settled = i.row?.settled ?? null
  if (!i.message.needsReply || settled === null) return null
  return settled === 'withdrawn' ? 'its sender withdrew it; it needs no answer' : 'handled; it needs no answer'
}

export function choicesText(choices: readonly string[]): string {
  return ['Choices (answer with choice: <number>, or in words):', ...choices.map((c, n) => `${n + 1}. ${c}`)].join('\n')
}

function askLine(m: MailRow): string {
  if (senderKind(m.sender) === 'app') return 'The Centralu mini app takes no mail: questions go to the person (send, kind "ask"); answer this when the work is done.'
  return 'Reply with kind "answer" when you have the result; nothing before it unless you need something (a question first: kind "ask"). Back what you say with evidence.'
}

function answerLine(m: MailRow, ops: MailView): string | null {
  const ask = m.replyTo === null ? undefined : ops.message(m.replyTo)
  const facts: string[] = []
  if (ask?.choices && !m.facts.choice) facts.push('It picks none of your choices.')
  const owed = ask ? ops.owed(m.sender, ask.rootId) : null
  if (owed) facts.push(`You still owe ${partyText(m.sender, ops)} the answer to ${owed.id} ${quotedFirstLine(owed)}.`)
  return facts.length ? facts.join(' ') : null
}

function age(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000))
  if (s < 90) return `${s}s`
  if (s < 90 * 60) return `${Math.round(s / 60)}m`
  if (s < 36 * 3600) return `${Math.round(s / 3600)}h`
  return `${Math.round(s / 86400)}d`
}
