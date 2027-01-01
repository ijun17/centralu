import { errorMessage, type TurnBy } from '@cc/protocol'
import type { MailStore } from '../dev-services/store/mailbox.js'
import { PERSON, isPerson, parseAddress, senderKind } from '../kernel/address.js'
import { mailLine, relationOf, type ListedMail, type NotedLine } from './frame.js'
import type { Mailbox } from './mailbox.js'
import { WARNING_TEXT, WARN_HOST_TURNS_PER_HOUR, WARN_PAIR_TURNS_PER_HOUR, hourlyKey } from './rules.js'
import { HOUR_MS } from '../kernel/time-constants.js'

export type ReceiverState =
  | { kind: 'gone' }
  | { kind: 'busy'; why: 'turn' }
  | { kind: 'ready'; live: boolean; quiet: boolean; joins?: boolean; stoppedAt?: number }

export class MailNotAtRest extends Error {
  constructor() {
    super('The session is in a turn again: the mail waits for its end')
    this.name = 'MailNotAtRest'
  }
}

export type MailInput = {
  text: string
  line: string
  listed?: ListedMail[]
  stillGoes?: () => boolean
  id?: string
  by?: TurnBy
  taken?: () => void
  unread?: () => void
}

export type MailSessions = {
  receiver(sessionId: string): ReceiverState
  deliver(sessionId: string, input: MailInput, late?: (error: Error) => void): Promise<void>
  note(sessionId: string, line: NotedLine): void
}

export type MailDeliveryOptions = {
  now?: () => number
  schedule?: (ms: number, fn: () => void) => () => void
  sweepEveryMs?: number
  across?: (address: string) => boolean
  sweeps?: readonly (readonly [what: string, sweep: () => void])[]
  secrets?: { sweep(): Promise<void> }
  warnPairTurns?: number
  warnHostTurns?: number
}

const DEFAULTS = { sweepEveryMs: 60_000, warnPairTurns: WARN_PAIR_TURNS_PER_HOUR, warnHostTurns: WARN_HOST_TURNS_PER_HOUR }

export class MailDelivery {
  private readonly o: typeof DEFAULTS
  readonly sweepEveryMs: number
  private readonly now: () => number
  private readonly schedule: (ms: number, fn: () => void) => () => void
  private running = false
  private stopSweep: (() => void) | undefined
  private stopListening: (() => void) | undefined
  private readonly inFlight = new Set<string>()
  private readonly again = new Set<string>()
  private readonly unread = new Set<string>()
  private wakes: { at: number; recipient: string; senders: string[] }[] = []

