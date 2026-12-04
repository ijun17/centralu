import { errorMessage } from '@cc/protocol'
import type { MailboxRecords } from '../dev-services/store/mailbox.js'
import { CENTRALU, PERSON, isPerson, parseAddress, senderKind } from './address.js'
import { mailLine, type ListedMail } from './frame.js'
import type { Mailbox } from './mailbox.js'
import { WARNING_TEXT, WARN_HOST_TURNS_PER_HOUR, WARN_PAIR_TURNS_PER_HOUR, hourlyKey } from './rules.js'

/*
 * Delivery (#2633, docs/agent-host/tool-profiles.md "Mail"): every mail wakes its reader. All the mail waiting for a session goes to it
 * in one input as soon as it can take one: at rest, or in a turn its tool takes input into, the way the person's typing does. Nothing
 * is held or picked: no task per turn, no gap between wakes, no urgent mail. A delivery that fails is tried again later.
 */

export type ReceiverState =
  /** Not here: in the trash or deleted. Its mail waits, and goes with it if it is purged */
  | { kind: 'gone' }
  /** In a turn its tool takes no input into (mail waits for its end), waiting on a card, at its usage limit, or on a tool signed out */
  | { kind: 'busy'; why: 'turn' | 'card' | 'limited' | 'signed_out' }
  /**
   * At rest (idle or in error), or in a turn its tool takes input into (`joins`). `live`: its process runs; asleep, it is resumed.
   * `quiet`: it can take input without a turn
   */
  | { kind: 'ready'; live: boolean; quiet: boolean; auto?: boolean; joins?: boolean }

export class MailNotAtRest extends Error {
  constructor() {
    super('The session is in a turn again: the mail waits for its end')
    this.name = 'MailNotAtRest'
  }
}

export class MailWithdrawn extends MailNotAtRest {
  constructor() {
    super()
    this.message = 'What was to be sent was withdrawn: nothing is sent'
    this.name = 'MailWithdrawn'
  }
}

export type MailInput = {
  /** What the agent reads (W7 to W11, or a reminder, W17) */
  text: string
  /** Goes in without a turn; mail never does (every mail wakes), a host's note may */
  quiet: boolean
  /** The compact line the conversation keeps of it, in Centralu's words for the window */
  line: string
  /** The mails it gives, which the window's line opens to; absent for an input that stands for no mail (a reminder) */
  listed?: ListedMail[]
  /** Asked right before the send: false when everything in it was withdrawn since (the send is then `MailWithdrawn`) */
  wanted?: () => boolean
  /** Goes into the turn running (`ReceiverState.joins`); a receiver no longer in that state is `MailNotAtRest` */
  joins?: boolean
  /** The name the tool is given a joining input by */
  id?: string
  /** Told once, as the tool takes the input, before its next event is handled */
  taken?: () => void
  /** What the conversation shows as a session's message instead of the mail line (the task a start gives, as its sender wrote it) */
  shown?: { senderId: string; text: string; alone: boolean; messageId: string }
}

export type MailSessions = {
  receiver(sessionId: string): ReceiverState
  /**
   * Resolves when the tool took the input; rejects with the reason when it did not or could not be woken, and with `MailNotAtRest` when the
   * receiver left the state it was planned for. A tool that fails an input it was counted as having taken calls `late`
   */
  deliver(sessionId: string, input: MailInput, late?: (error: Error) => void): Promise<void>
  /** One line in the session's conversation, in Centralu's words */
  note(sessionId: string, text: string): void
}

export type MailDeliveryOptions = {
  now?: () => number
  /** Runs `fn` after `ms`; returns how to cancel it. Tests drive it by hand */
  schedule?: (ms: number, fn: () => void) => () => void
  /** The safety-net sweep: 60 s */
  sweepEveryMs?: number
  /** The first retry after a delivery failed; it doubles, up to `maxRetryMs`, and goes on at that */
  retryBaseMs?: number
  maxRetryMs?: number
  /** Whether an address is a session on another computer: its mail is the link's to carry */
  across?: (address: string) => boolean
  /** The unanswered reminder (`MailReminders`): its sweep runs with this one */
  reminders?: { sweep(): void }
  /** Mail-woken turns an hour, between one pair and on the host, past which the person is warned once a clock hour */
  warnPairTurns?: number
  warnHostTurns?: number
}

