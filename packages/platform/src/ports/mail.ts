import type { MailItem, MailOpened } from '@cc/protocol/client'

export interface MailPort {
  inbox(before?: string): Promise<{ waiting: MailItem[]; feed: MailItem[]; older: boolean }>
  read(id: string): Promise<MailOpened>
  peek(id: string): Promise<{ mail: MailItem }>
  answer(id: string, text: string, choice?: number): Promise<{ id: string }>
  done(id: string): Promise<void>
}
