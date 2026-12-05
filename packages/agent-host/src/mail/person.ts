import { plainLine, type MailItem as WindowMail, type MailOpened, type MailParty, type MailTaskRow, type NormalizedEvent } from '@cc/protocol'
import type { MailboxRecords, MailRow, RecipientRow } from '../dev-services/store/mailbox.js'
import { rpcError } from '../rpc-error.js'
import { PERSON, parseAddress } from './address.js'
import type { MailReach } from './reach.js'
import { SUBJECT_CHARS, type Mailbox } from './mailbox.js'
import type { MailChange } from './mail-changes.js'
import type { MailAcross } from './across.js'
import { MailRefused, type Refusal } from './port.js'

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

/** How many mails one page of the Inbox's "Everything" holds; `older` says there are more */
const FEED_PAGE = 50
/** How many of the newest messages that wait for a reply the Inbox's Tasks reads: one row for each of their recipients */
const TASK_SCAN = 200
/** Open rows Tasks lists at most, whatever their age (a message's rows all or none): a ceiling far above real use, so one listing stays bounded */
const TASK_OPEN = 2000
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
    private readonly mailbox: Pick<Mailbox, 'reply' | 'handled' | 'announce' | 'texts' | 'reads'>,
    private readonly records: MailboxRecords,
    private readonly host: PersonHost,
  ) {}

  /**
   * "Waiting on you" (mail to the person that needs their reply) and one page of every mail to or from them, both newest first. A row an earlier
   * build kept from them or they dismissed is left out here as in Tasks, the unread count and the notification (`hiddenFromPerson`)
   */
  inbox(before?: string): { waiting: WindowMail[]; feed: WindowMail[]; older: boolean } {
    const page = this.records.feedOf(PERSON, { ...(before !== undefined ? { before } : {}), limit: FEED_PAGE + 1 })
    const shown = (m: MailRow) => {
      const row = this.records.recipient(m.id, PERSON)
      return !row || !hiddenFromPerson(row)
    }
    return {
      waiting: this.records.search({ unansweredBy: PERSON }).filter(shown).map((m) => this.item(m)),
      feed: page.slice(0, FEED_PAGE).filter(shown).map((m) => this.item(m)),
      older: page.length > FEED_PAGE,
    }
  }

  /** A mail with the one it answers and its replies (the person reads every mail); the person's own row of it is read, and every window hears it */
  read(id: string): MailOpened {
    const m = this.records.message(id.trim())
    if (!m) throw this.refused({ why: 'unknown_message', mailId: id })
    const answered = m.replyTo === null ? undefined : this.records.message(m.replyTo)
    this.readBy(m.id)
    return { mail: this.item(m), answers: answered ? this.item(answered) : null, replies: this.records.repliesTo(m.id).map((r) => this.item(r)) }
  }

  /**
   * The person's reply to mail `id`, in words or by one of its choices: it goes to the other side, and takes the mail's mark off (design §5.1). A
   * session on another computer that wrote to them is answered there, and this computer keeps its copy (#1987); nothing is written when it is refused
   */
  async answer(id: string, text: string, choice?: number): Promise<{ id: string }> {
    const m = this.records.message(id.trim())
    if (!m) throw this.refused({ why: 'unknown_message', mailId: id })
    const other = m.sender === PERSON ? this.records.recipients(m.id)[0]?.recipient : m.sender
    const across = this.host.across
    if (other !== undefined && across?.foreign(other)) {
      const r = await across.sendFrom(PERSON, { to: other, text, needsReply: false, replyTo: m.id, ...(choice !== undefined ? { choice } : {}) })
      if (!r.ok) throw this.refused({ why: 'across', to: other, said: r.said })
      this.readBy(m.id)
      return { id: r.messageId }
    }
    const sent = this.worded(() => this.mailbox.reply(PERSON, { mailId: m.id, text, ...(choice !== undefined ? { choice } : {}) })).message.id
    this.readBy(m.id)
    return { id: sent }
  }

  /** Done on one mail (design §8): handled, its mark down without a reply; the session that asked is told (§5.4) */
  done(id: string): void {
    const m = this.worded(() => this.mailbox.handled(PERSON, id)).mail
    this.readBy(m.id)
  }

  /** The person read mail `id`, or acted on it: their row of it is read, and every window hears it */
  private readBy(id: string): void {
    if (this.records.recipient(id, PERSON)?.readAt === null && this.records.markRead(PERSON, [id], Date.now()) > 0) this.mailbox.announce()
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

  /**
   * The work on this host as the Inbox's Tasks lists it (#1577): every message still waiting for a reply and the newest of the rest, whoever sent
   * them, one row for each recipient. A row to the person that is kept from them is left out, as the rest of their window leaves it out, and so is one
   * the person dismissed: it goes nowhere
   */
  tasks(): { tasks: MailTaskRow[]; capped: number | null } {
    const tasks = this.records.newestWork(TASK_SCAN, TASK_OPEN).flatMap((m) =>
      this.records.recipients(m.id).flatMap((r) => {
        if ((r.recipient === PERSON && hiddenFromPerson(r)) || r.held === 'dismissed') return []
        const { state, outcome } = taskState(m, r, this.here(r.recipient))
        return [
          {
            id: m.id,
            subject: subjectLine(m),
            kind: typeof m.facts.legacyKind === 'string' ? m.facts.legacyKind : m.kind === 'task' ? 'assign' : 'question',
            owner: this.party(m.sender),
            assignee: this.party(r.recipient),
            state,
            outcome,
            createdAt: m.createdAt,
            updatedAt: r.settledAt ?? m.createdAt,
          },
        ]
      }),
    )
    // More open rows than are listed: the window says how many open ones it shows, counted as it counts its rows
    const open = this.records.openWorkRows(TASK_OPEN)
    return { tasks, capped: open.total > open.listed ? open.listed : null }
  }

  /** Whether mail to `address` can still reach it: a session this host keeps (trashed or deleted ones are gone), or any other party */
  private here(address: string): boolean {
    const party = parseAddress(address)
    return party?.kind !== 'session' || this.host.session(party.sessionId) !== undefined
  }

  /** The windows' `mail_changed` for a change to the mail (main.ts): a new mail the person can read also names itself, for the OS notification (#1630) */
  changeEvent(c: MailChange): Extract<NormalizedEvent, { type: 'mail_changed' }> {
    const toPerson = c.recipients.includes(PERSON)
    const arrived = c.arrived && toPerson ? this.arrival(c.messageId) : undefined
    return { type: 'mail_changed', toPerson, ...(arrived ? { arrived } : {}) }
  }

  /** A new mail as the person's notification names it (`mail_changed.arrived`): one they can read, not their own */
  private arrival(messageId: string): { messageId: string; from: MailParty; needsReply: boolean; preview: string } | undefined {
    const m = this.records.message(messageId)
    const row = this.records.recipient(messageId, PERSON)
    if (!m || !row || m.sender === PERSON || hiddenFromPerson(row) || row.held !== null) return undefined
    return { messageId, from: this.party(m.sender), needsReply: m.needsReply, preview: plainLine(m.body, PREVIEW_CHARS) }
  }

  /** One mail as the window reads it: its marks are the mail's own (design §8) */
  private item(m: MailRow): WindowMail {
    const rows = this.records.recipients(m.id)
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
      needsReply: m.needsReply && rows.some(owesReply),
      answered: rows.some((r) => r.answerId !== null),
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

/**
 * A task's subject: the one its sender gave (#2229), else its first words, or for work a script started, whose words are not the person's, that
 * script's (#1468)
 */
function subjectLine(m: Pick<MailRow, 'body' | 'facts' | 'subject'>): string {
  const script = m.facts.fromScript?.credential
  return plainLine(m.subject ?? (script === undefined ? m.body : `The script "${script}": ${m.body}`), SUBJECT_CHARS)
}

/** A row whose reply is still owed: neither answered nor settled (a row an older build settled `legacy` is settled by its recipient's act, §6.3) */
function owesReply(r: RecipientRow): boolean {
  return r.answerId === null && (r.settled === null || r.settled === 'legacy')
}

/**
 * One recipient's part in a message that waits for a reply, as the Inbox's Tasks words it (#1577), the host's one rule for it. Done: settled, with
 * how; a row to the person an older build settled without an answer is still owed to them, and any other such row is done. Held: an earlier build
 * held it. Released: nobody is on it, as a stop let it go or its session is gone. Running: an earlier build's task the session still has. Open: the
 * rest. What is not done here is what the store's `OPEN_ROW` counts for the cap (mailbox.ts): change one with the other, as the parity test in
 * person.test.ts checks
 */
function taskState(m: MailRow, r: RecipientRow, here: boolean): { state: string; outcome: string | null } {
  const owedPerson = r.recipient === PERSON && r.settled === 'legacy' && r.answerId === null
  // `legacy` is no word of the window's: an older build settled the row, which is done
  if (r.settled !== null && !owedPerson) return { state: 'done', outcome: r.settled === 'legacy' ? 'done' : r.settled }
  if (r.held === 'uncertain' || r.held === 'failed' || r.held === 'loop' || r.held === 'policy') return { state: 'held', outcome: null }
  if (r.releasedAt !== null || !here) return { state: 'released', outcome: null }
  return { state: m.kind === 'task' && parseAddress(r.recipient)?.kind === 'session' ? 'running' : 'open', outcome: null }
}

/** A row to the person kept from them: held out (§5.5) or dismissed. A withdrawn one stays: withdrawing takes only its needs-reply mark down (design §5.4) */
function hiddenFromPerson(r: RecipientRow): boolean {
  return r.held === 'policy' || r.held === 'loop' || r.held === 'dismissed' || r.settled === 'gone'
}
