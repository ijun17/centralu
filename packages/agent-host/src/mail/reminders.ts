import type { MailStore } from '../dev-services/store/mailbox.js'
import type { ReceiverState } from './delivery.js'
import type { Mailbox } from './mailbox.js'

export const REMINDER_MS = { first: 5 * 60_000, again: 20 * 60_000, last: 20 * 60_000 }

export type RestFacts = { receiver: ReceiverState }

export class MailReminders {
  private readonly restedAt = new Map<string, number>()
  private readonly rest = new Map<string, number>()
  private readonly startedAt: number
  private lastSweep: number
  private readonly now: () => number

  constructor(
    private readonly mailbox: Mailbox,
    private readonly records: MailStore,
    private readonly host: {
      rest(address: string): RestFacts | null
      away(address: string): boolean
      markedLater(address: string, askId: string): boolean
      remind(address: string, text: string): Promise<boolean>
      personWroteSince(address: string, since: number): boolean
      sweepEveryMs: number
      now?: () => number
    },
  ) {
    this.now = host.now ?? Date.now
    this.startedAt = this.now()
    this.lastSweep = this.startedAt
  }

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
      if (!f || f.receiver.kind !== 'ready' || f.receiver.joins || f.receiver.stoppedAt !== undefined) continue
      const rows = this.mailbox.owed.unanswered(address, (at) => this.host.personWroteSince(address, at)).filter(({ item }) => !this.host.away(item.message.sender) && !this.host.markedLater(address, item.message.id))
      if (rows.length === 0) {
        this.rest.delete(address)
        continue
      }
      const restSince = this.restedAt.get(address) ?? this.startedAt
      const total = (this.rest.get(address) ?? 0) + Math.max(0, Math.min(now - since, now - restSince, this.host.sweepEveryMs))
      this.rest.set(address, total)
      for (const { row } of rows) if (row.reminded >= 2 && total >= REMINDER_MS.last) this.mailbox.owed.handledAfterReminders(address, row)
      const named = rows.filter(({ row }) => row.reminded < 2 && (row.reminded > 0 || now - (row.deliveredAt ?? now) >= REMINDER_MS.first))
      const due = named.some(({ row }) => total >= (row.reminded === 0 ? REMINDER_MS.first : REMINDER_MS.again))
      if (!due) continue
      void this.host.remind(address, this.mailbox.owed.reminderText(address, named)).then((given) => {
        if (!given) return
        this.mailbox.owed.reminded(address, named)
        this.rest.set(address, 0)
      })
    }
  }
}
