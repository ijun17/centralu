import type { MailLater } from '@cc/protocol'
import type { Mailbox } from './mailbox.js'
import type { ReplyKind } from './port.js'

const wireKind = (p: { ends?: boolean | undefined; needsReply?: boolean | undefined }): ReplyKind => (p.ends ? 'answer' : p.needsReply ? 'ask' : 'note')

export const endedOf = (r: { ended?: boolean | undefined }): { ended?: boolean } => (r.ended === undefined ? {} : { ended: r.ended })

export function writeReply(
  mailbox: Pick<Mailbox, 'reply'>,
  from: string,
  p: { text: string; replyTo: string; needsReply?: boolean | undefined; ends?: boolean | undefined; choices?: string[] | undefined; choice?: number | undefined; id?: string | undefined; later?: MailLater | undefined },
): { id: string; to: string; ended: boolean } {
  const kind = wireKind(p)
  const r = mailbox.reply(from, {
    mailId: p.replyTo, kind, text: p.text, ...(p.choice ? { choice: p.choice } : {}), ...(kind === 'ask' && p.choices ? { choices: p.choices } : {}), ...(p.id ? { id: p.id } : {}), ...(kind === 'note' && p.later ? { laterMark: p.later } : {}),
  })
  return { id: r.message.id, to: r.to, ended: r.ended !== null }
}
