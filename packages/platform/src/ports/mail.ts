import type { MailItem, MailOpened, MailTaskRow, UnreachedMachine } from '@cc/protocol/client'

/** The person's side of the mailbox (design §8, docs/protocol.md §3, §5): one mail at a time */
export interface MailPort {
  /** "Waiting on you" and one page of every mail of the person's, before the mail `before` */
  inbox(before?: string): Promise<{ waiting: MailItem[]; feed: MailItem[]; older: boolean }>
  tasks(): Promise<{ tasks: MailTaskRow[]; capped: number | null; unreached: UnreachedMachine[] }>
  /** A mail with the one it answers and its replies; the person's row of it is read */
  read(id: string): Promise<MailOpened>
  /** The person's reply: words, or a choice by number with its words */
  answer(id: string, text: string, choice?: number): Promise<{ id: string }>
  /** Done: the mail's needs-reply mark comes down without a reply */
  done(id: string): Promise<void>
}
