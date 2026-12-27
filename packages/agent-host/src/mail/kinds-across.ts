import type { MailLater } from '@cc/protocol'
import type { MailStore } from '../dev-services/store/mailbox.js'
import type { Mailbox } from './mailbox.js'
import type { ReplyKind } from './port.js'

export function wireKind(records: Pick<MailStore, 'messages'>, from: string, p: { replyTo: string; ends?: boolean | undefined; needsReply?: boolean | undefined }): ReplyKind {
  if (p.ends) return 'answer'
  if (p.ends === undefined) {
    const named = records.messages.message(p.replyTo)
    if (named?.needsReply && records.messages.recipient(named.id, from)) return 'answer'
  }
  return p.needsReply ? 'ask' : 'note'
}

export const endedOf = (r: { ended?: boolean | undefined }): { ended?: boolean } => (r.ended === undefined ? {} : { ended: r.ended })

export function writeReply(
  d: { mailbox: Pick<Mailbox, 'reply'>; records: Pick<MailStore, 'messages'> },
  from: string,
  p: { text: string; replyTo: string; needsReply?: boolean | undefined; ends?: boolean | undefined; choices?: string[] | undefined; choice?: number | undefined; id?: string | undefined; later?: MailLater | undefined },
): { id: string; to: string; ended: boolean } {
  const kind = wireKind(d.records, from, p)
  const r = d.mailbox.reply(from, {
    mailId: p.replyTo, kind, text: p.text, ...(p.choice ? { choice: p.choice } : {}), ...(kind === 'ask' && p.choices ? { choices: p.choices } : {}), ...(p.id ? { id: p.id } : {}), ...(kind === 'note' && p.later ? { laterMark: p.later } : {}),
  })
  return { id: r.message.id, to: r.to, ended: r.ended !== null }
}
