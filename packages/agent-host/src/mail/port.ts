import type { MailChoices } from '@cc/protocol'
import type { MailRow, RecipientRow } from '../dev-services/store/mailbox.js'
import type { AcrossFact } from '../kernel/across-fact.js'
import type { MailAcross } from './across.js'
import type { MailNotAtRest } from './delivery.js'
import type { mailLine } from './frame.js'
import type { hostMail, mailReverse, mailSessionsOf } from './host-mail.js'
import type { isHubSender } from './hub-sender.js'
import type { takeInput } from './mail-accept.js'
import type { mailPeers } from './mail-peers.js'
import type { MailSessionsHost, MailSessionsView } from './mail-sessions.js'
import type { mailSwitchRollbackText, rollbackCrossesMailSwitch } from './mail-switch.js'
import type { MailPerson, personSessions } from './person.js'
import type { bodyRefusal } from './rules.js'

/* The mailbox port (design §10): local-mail.ts and remote-mail.ts implement it; a refusal is `MailRefused` with facts the MCP module words */

/** How a reader names parties: its address, each party's name and the id it writes it with (null for the person), and the mail a reply answers (W8 quotes its first line) */
export type MailView = { me: string; party(address: string): { name: string; id: string } | null; message(id: string): MailRow | null }

/** Why a call was refused, as facts: the MCP module says each in its words */
export type Refusal =
  | { why: 'unknown_message'; mailId: string }
  | { why: 'not_yours'; mailId: string }
  | { why: 'notice'; mailId: string }
  | { why: 'choice_needed'; mailId: string; choices: MailChoices; given?: number }
  | { why: 'no_choices'; mailId: string }
  | { why: 'choice_zero_text' }
  | { why: 'too_long'; limit: number }
  | { why: 'untrusted'; to: string; projectName: string }
  | { why: 'cannot_write'; to: string; reason: 'gone' | 'not_allowed' | 'elsewhere' | 'bad_address' }
  | { why: 'assistant_mail' }
  /** `app`: the id of the app that started the caller, which takes no new mail (W22) */
  | { why: 'no_parent'; app: string | null }
  /** A send to another computer that did not go (`to`: the address it was for) */
  | { why: 'across'; to: string; said: AcrossFact }
  /** A `<computer>.<id>` that names no computer linked to this one */
  | { why: 'unknown_session'; word: string }

export class MailRefused extends Error {
  constructor(readonly refusal: Refusal) {
    super(`mail refused: ${refusal.why}`)
    this.name = 'MailRefused'
  }
}

/** A mail as a reader sees it: the reader's own row when it was sent it */
export type ReaderMail = { message: MailRow; row: RecipientRow | null; to: readonly RecipientRow[] }
/** `read` with a mail id: the mail, the one it answers, and its replies, oldest first (design §3 read) */
export type MailRead = { mail: ReaderMail; answers: ReaderMail | null; replies: ReaderMail[] }
/** `handled`: on mail sent to the caller, `done`; on its own, `withdrawn` (the recipients still owing a reply); `already` when nothing was open */
export type Handled = { how: 'done'; mail: MailRow } | { how: 'withdrawn'; mail: MailRow; from: string[] } | { how: 'already'; mail: MailRow }
/** Who a new mail goes to; `shownId`: a `<computer>.<id>` only a linked computer resolves (a hub's session as its machine shows it, §0C) */
export type MailTo = 'person' | 'assistant' | 'parent' | { sessionId: string } | { shownId: string }

export type MailFindQuery = { words?: readonly string[]; since?: number; unanswered?: 'by me' | 'by them'; sessionId?: string }

/** Every call is for `caller`, a session id: what it sent, was sent and may read */
export type MailPort = {
  view(caller: string): MailView
  /** `to`: the address it went to */
  send(caller: string, mail: { to: MailTo; text: string; needsReply: boolean; choices?: readonly string[] }): Promise<{ id: string; to: string }>
  reply(caller: string, mail: { mailId: string; text: string; choice?: number }): Promise<{ id: string; to: string; answers: MailRow }>
  handled(caller: string, mailId: string): Promise<Handled>
  read(caller: string, mailId: string): Promise<MailRead>
  /** `fits`: whether these items, as the caller's tool words them, fit one read */
  unread(caller: string, fits: (items: readonly ReaderMail[]) => boolean): Promise<{ items: ReaderMail[]; more: number }>
  find(caller: string, q: MailFindQuery): Promise<ReaderMail[]>
}

/**
 * Where a new mail and a reply are written, the one difference between the implementations (`to`: an address the port resolved);
 * the caller's copy of mail that crossed is kept here, so the rest is the local one's
 */
export type MailImpl = {
  send(caller: string, mail: { to: string; via?: string; text: string; needsReply: boolean; choices?: readonly string[] }): Promise<{ id: string; to: string }>
  reply: MailPort['reply']
}

export type { LinkedMail } from './across-core.js'
export type { MailDeliveryOptions, MailInput } from './delivery.js'
export type { HandedOverMessage } from './handoff.js'
export type { HostMail } from './host-mail.js'
export type { Mailbox } from './mailbox.js'
export type { AppMail } from './mail-reads.js'
export type { MailHooks, MailSessionTexts } from './mail-sessions.js'
export type { MailTexts, StopReason } from './mail-texts.js'
export type { MailAcross, MailNotAtRest, MailPerson, MailSessionsHost, MailSessionsView }

/** What `wire()` is handed: the manager, as the mailbox's view of the sessions reaches it */
export type MailDeps = { readonly host: MailSessionsHost }

/**
 * The mail as the host takes it (docs/architecture.md §2), built once by `wire()`: the mailbox's view of the sessions, what the
 * assembly builds the host's mail with, and the rules and steps of mail the sessions and the tools apply
 */
export type SessionMail = {
  readonly view: MailSessionsView
  readonly hostMail: typeof hostMail
  readonly mailSessionsOf: typeof mailSessionsOf
  readonly mailReverse: typeof mailReverse
  readonly mailPeers: typeof mailPeers
  readonly MailPerson: typeof MailPerson
  readonly personSessions: typeof personSessions
  readonly MailNotAtRest: typeof MailNotAtRest
  readonly takeInput: typeof takeInput
  readonly mailLine: typeof mailLine
  readonly isHubSender: typeof isHubSender
  readonly bodyRefusal: typeof bodyRefusal
  readonly rollbackCrossesMailSwitch: typeof rollbackCrossesMailSwitch
  readonly mailSwitchRollbackText: typeof mailSwitchRollbackText
}
