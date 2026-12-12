import { plainLine, type MailItem as WindowMail, type MailOpened, type MailParty, type NormalizedEvent } from '@cc/protocol'
import type { MailStore, MailRow, RecipientRow } from '../dev-services/store/mailbox.js'
import { rpcError } from '../kernel/rpc-error.js'
import { PERSON, parseAddress } from '../kernel/address.js'
import type { MailReach } from './reach.js'
import type { Mailbox } from './mailbox.js'
import type { MailChange } from './mail-changes.js'
import type { MailAcross } from './across.js'
import { MailRefused, type Refusal } from './port.js'
import { owes } from './answers.js'

/** What the person's side needs to know of a session to name it: nothing the mailbox keeps */
export type PersonHost = {
  session(sessionId: string): { name: string; state: string | null } | undefined
  /** Mail across linked machines: the person's reply to a session on another computer that wrote to them goes there (#1987) */
  across?: Pick<MailAcross, 'foreign' | 'sendFrom'>
}

/**
 * `PersonHost.session` over this host's sessions (`local`), and a linked machine's session that wrote to the person (#1987): by the name it was
 * last heard by, with its state as this hub's mirror of that machine last had it (none when the mirror has no row for it)
 */
export function personSessions(
  local: (sessionId: string) => { name: string; state: string } | undefined,
  mail: { mailbox: Pick<Mailbox, 'sessionAddress'>; reach: Pick<MailReach, 'elsewhere' | 'labelOf'>; across: Pick<MailAcross, 'foreignState'> },
): PersonHost['session'] {
  return (id) => {
    const here = local(id)
    if (here) return here
    const address = mail.mailbox.sessionAddress(id)
    return mail.reach.elsewhere(address) ? { name: mail.reach.labelOf(address), state: mail.across.foreignState(address) ?? null } : undefined
  }
}

/** How many mails one page of the Inbox's "All mail" holds; `older` says there are more */
const FEED_PAGE = 50
const PREVIEW_CHARS = 140

/**
 * The person's side of the mailbox (design §8, docs/plans/mailbox.md §12.3 B): one mail at a time. What waits on the person is mail to them
 * that needs their reply; everything else is listed by time. Opening a mail shows the one it answers and its replies, followed through reply
 * links when it is read, as an agent's `read` does. The person replies or marks one mail Done; their words are theirs by who is asking (§7.1).
 *
 * Parties come back as Centralu names them (the session's name in the sidebar, an app's id), never as a name they gave themselves.
 */
export class MailPerson {
  constructor(
    private readonly mailbox: Pick<Mailbox, 'reply' | 'replyOf' | 'handled' | 'announce' | 'texts' | 'reads'>,
    private readonly records: MailStore,
    private readonly host: PersonHost,
  ) {}

  /**
   * "Waiting on you" (mail to the person that needs their reply) and one page of every mail to or from them, both newest first. A row an earlier
   * build kept from them or they dismissed is left out here as in the unread count and the notification (`hiddenFromPerson`)
   */
  inbox(before?: string): { waiting: WindowMail[]; feed: WindowMail[]; older: boolean } {
    const page = this.records.messages.feedOf(PERSON, { ...(before !== undefined ? { before } : {}), limit: FEED_PAGE + 1 })
    const shown = (m: MailRow) => this.shown(m)
    return {
      waiting: this.records.messages.search({ unansweredBy: PERSON }).filter(shown).map((m) => this.item(m)),
      feed: page.slice(0, FEED_PAGE).filter(shown).map((m) => this.item(m)),
      older: page.length > FEED_PAGE,
    }
  }

  /**
   * A mail with the one it answers, its replies and its whole reply chain (#2817; the person reads every mail). Opening it reads the chain: the
   * person's rows of every mail in it are read, and every window hears it
   */
  read(id: string): MailOpened {
    const m = this.records.messages.message(id.trim())
    if (!m) throw this.refused({ why: 'unknown_message', mailId: id })
    const answered = m.replyTo === null ? undefined : this.records.messages.message(m.replyTo)
    const chain = this.records.messages.chainOf(m.rootId).filter((c) => c.id === m.id || this.shown(c))
    this.readBy(...chain.map((c) => c.id))
    return {
      mail: this.item(m),
      answers: answered ? this.item(answered) : null,
      replies: this.records.messages.repliesTo(m.id).map((r) => this.item(r)),
      chain: chain.map((c) => this.item(c)),
    }
  }

