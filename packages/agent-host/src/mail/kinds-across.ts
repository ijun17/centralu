import type { MailStore } from '../dev-services/store/mailbox.js'
import type { Mailbox } from './mailbox.js'
import type { ReplyKind } from './port.js'

/* Mail kinds as they cross a link (docs/plans/mail-kinds.md §5, linked-mail.md §13): what goes to a peer, and the kind of what comes from one */

/**
 * What goes to a peer of a send's fields (docs/plans/mail-kinds.md §5): all of them to one that reads mail kinds. An answer in words to an
 * ask with choices carries `choice: 0` to every peer: an older machine refuses a missing choice, one that reads kinds takes 0 as words
 * (`writeReply`), and a hub that passes it on to another machine keeps no copy of the ask to tell (#2780). To an older peer an ask or a
 * note said in reply goes as a new mail headed `Re <id>:`, so it settles nothing there
 */
export type KindFields = { text: string; replyTo?: string | undefined; ends?: boolean | undefined; choice?: number | undefined }
export function forPeer(f: KindFields, kinds: boolean | undefined, hasChoices: (id: string) => boolean): { text: string; replyTo?: string; ends?: boolean; choice?: number } {
  const { text, replyTo, ends, choice } = f
  if (replyTo === undefined) return { text, ...(choice !== undefined ? { choice } : {}) }
  const picked = { text, ...(choice !== undefined ? { choice } : ends !== false && hasChoices(replyTo) ? { choice: 0 } : {}) }
  if (kinds) return { ...picked, replyTo, ...(ends !== undefined ? { ends } : {}) }
  if (ends === false) return { ...picked, text: `Re ${replyTo}: ${text}` }
  return { ...picked, replyTo }
}

/**
 * The kind of a reply that came across: `ends` says it; a peer that does not say `ends` meant a reply as every older one was, an answer to
 * the mail it names when that is an ask its sender was sent, and to nothing above it, so a reply to a note said under a task leaves the task waiting
 */
export function wireKind(records: Pick<MailStore, 'messages'>, from: string, p: { replyTo: string; ends?: boolean | undefined; needsReply?: boolean | undefined }): ReplyKind {
  if (p.ends) return 'answer'
  if (p.ends === undefined) {
    const named = records.messages.message(p.replyTo)
    if (named?.needsReply && records.messages.recipient(named.id, from)) return 'answer'
  }
  return p.needsReply ? 'ask' : 'note'
}

/** A result's `ended` as the other side said it, or none from a peer that says none */
export const endedOf = (r: { ended?: boolean | undefined }): { ended?: boolean } => (r.ended === undefined ? {} : { ended: r.ended })

/** A reply that came across, written here as its kind (`wireKind`); an older peer's choice 0 is words. `ended`: whether it ended an ask here */
export function writeReply(
  d: { mailbox: Pick<Mailbox, 'reply'>; records: Pick<MailStore, 'messages'> },
  from: string,
  p: { text: string; replyTo: string; needsReply?: boolean | undefined; ends?: boolean | undefined; choices?: string[] | undefined; choice?: number | undefined; id?: string | undefined },
): { id: string; ended: boolean } {
  const kind = wireKind(d.records, from, p)
  const r = d.mailbox.reply(from, {
    mailId: p.replyTo, kind, text: p.text, ...(p.choice ? { choice: p.choice } : {}), ...(kind === 'ask' && p.choices ? { choices: p.choices } : {}), ...(p.id ? { id: p.id } : {}),
  })
  return { id: r.message.id, ended: r.ended !== null }
}
