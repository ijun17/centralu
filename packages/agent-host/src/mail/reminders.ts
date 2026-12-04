import type { MailboxRecords } from '../dev-services/store/mailbox.js'
import type { ReceiverState } from './delivery.js'
import type { Mailbox } from './mailbox.js'

/*
 * The unanswered reminder (#2633, docs/agent-host/tool-profiles.md "Mail"): a session that rests with mail it must answer is reminded
 * 5 minutes after it came to rest, again 20 minutes after the turn that reminder woke ended, and 20 minutes after that the mail is marked
 * handled for it and its sender told. One reminder names every mail it waits to answer. A mail its reader has asked about since, and
 * waits on the answer to, is left out (the cycle rule, `Mailbox.unanswered`). The person and apps are never reminded.
 */

export const REMINDER_MS = { first: 5 * 60_000, again: 20 * 60_000, last: 20 * 60_000 }

/** A session as the reminder reads it now: whether it takes a turn of its own, and since when it has been at rest */
export type RestFacts = {
  receiver: ReceiverState
  /** In error, or its last turn was cut (a host that quit, a lost process): woken by nothing but the person */
  error: boolean
  /** Its own background work runs (or is not known yet): it is not done with its turn's work */
  working: boolean
}

export class MailReminders {
  /** When each session last came to rest, as this host saw it: a host that starts counts its sessions at rest from then */
  private readonly restedAt = new Map<string, number>()
  private readonly startedAt: number
  private readonly now: () => number

  constructor(
    private readonly mailbox: Mailbox,
    private readonly records: MailboxRecords,
    private readonly host: {
      /** The facts of a session of this host by its address; null for any other address */
      rest(address: string): RestFacts | null
      /** Gives the reminder's words to the session as an input of its own; false when it could not */
      remind(address: string, text: string): Promise<boolean>
      now?: () => number
    },
  ) {
    this.now = host.now ?? Date.now
    this.startedAt = this.now()
  }

  /** A turn of the session's ended: its rest starts now */
  rested(address: string): void {
    this.restedAt.set(address, this.now())
  }

  sweep(): void {
    const now = this.now()
    for (const address of this.records.awaitingRecipients()) {
      const f = this.host.rest(address)
      if (!f || f.receiver.kind !== 'ready' || f.receiver.joins || f.error || f.working) continue
      const restSince = this.restedAt.get(address) ?? this.startedAt
      const rows = this.mailbox.unanswered(address)
      // After two reminders: handled for it, and its sender told
      const spent = rows.filter(({ row }) => row.reminded >= 2 && now - restSince >= REMINDER_MS.last)
      for (const { row } of spent) this.mailbox.handledAfterReminders(address, row)
      const left = rows.filter(({ row }) => row.reminded < 2)
      const due = left.some(({ row }) => now - restSince >= (row.reminded === 0 ? REMINDER_MS.first : REMINDER_MS.again))
      if (!due) continue
      const text = this.mailbox.remind(address, left)
      // Its turn's end starts the next wait; one that could not go is tried at the next sweep, the count kept
      this.restedAt.set(address, now)
      void this.host.remind(address, text)
    }
  }
}