  /**
   * The person's reply to mail `id`, in words or by one of its choices: it goes to the other side, and takes the mail's mark off (design §5.1). A
   * session on another computer that wrote to them is answered there, and this computer keeps its copy (#1987); nothing is written when it is refused
   */
  async answer(id: string, text: string, choice?: number): Promise<{ id: string }> {
    const m = this.records.messages.message(id.trim())
    if (!m) throw this.refused({ why: 'unknown_message', mailId: id })
    const other = m.sender === PERSON ? this.records.messages.recipients(m.id)[0]?.recipient : m.sender
    // Rule 8 (docs/plans/mail-kinds.md §2.2): the person needs no kind; what they owe is answered, anything else is a note
    const owed = m.needsReply && owes(this.records.messages.recipient(m.id, PERSON))
    // Choice 0, which the window's reply mode sends with the person's words on mail with choices (ui replyMode.ts), is an answer in words (docs/plans/mail-kinds.md §5)
    const input = { mailId: m.id, kind: owed ? ('answer' as const) : ('note' as const), text, ...(choice ? { choice } : {}) }
    const across = this.host.across
    if (other !== undefined && across?.foreign(other)) {
      // Its kind and words as a reply here has them (`replyOf`): a pick alone crosses with the choice's words
      const said = this.worded(() => this.mailbox.replyOf(PERSON, input))
      const r = await across.sendFrom(PERSON, { to: other, text: said.text, ...said.wire })
      if (!r.ok) throw this.refused({ why: 'across', to: other, said: r.said })
      this.readBy(m.id)
      return { id: r.messageId }
    }
    const sent = this.worded(() => this.mailbox.reply(PERSON, input)).message.id
    this.readBy(m.id)
    return { id: sent }
  }

  /** Done on one mail (design §8): handled, its mark down without a reply; the session that asked is told (§5.4) */
  done(id: string): void {
    const m = this.worded(() => this.mailbox.handled(PERSON, id)).mail
    this.readBy(m.id)
  }

  /** The person read these mails, or acted on one: their rows of them are read, and every window hears it once */
  private readBy(...ids: string[]): void {
    const unread = ids.filter((id) => this.records.messages.recipient(id, PERSON)?.readAt === null)
    if (unread.length > 0 && this.records.delivery.markRead(PERSON, unread, Date.now()) > 0) this.mailbox.announce()
  }

  /** A mail the person's lists show: none of their rows kept from them (`hiddenFromPerson`) */
  private shown(m: MailRow): boolean {
    const row = this.records.messages.recipient(m.id, PERSON)
    return !row || !hiddenFromPerson(row)
  }

  /** A refusal of the mailbox's, as the window shows it: the sentence the agent's tool says for it (owner 12-05: one sentence for both) */
  private worded<T>(fn: () => T): T {
    try {
      return fn()
    } catch (e) {
      if (e instanceof MailRefused) throw this.refused(e.refusal)
      throw e
    }
  }

  private refused(r: Refusal): Error {
    return rpcError(this.mailbox.texts.refused(r, this.mailbox.reads.view(PERSON)), 'refused', { retryable: false, data: { reason: r.why } })
  }

  /** The windows' `mail_changed` for a change to the mail (main.ts): a new mail the person can read also names itself, for the OS notification (#1630) */
  changeEvent(c: MailChange): Extract<NormalizedEvent, { type: 'mail_changed' }> {
    const toPerson = c.recipients.includes(PERSON)
    const arrived = c.arrived && toPerson ? this.arrival(c.messageId) : undefined
    return { type: 'mail_changed', toPerson, ...(arrived ? { arrived } : {}) }
  }

  /** A new mail as the person's notification names it (`mail_changed.arrived`): one they can read, not their own */
  private arrival(messageId: string): { messageId: string; from: MailParty; needsReply: boolean; preview: string } | undefined {
    const m = this.records.messages.message(messageId)
    const row = this.records.messages.recipient(messageId, PERSON)
    if (!m || !row || m.sender === PERSON || hiddenFromPerson(row) || row.held !== null) return undefined
    return { messageId, from: this.party(m.sender), needsReply: m.needsReply, preview: plainLine(m.body, PREVIEW_CHARS) }
  }

  /** One mail as the window reads it: its marks are the mail's own (design §8) */
  private item(m: MailRow): WindowMail {
    const rows = this.records.messages.recipients(m.id)
    const mine = rows.find((r) => r.recipient === PERSON)
    return {
      id: m.id,
      sender: this.party(m.sender),
      to: this.party(rows[0]?.recipient ?? PERSON),
      body: m.body,
      ...(m.choices ? { choices: m.choices } : {}),
      replyTo: m.replyTo,
      choice: m.facts.choice ?? null,
      createdAt: m.createdAt,
      unread: mine !== undefined && mine.readAt === null,
      needsReply: m.needsReply && rows.some(owes),
      answered: rows.some((r) => r.answerId !== null),
      rootId: m.rootId,
      // What opening it shows (`read`): a mail kept from the person is not counted
      chainSize: this.records.messages.chainOf(m.rootId).filter((c) => c.id === m.id || this.shown(c)).length,
    }
  }

  private party(address: string): MailParty {
    const p = parseAddress(address)
    if (p?.kind === 'session') {
      const s = this.host.session(p.sessionId)
      return { address, kind: 'session', sessionId: p.sessionId, name: s?.name ?? null, state: s?.state ?? null }
    }
    if (p?.kind === 'app') return { address, kind: 'app', sessionId: null, name: p.appId, state: null }
    return { address, kind: p?.kind ?? 'unknown', sessionId: null, name: null, state: null }
  }
}

/** A row to the person kept from them: held out (§5.5) or dismissed. A withdrawn one stays: withdrawing takes only its needs-reply mark down (design §5.4) */
function hiddenFromPerson(r: RecipientRow): boolean {
  return r.held === 'policy' || r.held === 'loop' || r.held === 'dismissed'
}