const DEFAULTS = { sweepEveryMs: 60_000, retryBaseMs: 5_000, maxRetryMs: 15 * 60_000, warnPairTurns: WARN_PAIR_TURNS_PER_HOUR, warnHostTurns: WARN_HOST_TURNS_PER_HOUR }
const HOUR_MS = 60 * 60_000

/** Who a mail is from, in the window's words for the conversation's line */
function relationOf(sender: string): string {
  if (sender === CENTRALU) return 'Centralu'
  if (isPerson(sender)) return 'the person'
  return senderKind(sender) === 'app' ? 'an app' : 'a session'
}

export class MailDelivery {
  private readonly o: typeof DEFAULTS
  private readonly now: () => number
  private readonly schedule: (ms: number, fn: () => void) => () => void
  private running = false
  private stopSweep: (() => void) | undefined
  private stopListening: (() => void) | undefined
  private readonly inFlight = new Set<string>()
  private readonly again = new Set<string>()
  private readonly timers = new Map<string, () => void>()
  /** When mail woke a turn, with its senders: what the warnings count, over the last hour */
  private wakes: { at: number; recipient: string; senders: string[] }[] = []

  constructor(
    private readonly records: MailboxRecords,
    private readonly mailbox: Mailbox,
    private readonly sessions: MailSessions,
    private readonly hooks: {
      /** Hears every mail written, with who it is for */
      onChange(listener: (recipients: readonly string[]) => void): () => void
      /** The address of a session here */
      address(sessionId: string): string
      /** Retention, run with the sweep */
      sweepStore(): void
      /** A warning to the person, once for its key */
      warn(body: string, dedupeKey: string): void
    },
    private readonly opts: MailDeliveryOptions = {},
  ) {
    this.o = { ...DEFAULTS, ...Object.fromEntries(Object.entries(opts).filter(([, v]) => typeof v === 'number')) }
    this.now = opts.now ?? Date.now
    this.schedule =
      opts.schedule ??
      ((ms, fn) => {
        const t = setTimeout(fn, ms)
        t.unref()
        return () => clearTimeout(t)
      })
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.stopListening = this.hooks.onChange((recipients) => {
      for (const r of recipients) this.look(r)
    })
    const loop = (): void => {
      this.stopSweep = this.schedule(this.o.sweepEveryMs, () => {
        void this.sweep().finally(() => {
          if (this.running) loop()
        })
      })
    }
    loop()
    void this.sweep()
  }

  stop(): void {
    this.running = false
    this.stopListening?.()
    this.stopSweep?.()
    for (const cancel of this.timers.values()) cancel()
    this.timers.clear()
  }

  /** Something about a session changed that may let its mail go: it came to rest, a card was answered, a limit lifted, it was restored */
  poke(sessionId: string): void {
    if (this.running) this.look(this.hooks.address(sessionId))
  }

  /** The safety net: every mailbox with mail waiting is looked at, whatever an event missed; retention and the reminders run */
  async sweep(): Promise<void> {
    if (!this.running) return
    for (const [what, fn] of [
      ['retention', () => this.hooks.sweepStore()],
      ["the reminders' sweep", () => this.opts.reminders?.sweep()],
    ] as const) {
      try {
        fn()
      } catch (e) {
        console.error(`[mail] ${what} failed; it runs again at the next sweep: ${errorMessage(e)}`)
      }
    }
    await Promise.all(this.records.dueRecipients().map((r) => this.process(r)))
  }

  /** Gives `text` to a session at rest as an input of its own, which stands for no mail (the unanswered reminder, W17) */
  async remind(sessionId: string, text: string): Promise<boolean> {
    const state = this.sessions.receiver(sessionId)
    if (state.kind !== 'ready' || state.joins) return false
    try {
      await this.sessions.deliver(sessionId, { text, quiet: false, line: 'A reminder from Centralu' })
      return true
    } catch (e) {
      if (!(e instanceof MailNotAtRest)) console.error(`[mail] a reminder to ${sessionId} failed: ${errorMessage(e)}`)
      return false
    }
  }

  private look(recipient: string): void {
    if (!this.running || parseAddress(recipient)?.kind !== 'session' || isPerson(recipient) || this.opts.across?.(recipient)) return
    queueMicrotask(() => void this.process(recipient))
  }

