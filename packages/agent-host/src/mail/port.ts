import type { MailRow } from '../dev-services/store/mailbox.js'
import type { Handled, MailItem, MailRead, MailView } from './mailbox.js'

/* The mailbox port (design §10): local-mail.ts and remote-mail.ts implement it; a refusal is `MailRefused` with facts the MCP module words */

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
  unread(caller: string, fits: (items: readonly MailItem[]) => boolean): Promise<{ items: MailItem[]; more: number }>
  find(caller: string, q: MailFindQuery): Promise<MailItem[]>
}

/**
 * Where a new mail and a reply are written, the one difference between the implementations (`to`: an address the port resolved);
 * the caller's copy of mail that crossed is kept here, so the rest is the local one's
 */
export type MailImpl = {
  send(caller: string, mail: { to: string; via?: string; text: string; needsReply: boolean; choices?: readonly string[] }): Promise<{ id: string; to: string }>
  reply: MailPort['reply']
}