  constructor(
    private readonly records: MailStore,
    private readonly mailbox: Mailbox,
    private readonly sessions: MailSessions,
    private readonly hooks: {
      onChange(listener: (recipients: readonly string[]) => void): () => void
      address(sessionId: string): string
      sweepStore(): void
      warn(text: (computer: string) => string, dedupeKey: string, pair?: readonly string[]): void
    },
    private readonly opts: MailDeliveryOptions = {},
  ) {
    this.o = { ...DEFAULTS, ...Object.fromEntries(Object.entries(opts).filter(([, v]) => typeof v === 'number')) }
    this.sweepEveryMs = this.o.sweepEveryMs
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
        if (!this.running) return
        loop()
        void this.sweep()
      })
    }
    loop()
    void this.sweep()
  }

  stop(): void {
    this.running = false
    this.stopListening?.()
    this.stopSweep?.()
  }

  poke(sessionId: string): void {
    this.look(this.hooks.address(sessionId))
  }

  async sweep(): Promise<void> {
    const due = this.records.delivery.dueRecipients()
    for (const [what, fn] of [
      ['retention', () => this.hooks.sweepStore()],
      ...(this.opts.sweeps ?? []),
      ['settling the mail of sessions that are gone', () => this.releaseGone(due)],
    ] as const) {
      try {
        fn()
      } catch (e) {
        console.error(`[mail] ${what} failed; it runs again at the next sweep: ${errorMessage(e)}`)
      }
    }
    void this.opts.secrets?.sweep().catch((e: unknown) => console.error(`[mail] ${errorMessage(e)}; tried again at the next sweep`))
    await Promise.all(due.map((r) => this.process(r, true)))
  }

  private releaseGone(due: readonly string[]): void {
    const gone = due.flatMap((recipient) => {
      const sessionId = this.sessionHere(recipient)
      return sessionId !== null && !this.inFlight.has(recipient) && this.sessions.receiver(sessionId).kind === 'gone' ? [{ recipient, sessionId }] : []
    })
    this.records.delivery.releaseGone(gone, this.now())
  }

  async remind(sessionId: string, text: string): Promise<boolean> {
    if (!this.atRest(sessionId)) return false
    try {
      await this.sessions.deliver(sessionId, { text, line: 'A reminder from Centralu' })
      return true
    } catch (e) {
      if (!(e instanceof MailNotAtRest)) console.error(`[mail] a reminder to ${sessionId} failed: ${errorMessage(e)}`)
      return false
    }
  }

  private atRest(sessionId: string): boolean {
    const state = this.sessions.receiver(sessionId)
    return state.kind === 'ready' && !state.joins
  }

  private sessionHere(recipient: string): string | null {
    const party = parseAddress(recipient)
    return party?.kind !== 'session' || isPerson(recipient) || this.opts.across?.(recipient) ? null : party.sessionId
  }

  private look(recipient: string): void {
    if (this.running) queueMicrotask(() => void this.process(recipient))
  }

  async process(recipient: string, swept = false): Promise<void> {
    const sessionId = this.sessionHere(recipient)
    if (sessionId === null) return
    if (this.inFlight.has(recipient)) {
      this.again.add(recipient)
      return
    }
    this.inFlight.add(recipient)
    let ended = false
    const end = () => {
      if (ended) return
      ended = true
      this.inFlight.delete(recipient)
      if (this.again.delete(recipient)) this.look(recipient)
    }
    try {
      await this.deliverOnce(recipient, sessionId, swept, end)
    } catch (e) {
      console.error(`[mail] ${recipient}: delivery failed (${errorMessage(e)})`)
    } finally {
      end()
    }
  }

  private async deliverOnce(recipient: string, sessionId: string, swept: boolean, end: () => void): Promise<void> {
    const state = this.sessions.receiver(sessionId)
    if (state.kind !== 'ready') return
    const items = this.mailbox.pending(recipient).filter((i) => !this.unread.has(`${recipient} ${i.message.id}`))
    if (!items.some((i) => swept || !i.failed)) return
    const goes = (s: ReceiverState) => s.kind === 'ready' && (s.stoppedAt === undefined || this.records.delivery.hasMessageAfter(recipient, this.now(), s.stoppedAt))
    if (!goes(state)) return
    const ids = items.map((i) => i.message.id)
    const { text, whole } = this.mailbox.input(recipient, items)
    const listed: ListedMail[] = items.map((i) => ({ messageId: i.message.id, relation: relationOf(i.message.sender) }))
    this.records.delivery.markAttempt(recipient, ids, this.now())
    let at: number | undefined
    const taken = () => {
      if (at !== undefined) return
      at = this.now()
      this.mailbox.delivered(recipient, ids, whole, at)
      if (!state.joins) this.counted(recipient, items.map((i) => i.message.sender), at)
    }
    const waiting = ids.map((id) => `${recipient} ${id}`)
    const unread = () => {
      for (const w of waiting) this.unread.add(w)
      end()
    }
    try {
      await this.sessions.deliver(
        sessionId,
        { text, line: mailLine(listed).line, listed, stillGoes: () => goes(this.sessions.receiver(sessionId)), by: items.every((i) => senderKind(i.message.sender) === 'session') ? 'agentMail' : 'person', taken, unread },
        (e) => console.error(`[mail] ${recipient}: the tool failed an input after it was counted as taken (${errorMessage(e)}); not given again`),
      )
    } catch (e) {
      if (at !== undefined) return void console.error(`[mail] ${recipient}: after the tool took the mail: ${errorMessage(e)}`)
      if (e instanceof MailNotAtRest || (state.joins && this.atRest(sessionId))) return this.records.delivery.takeBack(recipient, ids)
      return this.records.delivery.failedTry(recipient, ids, errorMessage(e))
    } finally {
      for (const w of waiting) this.unread.delete(w)
    }
    taken()
  }

  private counted(recipient: string, senders: readonly string[], at: number): void {
    this.wakes = [...this.wakes.filter((w) => at - w.at < HOUR_MS), { at, recipient, senders: [...new Set(senders)] }]
    if (this.wakes.length > this.o.warnHostTurns) this.hooks.warn((computer) => WARNING_TEXT.host(this.wakes.length, computer), hourlyKey('hostturns', at))
    for (const sender of senders) {
      if (parseAddress(sender)?.kind !== 'session' || isPerson(sender)) continue
      const pair = this.wakes.filter((w) => (w.recipient === recipient && w.senders.includes(sender)) || (w.recipient === sender && w.senders.includes(recipient))).length
      if (pair > this.o.warnPairTurns) {
        const [a, b] = [this.mailbox.reads.view(PERSON).party(sender)?.name ?? sender, this.mailbox.reads.view(PERSON).party(recipient)?.name ?? recipient]
        this.hooks.warn(() => WARNING_TEXT.pair(a, b, pair), hourlyKey(`pairturns:${[sender, recipient].sort().join('|')}`, at), [sender, recipient])
      }
    }
  }
}
