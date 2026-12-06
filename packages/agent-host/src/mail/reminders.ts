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

/**
 * A session as the reminder reads it now: whether it takes a turn of its own, and whether a stop holds it (`stoppedAt`). One in error owes
 * nothing to be reminded of: W19 marked the mail it owed handled when it stopped
 */
export type RestFacts = { receiver: ReceiverState }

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
      // A reminder is mail and would wake a session the person or a session stopped: they wait until it runs again (owner 12-06)
      if (!f || f.receiver.kind !== 'ready' || f.receiver.joins || f.receiver.stoppedAt !== undefined) continue
      const restSince = this.restedAt.get(address) ?? this.startedAt
      const rows = this.mailbox.owed.unanswered(address)
      // After two reminders: handled for it, and its sender told
      const spent = rows.filter(({ row }) => row.reminded >= 2 && now - restSince >= REMINDER_MS.last)
      for (const { row } of spent) this.mailbox.owed.handledAfterReminders(address, row)
      const left = rows.filter(({ row }) => row.reminded < 2)
      const due = left.some(({ row }) => now - restSince >= (row.reminded === 0 ? REMINDER_MS.first : REMINDER_MS.again))
      if (!due) continue
      // Counted only once given (design §5.5: two reminders the reader got); one that could not go is tried at the next sweep
      void this.host.remind(address, this.mailbox.owed.reminderText(address, left)).then((given) => {
        if (!given) return
        this.mailbox.owed.reminded(address, left)
        this.restedAt.set(address, now)
      })
    }
  }
}