  /** Gives one mailbox what waits in it, once, if the receiver can take it now */
  async process(recipient: string): Promise<void> {
    const party = parseAddress(recipient)
    if (party?.kind !== 'session' || isPerson(recipient) || this.opts.across?.(recipient)) return
    if (this.inFlight.has(recipient)) {
      this.again.add(recipient)
      return
    }
    this.inFlight.add(recipient)
    try {
      await this.deliverOnce(recipient, party.sessionId)
    } catch (e) {
      console.error(`[mail] ${recipient}: delivery failed (${errorMessage(e)})`)
    } finally {
      this.inFlight.delete(recipient)
      if (this.again.delete(recipient)) this.look(recipient)
      else if (!this.timers.has(recipient)) this.lookLater(recipient)
    }
  }

  private async deliverOnce(recipient: string, sessionId: string): Promise<void> {
    const state = this.sessions.receiver(sessionId)
    // Waits, not lost: a session that comes to rest, answers its card, or is restored pokes it again
    if (state.kind !== 'ready') return
    const items = this.mailbox.pending(recipient)
    if (items.length === 0) return
    const ids = items.map((i) => i.message.id)
    const { text, whole } = this.mailbox.input(recipient, items)
    const listed: ListedMail[] = items.map((i) => ({ threadId: i.message.rootId, messageId: i.message.id, relation: relationOf(i.message.sender) }))
    this.records.markAttempt(recipient, ids, this.now())
    let at: number | undefined
    const taken = () => {
      if (at !== undefined) return
      at = this.now()
      this.mailbox.delivered(recipient, ids, whole, at)
      if (!state.joins) this.counted(recipient, items.map((i) => i.message.sender), at)
    }
    try {
      await this.sessions.deliver(
        sessionId,
        { text, quiet: false, line: mailLine(listed).line, listed, wanted: () => ids.some((id) => this.records.recipient(id, recipient)?.settled !== 'withdrawn'), ...(state.joins ? { joins: true } : {}), taken },
        // Counted as taken and failed after: it may have arrived, so it is not given again
        (e) => console.error(`[mail] ${recipient}: the tool failed an input after it was counted as taken (${errorMessage(e)}); not given again`),
      )
    } catch (e) {
      if (at !== undefined) return void console.error(`[mail] ${recipient}: after the tool took the mail: ${errorMessage(e)}`)
      if (e instanceof MailNotAtRest) {
        this.records.takeBack(recipient, ids)
        return
      }
      const attempts = this.records.attemptsOf(recipient, ids)
      const retryIn = Math.min(this.o.maxRetryMs, this.o.retryBaseMs * 2 ** Math.max(0, attempts - 1))
      this.records.failedTry(recipient, ids, errorMessage(e), this.now() + retryIn)
      return
    }
    taken()
  }

  /**
   * A turn mail woke, counted for the warnings: the person hears once a clock hour when mail woke more turns on the host than it warns at, or
   * more between one pair of sessions. Nothing is stopped
   */
  private counted(recipient: string, senders: readonly string[], at: number): void {
    this.wakes = [...this.wakes.filter((w) => at - w.at < HOUR_MS), { at, recipient, senders: [...new Set(senders)] }]
    if (this.wakes.length > this.o.warnHostTurns) this.hooks.warn(WARNING_TEXT.host(this.wakes.length), hourlyKey('hostturns', at))
    for (const sender of senders) {
      if (parseAddress(sender)?.kind !== 'session' || isPerson(sender)) continue
      const pair = this.wakes.filter((w) => (w.recipient === recipient && w.senders.includes(sender)) || (w.recipient === sender && w.senders.includes(recipient))).length
      if (pair > this.o.warnPairTurns) {
        const [a, b] = [this.mailbox.view(PERSON).party(sender)?.name ?? sender, this.mailbox.view(PERSON).party(recipient)?.name ?? recipient]
        this.hooks.warn(WARNING_TEXT.pair(a, b, pair), hourlyKey(`pairturns:${[sender, recipient].sort().join('|')}`, at))
      }
    }
  }

  /** Mail that falls due later (a retry) is looked at when it does */
  private lookLater(recipient: string): void {
    const now = this.now()
    const due = this.records.nextDue(recipient, now)
    if (due === null || !this.running) return
    this.timers.set(
      recipient,
      this.schedule(Math.max(0, due - now), () => {
        this.timers.delete(recipient)
        this.look(recipient)
      }),
    )
  }
}
