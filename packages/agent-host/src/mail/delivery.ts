import { errorMessage, type TurnBy } from '@cc/protocol'
import type { MailStore } from '../dev-services/store/mailbox.js'
import { CENTRALU, PERSON, isPerson, parseAddress, senderKind } from '../kernel/address.js'
import { mailLine, type ListedMail, type SentLine } from './frame.js'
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
  quiet: boolean
  line: string
  listed?: ListedMail[]
  stillGoes?: () => boolean
  id?: string
  by?: TurnBy
  taken?: () => void
}

export type MailSessions = {
  receiver(sessionId: string): ReceiverState
  deliver(sessionId: string, input: MailInput, late?: (error: Error) => void): Promise<void>
  note(sessionId: string, line: SentLine): void
}

export type MailDeliveryOptions = {
  now?: () => number
  schedule?: (ms: number, fn: () => void) => () => void
  sweepEveryMs?: number
  across?: (address: string) => boolean
  reminders?: { sweep(): void }
  warnPairTurns?: number
  warnHostTurns?: number
}

const DEFAULTS = { sweepEveryMs: 60_000, warnPairTurns: WARN_PAIR_TURNS_PER_HOUR, warnHostTurns: WARN_HOST_TURNS_PER_HOUR }

function relationOf(sender: string): string {
  if (sender === CENTRALU) return 'Centralu'
  if (isPerson(sender)) return 'the person'
  return senderKind(sender) === 'app' ? 'a mini app' : 'a session'
}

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
  private wakes: { at: number; recipient: string; senders: string[] }[] = []

  constructor(
    private readonly records: MailStore,
    private readonly mailbox: Mailbox,
    private readonly sessions: MailSessions,
    private readonly hooks: {
      onChange(listener: (recipients: readonly string[]) => void): () => void
      address(sessionId: string): string
      sweepStore(): void
      warn(body: string, dedupeKey: string): void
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
  }

  poke(sessionId: string): void {
    if (this.running) this.look(this.hooks.address(sessionId))
  }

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
    await Promise.all(this.records.delivery.dueRecipients().map((r) => this.process(r)))
  }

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
    }
  }

  private async deliverOnce(recipient: string, sessionId: string): Promise<void> {
    const state = this.sessions.receiver(sessionId)
    if (state.kind !== 'ready') return
    const items = this.mailbox.pending(recipient)
    if (items.length === 0) return
    const goes = (s: ReceiverState) => {
      const since = s.kind === 'ready' ? s.stoppedAt : undefined
      return s.kind === 'ready' && (since === undefined || items.some((i) => i.message.kind === 'message' && i.message.createdAt > since))
    }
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
    try {
      await this.sessions.deliver(
        sessionId,
        { text, quiet: false, line: mailLine(listed).line, listed, stillGoes: () => goes(this.sessions.receiver(sessionId)), by: items.every((i) => senderKind(i.message.sender) === 'session') ? 'agentMail' : 'person', taken },
        (e) => console.error(`[mail] ${recipient}: the tool failed an input after it was counted as taken (${errorMessage(e)}); not given again`),
      )
    } catch (e) {
      if (at !== undefined) return void console.error(`[mail] ${recipient}: after the tool took the mail: ${errorMessage(e)}`)
      if (e instanceof MailNotAtRest) {
        this.records.delivery.takeBack(recipient, ids)
        return
      }
      this.records.delivery.failedTry(recipient, ids, errorMessage(e), this.now())
      return
    }
    taken()
  }

  private counted(recipient: string, senders: readonly string[], at: number): void {
    this.wakes = [...this.wakes.filter((w) => at - w.at < HOUR_MS), { at, recipient, senders: [...new Set(senders)] }]
    if (this.wakes.length > this.o.warnHostTurns) this.hooks.warn(WARNING_TEXT.host(this.wakes.length), hourlyKey('hostturns', at))
    for (const sender of senders) {
      if (parseAddress(sender)?.kind !== 'session' || isPerson(sender)) continue
      const pair = this.wakes.filter((w) => (w.recipient === recipient && w.senders.includes(sender)) || (w.recipient === sender && w.senders.includes(recipient))).length
      if (pair > this.o.warnPairTurns) {
        const [a, b] = [this.mailbox.reads.view(PERSON).party(sender)?.name ?? sender, this.mailbox.reads.view(PERSON).party(recipient)?.name ?? recipient]
        this.hooks.warn(WARNING_TEXT.pair(a, b, pair), hourlyKey(`pairturns:${[sender, recipient].sort().join('|')}`, at))
      }
    }
  }
}
