import type { MailStore } from '../dev-services/store/mailbox.js'
import type { ReceiverState } from './delivery.js'
import type { Mailbox } from './mailbox.js'

/*
 * The unanswered reminder (#2633, docs/plans/mail-kinds.md §3): a session that rests with an ask it must answer is reminded after 5 minutes of
 * rest in all, again after 20 more, and after 20 more the ask is marked handled for it and its sender told. One reminder names every ask it
 * owes that is not set aside (`OwedReplies.unanswered`). The person and apps are never reminded.
 */

export const REMINDER_MS = { first: 5 * 60_000, again: 20 * 60_000, last: 20 * 60_000 }

/**
 * A session as the reminder reads it now: whether it takes a turn of its own, and whether a stop holds it (`stoppedAt`). One in error owes
 * nothing to be reminded of: W19 marked the mail it owed handled when it stopped
 */
export type RestFacts = { receiver: ReceiverState }

export class MailReminders {
  /** When each session last came to rest, as this host saw it: a host that starts counts its sessions at rest from then */
  private readonly restedAt = new Map<string, number>()
  /**
   * Each session's rest in all since its last reminder, while it owes an ask not set aside (§3.1): in memory, so a host that starts again
   * loses only this, and a reminder may come up to one interval late
   */
  private readonly rest = new Map<string, number>()
  private readonly startedAt: number
  private lastSweep: number
  private readonly now: () => number

  constructor(
    private readonly mailbox: Mailbox,
    private readonly records: MailStore,
    private readonly host: {
      /** The facts of a session of this host by its address; null for any other address */
      rest(address: string): RestFacts | null
      /** Gives the reminder's words to the session as an input of its own; false when it could not */
      remind(address: string, text: string): Promise<boolean>
      /** Whether the person wrote to that session since `since` (`MessageRecords.personWroteSince`) */
      personWroteSince(address: string, since: number): boolean
      /** How often `sweep` runs: one sweep adds at most this much rest, so a machine's sleep counts as one sweep */
      sweepEveryMs: number
      now?: () => number
    },
  ) {
    this.now = host.now ?? Date.now
    this.startedAt = this.now()
    this.lastSweep = this.startedAt
  }

  /** A turn of the session's ended: its rest starts now */
  rested(address: string): void {
    this.restedAt.set(address, this.now())
  }

  sweep(): void {
    const now = this.now()
    const since = this.lastSweep
    this.lastSweep = now
    const owing = new Set(this.records.replies.awaitingRecipients())
    for (const address of this.rest.keys()) if (!owing.has(address)) this.rest.delete(address)
    for (const address of owing) {
      const f = this.host.rest(address)
      // A reminder is mail and would wake a session the person or a session stopped: they wait until it runs again (owner 12-06)
      if (!f || f.receiver.kind !== 'ready' || f.receiver.joins || f.receiver.stoppedAt !== undefined) continue
      const rows = this.mailbox.owed.unanswered(address, (at) => this.host.personWroteSince(address, at))
      if (rows.length === 0) {
        this.rest.delete(address)
        continue
      }
      // Only rest that really passed since the turn ended, never more than one sweep (§3.1)
      const restSince = this.restedAt.get(address) ?? this.startedAt
      const total = (this.rest.get(address) ?? 0) + Math.max(0, Math.min(now - since, now - restSince, this.host.sweepEveryMs))
      this.rest.set(address, total)
      // After two reminders: handled for it, and its sender told
      for (const { row } of rows) if (row.reminded >= 2 && total >= REMINDER_MS.last) this.mailbox.owed.handledAfterReminders(address, row)
      // A debt never reminded waits its own first interval with its reader, so rest earned on an older one does not name it early
      const named = rows.filter(({ row }) => row.reminded < 2 && (row.reminded > 0 || now - (row.deliveredAt ?? now) >= REMINDER_MS.first))
      const due = named.some(({ row }) => total >= (row.reminded === 0 ? REMINDER_MS.first : REMINDER_MS.again))
      if (!due) continue
      // Counted only once given (design §5.5: two reminders the reader got); one that could not go is tried at the next sweep
      void this.host.remind(address, this.mailbox.owed.reminderText(address, named)).then((given) => {
        if (!given) return
        this.mailbox.owed.reminded(address, named)
        this.rest.set(address, 0)
      })
    }
  }
}
