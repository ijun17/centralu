import type { MailRow } from '../dev-services/store/mailbox.js'
import type { Handled, MailItem, MailRead, MailView } from './mailbox.js'

/*
 * The mailbox as the MCP module calls it (design §10): an interface only. Its two implementations are local-mail.ts (this
 * computer's mailbox) and remote-mail.ts (a linked computer's, through mail/across*), made one port by mail-ports.ts; a refusal is
 * thrown as `MailRefused` with its facts, which the MCP module words.
 */

/**
 * Who a new mail goes to: a role, a session the caller named by an id it resolved, or `shownId`: a `<computer>.<id>` this computer's
 * sessions do not list, which only a linked computer can resolve (a hub's session, as its machine shows it; design §0C)
 */
export type MailTo = 'person' | 'assistant' | 'parent' | { sessionId: string } | { shownId: string }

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

/**
 * What differs between the two implementations: where a new mail and a reply are written. `to` is an address the port resolved
 * (`parent` on the remote one: a session a hub started here, whose parent only that hub knows). The caller's copy of mail that
 * crossed is kept in this computer's mailbox, so the rest (view, handled, read, unread, find) is the local one's
 */
export type MailImpl = {
  send(caller: string, mail: { to: string; via?: string; text: string; needsReply: boolean; choices?: readonly string[] }): Promise<{ id: string; to: string }>
  reply: MailPort['reply']
}
