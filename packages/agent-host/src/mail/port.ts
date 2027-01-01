import { closingFiles, displayName, type MailChoices, type MailLater, type Schedule } from '@cc/protocol'
import { isPerson } from '../kernel/address.js'
import type { MailRow, RecipientRow } from '../dev-services/store/mailbox.js'
import type { AcrossFact } from '../kernel/across-fact.js'
import type { MiniappRef } from '../miniapps/port.js'
import type { MailAcross } from './across.js'
import type { MailNotAtRest } from './delivery.js'
import type { mailLine } from './frame.js'
import type { takeInput } from './mail-accept.js'
import type { MailSessionsHost, MailSessionsView } from './mail-sessions.js'
import type { MailPerson } from './person.js'
import type { mailHost } from './host-runtime.js'
import type { bodyRefusal } from './rules.js'

export type MailView = {
  me: string
  starter: string | null
  party(address: string): { name: string; id: string } | null
  message(id: string): MailRow | null
  owed(other: string, rootId: string): MailRow | null
  later(askId: string, reader: string): LaterMark | null
}

export type Refusal =
  | { why: 'unknown_message'; mailId: string }
  | { why: 'later_note' }
  | { why: 'later_ask'; mailId: string }
  | { why: 'not_yours'; mailId: string }
  | { why: 'notice'; mailId: string }
  | { why: 'choice_needed'; mailId: string; choices: MailChoices; given?: number }
  | { why: 'no_choices'; mailId: string }
  | { why: 'choices_need_ask' }
  | { why: 'bad_choices' }
  | { why: 'choice_needs_answer' }
  | { why: 'no_text' }
  | { why: 'app_takes_answers' }
  | { why: 'too_long'; limit: number }
  | { why: 'untrusted'; to: string; projectName: string }
  | { why: 'signed_out'; to: string; tool: string }
  | { why: 'cannot_write'; to: string; reason: 'gone' | 'not_allowed' | 'elsewhere' | 'bad_address' }
  | { why: 'assistant_mail' }
  | { why: 'no_parent'; app: string | null }
  | { why: 'across'; to: string; said: AcrossFact }
  | { why: 'unknown_session'; word: string }
  | { why: 'bad_schedule'; fault: ScheduleFault; given: string; clock: string }

export type ScheduleFault = 'when' | 'time' | 'past' | 'repeat' | 'self_ask' | 'new_task' | 'target' | 'unknown'

export class MailRefused extends Error {
  constructor(readonly refusal: Refusal) {
    super(`mail refused: ${refusal.why}`)
    this.name = 'MailRefused'
  }
}

export type ReaderMail = { message: MailRow; row: RecipientRow | null; to: readonly RecipientRow[]; answer: boolean }
export type MailRead = { mail: ReaderMail; answers: ReaderMail | null; replies: ReaderMail[] }
export type Handled = { how: 'done'; mail: MailRow } | { how: 'withdrawn'; mail: MailRow; from: string[] } | { how: 'already'; mail: MailRow }
export type MailTo = 'person' | 'assistant' | 'parent' | { sessionId: string } | { shownId: string }

export type MailFindQuery = { words?: readonly string[]; since?: number; unanswered?: 'by me' | 'by them'; sessionId?: string }

export type ReplyKind = 'answer' | 'ask' | 'note'
export function mailKind(i: Pick<ReaderMail, 'message' | 'answer'>): ReplyKind {
  return i.message.needsReply ? 'ask' : i.answer ? 'answer' : 'note'
}

export function shownWords(m: Pick<MailRow, 'sender' | 'body' | 'facts'>): string {
  const { text, secrets } = isPerson(m.sender) ? closingFiles({ body: m.body, choice: m.facts.choice }) : { text: m.body, secrets: [] }
  return secrets.length === 0 ? m.body : text || `Secret ${secrets.map((s) => JSON.stringify(displayName(s.name))).join(', ')}`
}

export type LaterMark = MailLater
export type ReplyInput = { mailId: string; kind: ReplyKind; text?: string | undefined; choice?: number | undefined; choices?: readonly string[] | undefined; later?: number | undefined; laterMark?: LaterMark }
export type ReplyWire = { needsReply: boolean; replyTo: string; ends: boolean; choice?: number; choices?: string[] }
export type Ending = { ended: MailRow | null; withdrawn: MailRow[] }
export type Replied = { id: string; to: string; answers: MailRow; text: string; later?: LaterMark } & Ending
export type Owing = { owed: MailRow | null }

export type ScheduledCall = { miniapp: MiniappRef; tool: string; input?: Record<string, unknown> | undefined }
export type ScheduleTo = MailTo | 'self' | { project: string | null } | ScheduledCall
export type ScheduleWanted = { to: ScheduleTo; text: string; needsReply: boolean; choices?: readonly string[] | undefined; at?: string | undefined; every?: string | undefined }
export type AgentSchedules = {
  add(caller: string, wanted: ScheduleWanted): Schedule
  list(caller: string): Schedule[]
  remove(caller: string, id: string): Schedule
}

export type SendPort = {
  send(caller: string, mail: { to: MailTo; text: string; needsReply: boolean; choices?: readonly string[]; also?: (mailId: string | null) => void }): Promise<{ id: string; to: string } & Owing>
  reaches(caller: string, to: MailTo): string
  awayFrom(caller: string, to: MailTo): MailRefused | null
}

export type MailPort = Pick<SendPort, 'send'> & {
  view(caller: string): MailView
  schedules: AgentSchedules
  reply(caller: string, mail: ReplyInput): Promise<Replied & Owing>
  handled(caller: string, mailId: string): Promise<Handled>
  read(caller: string, mailId: string): Promise<MailRead>
  unread(caller: string, fits: (items: readonly ReaderMail[]) => boolean): Promise<{ items: ReaderMail[]; more: number }>
  find(caller: string, q: MailFindQuery): Promise<(() => ReaderMail)[]>
}

export type MailImpl = {
  send(caller: string, mail: { to: string; via?: string; text: string; needsReply: boolean; choices?: readonly string[]; also?: (mailId: string | null) => void }): Promise<{ id: string; to: string }>
  reply(caller: string, mail: ReplyInput): Promise<Replied>
}

export type { LinkedMail } from './across-core.js'
export type { MailDeliveryOptions, MailInput } from './delivery.js'
export type { HandedOverMessage } from './handoff.js'
export type { HostMail } from './host-mail.js'
export type { Mailbox } from './mailbox.js'
export type { AppMail } from './mail-reads.js'
export type { MailHooks, MailSessionTexts, MovedSchedule } from './mail-sessions.js'
export type { MailTexts, StopReason } from './mail-texts.js'
export type { SchedulesDoor } from './schedules-rpc.js'
export type { MailAcross, MailNotAtRest, MailPerson, MailSessionsHost, MailSessionsView }

export type MailDeps = { readonly host: MailSessionsHost }

export type SessionMail = {
  readonly view: MailSessionsView
  readonly MailNotAtRest: typeof MailNotAtRest
  readonly takeInput: typeof takeInput
  readonly mailLine: typeof mailLine
  readonly bodyRefusal: typeof bodyRefusal
  readonly host: typeof mailHost
}
