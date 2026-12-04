import type { MailRow } from '../dev-services/store/mailbox.js'
import type { Handled, MailItem, MailRead, MailView } from './mailbox.js'

/*
 * The mailbox as the MCP module calls it (design §10): an interface only. The local implementation is local-mail.ts; a refusal
 * is thrown as `MailRefused` with its facts, which the MCP module words.
 */

/** Who a new mail goes to: a role, or a session the caller named by an id it resolved */
export type MailTo = 'person' | 'assistant' | 'parent' | { sessionId: string }

export type MailFindQuery = { words?: readonly string[]; since?: number; unanswered?: 'by me' | 'by them'; sessionId?: string }

/** Every call is for `caller`, a session id: what it sent, was sent and may read */
export type MailPort = {
  /** How the caller names parties, for the words given to it */
  view(caller: string): MailView
  /** `to`: the address it went to */
  send(caller: string, mail: { to: MailTo; text: string; needsReply: boolean; choices?: readonly string[] }): Promise<{ id: string; to: string }>
  reply(caller: string, mail: { mailId: string; text: string; choice?: number }): Promise<{ id: string; to: string; answers: MailRow }>
  handled(caller: string, mailId: string): Promise<Handled>
  read(caller: string, mailId: string): Promise<MailRead>
  /** `fits`: whether these items, as the caller's tool words them, fit one read */
  unread(caller: string, fits: (items: readonly MailItem[]) => boolean): Promise<{ items: MailItem[]; more: number }>
  find(caller: string, q: MailFindQuery): Promise<MailItem[]>
}
