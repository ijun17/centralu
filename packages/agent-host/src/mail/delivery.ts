import { randomUUID } from 'node:crypto'
import { errorMessage, oneLineText } from '@cc/protocol'
import type { ListedMail } from './frame.js'
import { SEND_ORIGINS } from '../dev-services/store/mail-types.js'
import type { MailRow, MailboxRecords, RecipientRow } from '../dev-services/store/mailbox.js'
import { PERSON, isPerson, parseAddress, senderKind } from './address.js'
import { WARNING_TEXT, WARN_HOST_TURNS_PER_HOUR, WARN_PAIR_TURNS_PER_HOUR, hourlyKey, isSendNote, needsReceiver, wakesMessage } from './rules.js'
import type { MailTurns } from './turns.js'
import type { DrainResult, MessageService } from './messages.js'
import type { Watches } from './watches.js'

/**
 * Waking is the mailbox's job (docs/plans/mailbox.md §5): a sender only posts, and `MailDelivery` hands each receiver its mail.
 * It works from events and sweeps only as a safety net; it keeps one delivery in flight per mailbox; and it writes what it is
 * about to do before it does it, so a host that dies in the middle leaves a trace instead of a guess (§7.6).
 *
 * What it delivers to is a session of this host, through `MailSessions`, which is the host's way into a session: whether it
 * can take a message now, and the message. The person is not woken (their mail is read in the Inbox), and an app takes mail
 * from slice 7, so a receipt for either waits where it is.
 */

/** What a receiver is, for the one question delivery asks: can it be told now */
export type ReceiverState =
  /** Not here: in the trash or deleted. Its mail waits, and goes with it if it is purged (§4.1) */
  | { kind: 'gone' }
  /**
   * In a turn its tool takes no input into (mail waits for its end), waiting on a card (mail never answers a card), at its usage limit, or on
   * a tool a turn found signed out (#2445: `ToolSignIns.holds`, until the tool is signed in again)
   */
  | { kind: 'busy'; why: 'turn' | 'card' | 'limited' | 'signed_out' }
  /**
   * At rest: idle or in error (woken the same way). `live` is whether its process runs; asleep, it is
   * resumed. `quiet`: it can take mail without a turn, which is a live process of a tool that takes quiet input (Claude). `auto`: it
   * runs without asking; since mail without threads nothing is held for that (D10), and the field stays for the receiver's other readers.
   * `joins`: in a turn whose tool takes input into it (docs/plans/mailbox.md §10.6.2): the mail joins that turn and starts none
   */
  | { kind: 'ready'; live: boolean; quiet: boolean; auto?: boolean; joins?: boolean }

/**
 * `deliver` found the receiver no longer at rest after waking it: the person typed, or a card came up, while it resumed (§7.1). Nothing
 * was sent, and this is not a failed try: the mail waits for the receiver's next rest, which pokes it
 */
export class MailNotAtRest extends Error {
  constructor() {
    super('The session is in a turn again: the mail waits for its end')
    this.name = 'MailNotAtRest'
  }
}

/**
 * `deliver` found that every message it was about to send was withdrawn meanwhile (the person closed the chain while the session woke): nothing was sent. Handled
 * as `MailNotAtRest` is, and the withdrawn rows are not tried again (they are not waiting)
 */
export class MailWithdrawn extends MailNotAtRest {
  constructor() {
    super()
    this.message = 'What was to be sent was withdrawn: nothing is sent'
    this.name = 'MailWithdrawn'
  }
}

export type MailInput = {
  /** The wake frame (§7.3) */
  text: string
  /** Goes in without a turn: Claude's `shouldQuery: false`. Only to a receiver that takes it (`quiet` above); otherwise it waits for a wake */
  quiet: boolean
  /** The compact line the conversation keeps of it (§9.2), in Centralu's words */
  line: string
  /**
   * The messages a mail delivery gives (#2333), from which the line and what it opens to are made (`mailLine`), leaving out one the
   * conversation shows as its sender's message; `line` is then only for a log. Absent for a line that stands for no messages (an update's note)
   */
  listed?: ListedMail[]
  /** Asked right before the send, with the other waits' checks: false when everything in it was withdrawn since (the send is then `MailWithdrawn`) */
  wanted?: () => boolean
  /** Joins the turn running (`ReceiverState.joins`); a receiver no longer in the state the delivery was planned for is `MailNotAtRest` */
  joins?: boolean
  /**
   * What the delivery carries that the receiver's conversation shows as a session's message (`SessionEvents.deliverMail`): a delegation tool's task
   * (mail to a child of the sender's, origin `agent_session`; `ask_project`, the Assistant's `send_to_session`, whose note too, #2258; docs/plans/mailbox.md §10.6.2), its sender and words, or the notice of a
   * card in a session it gave work (§10.6.4), from that session. `alone`: the delivery carries nothing else. `messageId`: the message it is, which the
   * delivery's line then does not open to again (#2333). The agent reads the mail frame only
   */
  shown?: { senderId: string; text: string; alone: boolean; messageId: string }
  /** The name the tool is given a joining input by (`SessionHandle.send`'s `id`), so the turn's end says whether that turn took it (`turnInputs`) */
  id?: string
  /**
   * Told once, in the same step the tool took the input (or it was counted as taken, `takeInput`), before the tool's next event is handled: the
   * delivery is recorded there, so the end of a turn that begins and ends in one read finds its mail delivered in it
   */
  taken?: () => void
  /** The agent depth a task from another computer's session gives the receiver while it works on it (`TaskInput.depth`, #838): the deepest it carries */
  depth?: number
}

/**
 * What the tool says of the inputs given it (`SessionHandle.turnInputs`, `turnStartInputs`): `took`, at a turn's end, the ids that turn took in, as
 * `SessionHandle.turnInputs` answers (undefined also when its process went with them; `turnInputs` below files the mail of either undefined or null
 * in that turn), and `finished`, whether it ended as a turn does: not stopped, and not cut to be continued (#2369); `opened`, at a turn's opening,
 * the ids it runs for
 */
export type TurnInputs = { took: readonly string[] | null | undefined; finished: boolean } | { opened: readonly string[] }

export type MailSessions = {
  receiver(sessionId: string): ReceiverState
  /**
   * Resolves when the tool took the input (§7.6.2); rejects with the reason when it did not, or could not be woken, and with `MailNotAtRest`
   * when the receiver left rest meanwhile. A tool that stayed silent past the wait counts as having taken it; if it then fails the input,
   * which it never ran, `late` is called with the error (after this has resolved)
   */
  deliver(sessionId: string, input: MailInput, late?: (error: Error) => void): Promise<void>
  /** One line in the session's conversation, in Centralu's words (§7.6.5: a delivery that may not have arrived) */
  note(sessionId: string, text: string): void
}

export type MailDeliveryOptions = {
  now?: () => number
  /** Runs `fn` after `ms`; returns how to cancel it. Tests drive it by hand */
  schedule?: (ms: number, fn: () => void) => () => void
  /** The safety-net sweep (§5): 60 s */
  sweepEveryMs?: number
  /** At most one wake per session in this long, urgent mail and the person's words excepted (§7.9) */
  minWakeGapMs?: number
  /** The first retry after a delivery failed; it doubles, up to `maxRetryMs` */
  retryBaseMs?: number
  maxRetryMs?: number
  /** After this many failed tries mail is held for the person (Inbox: Retry) */
  maxAttempts?: number
  /** The turns mail starts, which the warning to the person counts (§7.5); without them nothing is counted */
  turns?: MailTurns
  /** Mail-started turns an hour, between one pair and on the host, past which the person is warned once per clock hour (#2014) */
  warnPairTurns?: number
  warnHostTurns?: number
  /** When the delivery last ran, kept by the host: how long it was off tells how to start (§7.9) */
  heartbeat?: { read(): number | null; write(ms: number): void }
  /** A host that was off longer than this wakes a sleeping session only for mail that needs it (30 minutes) */
  catchUpAfterMs?: number
  /** More sleeping sessions than this to wake after such a stop, and the person is asked once */
  crowdOver?: number
  /** Sleeping sessions resumed at once, after such a stop */
  resumeAtOnce?: number
  /**
   * Whether an address is a session on another host (#2067 item 2): its mail is the link's to carry, and this delivery never
   * tries it (a notice there is passed on by `MailAcross`, a sent copy is written delivered)
   */
  across?: (address: string) => boolean
  /** The watches sessions keep (docs/plans/mailbox.md §18.5): they start and stop with the delivery, their timer is its `schedule`, and its sweep runs what is due */
  watches?: Pick<Watches, 'start' | 'stop' | 'due'>
  /** The unanswered reminder (`MailReminders`, docs/plans/mailbox.md §10): its sweep runs with this one */
  reminders?: { sweep(): void }
}

const DEFAULTS = { sweepEveryMs: 60_000, minWakeGapMs: 30_000, retryBaseMs: 5_000, maxRetryMs: 15 * 60_000, maxAttempts: 6, catchUpAfterMs: 30 * 60_000, crowdOver: 10, resumeAtOnce: 2, warnPairTurns: WARN_PAIR_TURNS_PER_HOUR, warnHostTurns: WARN_HOST_TURNS_PER_HOUR }

export class MailDelivery {
  private readonly now: () => number
  private readonly schedule: (ms: number, fn: () => void) => () => void
  private readonly o: Required<Omit<MailDeliveryOptions, 'now' | 'schedule' | 'heartbeat' | 'turns' | 'across' | 'watches' | 'reminders'>>
  private readonly across: ((address: string) => boolean) | undefined
  private readonly watches: MailDeliveryOptions['watches']
  private readonly reminders: MailDeliveryOptions['reminders']
  private readonly heartbeat: MailDeliveryOptions['heartbeat']
  private readonly turns: MailTurns | undefined
  /** One delivery in flight per mailbox; a change that comes meanwhile is looked at when it ends */
  private readonly inFlight = new Set<string>()
  private readonly again = new Set<string>()
  /** The timer for the next due mail of a mailbox */
  private readonly timers = new Map<string, () => void>()
  /** When a mailbox was last woken: the 30 s gap */
  private readonly lastWake = new Map<string, number>()
  /**
   * Mail given into a running turn, by recipient: the input id the tool was given it under, its messages, when the tool took it, and how it is taken,
   * until that turn ends (`turnInputs`). Kept from the hand-off, not from the take, since Claude Code says it took an input only late (#2499): one it
   * did not fold into the turn as the input's own turn opens, which must find it queued to make it that turn's work; one it folded in only after the
   * turn's end has named it, which then takes it
   */
  private readonly joined = new Map<string, { id: string; ids: readonly string[]; at?: number; take: () => void }[]>()
  /**
   * Tasks the receiver said its running turn does (`claim`), by recipient, until that turn ends: apart from `joined`, since the model can claim a task
   * before the tool says it took the input that gives it (#2497). Cleared at that end to bound it: an input that turn ended without is queued, so a
   * claim made in it reaches no later turn
   */
  private readonly claims = new Map<string, ReadonlySet<string>>()
  /** Mail a turn ended without taking, held queued in the tool for a turn after (Claude folds a message in only at a tool round): not in any turn yet */
  private readonly queued = new Map<string, { id: string; ids: readonly string[] }[]>()
  /**
   * After a stop longer than `catchUpAfterMs` (§7.9): the time the host started. A session is then woken only for mail that
   * needs it, among what came due before; the rest waits for its next turn (the one other mail wakes it for), not for its process to
   * run (#1951). Null in a host that was running a moment ago
   */
  private cutoff: number | null = null
  /** The first sweep after such a stop is the catch-up */
  private catchUpPending = false
  /** When the sweep last ran: a gap longer than a stop's means the host was away without stopping */
  private lastSweepAt: number | null = null
  /** The sleeping sessions that would be woken and are too many to wake without asking (§7.9): the Inbox asks once */
  private crowd: string[] | null = null
  /** Sessions the person said to leave for their next turn: not woken until something about them happens */
  private readonly left = new Set<string>()
  private stopListening: (() => void) | null = null
  private stopSweep: (() => void) | null = null
  private running = false

  constructor(
    private readonly service: MessageService,
    private readonly records: MailboxRecords,
    private readonly sessions: MailSessions,
    opts: MailDeliveryOptions = {},
  ) {
    this.now = opts.now ?? Date.now
    this.schedule =
      opts.schedule ??
      ((ms, fn) => {
        const t = setTimeout(fn, ms)
        t.unref()
        return () => clearTimeout(t)
      })
    this.heartbeat = opts.heartbeat
    this.turns = opts.turns
    this.o = { ...DEFAULTS, ...Object.fromEntries(Object.entries(opts).filter(([k]) => k !== 'now' && k !== 'schedule' && k !== 'heartbeat' && k !== 'turns' && k !== 'across' && k !== 'watches' && k !== 'reminders')) }
    this.across = opts.across
    this.watches = opts.watches
    this.reminders = opts.reminders
  }

  /** Begins hearing the mailbox and sweeping. A host that is leaving does not (`stop`) */
  start(): void {
    if (this.running) return
    this.running = true
    // Turns the last host left that nothing continues (a crash or a plain restart): closed, and what they had to answer told to its senders once,
    // in one write (#1916). If it fails, nothing of it is kept: the turns stay open and the next start tries again, and this one still delivers
    const turns = this.turns
    if (turns) {
      try {
        this.service.stops.turnsLost(() => turns.closeStale().map((t) => ({ address: this.service.sessionAddress(t.sessionId), turnSeq: t.turnSeq })))
      } catch (e) {
        console.error(`[mail] closing the turns the last host left failed; the next start tries again: ${errorMessage(e)}`)
      }
    }
    this.sayWhatWasLeftHalfDone()
    const last = this.heartbeat?.read() ?? null
    if (last !== null && this.now() - last > this.o.catchUpAfterMs) {
      this.cutoff = this.now()
      this.catchUpPending = true
    }
    this.stopListening = this.service.onChange((c) => {
      for (const r of c.recipients) this.look(r)
    })
    const loop = (): void => {
      this.stopSweep = this.schedule(this.o.sweepEveryMs, () => {
        void this.sweep().finally(() => {
          if (this.running) loop()
        })
      })
    }
    loop()
    this.watches?.start(this.schedule)
    void this.sweep()
  }

  stop(): void {
    // While the person has not answered for the crowd, the host is still as it was when it started: a restart asks again
    if (!this.crowd) this.heartbeat?.write(this.now())
    this.running = false
    this.watches?.stop()
    this.stopListening?.()
    this.stopSweep?.()
    for (const cancel of this.timers.values()) cancel()
    this.timers.clear()
  }

  /** Something about a session changed that may let its mail go: it came to rest, a card was answered, a limit lifted, it was restored */
  poke(sessionId: string): void {
    if (!this.running) return
    const address = this.service.sessionAddress(sessionId)
    // Something happened to it (the person is using it, say): it is no longer one to ask about, nor one to leave
    this.left.delete(address)
    if (this.crowd?.includes(address)) {
      this.crowd = this.crowd.filter((r) => r !== address)
      if (this.crowd.length === 0) this.crowd = null
      this.crowdChanged()
    }
    this.look(address)
  }

  /**
   * The safety net (§5): every mailbox with mail waiting is looked at, whatever an event missed, and retention runs.
   * Resolves when each has been tried once
   */
  async sweep(): Promise<void> {
    if (!this.running) return
    try {
      this.service.sweep()
    } catch (e) {
      console.error(`[mail] retention failed; it runs again at the next sweep: ${errorMessage(e)}`)
    }
    const now = this.now()
    // The host itself may have been away without stopping (the computer asleep): the same rule as after a stop
    if (this.lastSweepAt !== null && now - this.lastSweepAt > this.o.catchUpAfterMs) {
      this.cutoff = now
      this.catchUpPending = true
    }
    this.lastSweepAt = now
    try {
      this.watches?.due(now)
    } catch (e) {
      console.error(`[mail] the watches' sweep failed; it runs again at the next one: ${errorMessage(e)}`)
    }
    try {
      this.reminders?.sweep()
    } catch (e) {
      console.error(`[mail] the reminders' sweep failed; it runs again at the next one: ${errorMessage(e)}`)
    }
    this.moveOnWorkOfGoneSessions()
    const recipients = this.records.dueRecipients().filter(this.here)
    if (this.catchUpPending) {
      this.catchUpPending = false
      await this.catchUp(recipients)
    } else await this.processAll(recipients)
    // Mail not due yet (moved at ready, or a debounce no event will end) is looked at when it is
    for (const r of recipients) this.look(r)
    // After the catch-up, so a host that stops while the crowd waits is read as it was when it started (a restart asks again)
    if (!this.crowd) this.heartbeat?.write(now)
  }

  /** Every mailbox once; the sleeping sessions this wakes are resumed two at a time, as in the catch-up (§7.9) */
  private async processAll(recipients: string[]): Promise<void> {
    const asleep: string[] = []
    const rest: string[] = []
    for (const recipient of recipients) {
      const party = parseAddress(recipient)
      const state = party?.kind === 'session' ? this.sessions.receiver(party.sessionId) : null
      if (state?.kind === 'ready' && !state.live) asleep.push(recipient)
      else rest.push(recipient)
    }
    await Promise.all([...rest.map((r) => this.process(r)), this.wakeInOrder(asleep)])
  }

  /**
   * The first sweep after the host was off a long while (§7.9). Everything that came due while it was down is one batched wake
   * per receiver, as always. Sessions that are awake take their mail at once, except old plain news that would start a turn of its own
   * (`skipOldWake`). A sleeping one is woken only for mail that needs it,
   * the person's threads first, then the ones with a question waiting, then the rest, two at a time. Past `crowdOver` of them
   * nobody is woken: the Inbox asks once (`crowdWaiting`, `answerCrowd`)
   */
  private async catchUp(recipients: string[]): Promise<void> {
    const asleep: { recipient: string; rank: number }[] = []
    const awake: string[] = []
    for (const recipient of recipients) {
      const party = parseAddress(recipient)
      if (party?.kind !== 'session') continue
      const state = this.sessions.receiver(party.sessionId)
      if (state.kind === 'ready' && !state.live) {
        const d = this.service.drain(recipient, { skip: this.skipOld })
        if (d.messageIds.length > 0) asleep.push({ recipient, rank: d.immediate ? 0 : d.needsReply ? 1 : 2 })
      } else awake.push(recipient)
    }
    asleep.sort((a, b) => a.rank - b.rank)
    if (asleep.length > this.o.crowdOver) {
      this.crowd = asleep.map((a) => a.recipient)
      this.crowdChanged()
    } else await this.wakeInOrder(asleep.map((a) => a.recipient))
    await Promise.all(awake.map((r) => this.process(r)))
  }

  private async wakeInOrder(recipients: string[]): Promise<void> {
    for (let i = 0; i < recipients.length; i += this.o.resumeAtOnce) {
      await Promise.all(recipients.slice(i, i + this.o.resumeAtOnce).map((r) => this.process(r)))
    }
  }

  /** How many sleeping sessions are waiting for the person to say whether to wake them (§7.9); zero when nobody is asking */
  crowdWaiting(): number {
    return this.crowd?.length ?? 0
  }

  /** The person's answer: wake them (two at a time, the ones with the most pressing mail first), or leave them for their next turn */
  async answerCrowd(wake: boolean): Promise<void> {
    const crowd = this.crowd
    this.crowd = null
    if (!crowd) return
    this.crowdChanged()
    if (!wake) {
      for (const r of crowd) this.left.add(r)
      return
    }
    await this.wakeInOrder(crowd)
  }

  /**
   * Whether an address is this host's to deliver to and to settle: not a session on another host (`across`), a linked machine's
   * child included, which its own host serves. This host's list does not have it, which is not its being gone (#2164)
   */
  private readonly here = (address: string): boolean => !this.across?.(address)

  /** For a session in the crowd or left for its next turn: everything but the person's words written since the host came back */
  private readonly skipUnlessPersonSince = (message: MailRow, row: RecipientRow): boolean =>
    !isPerson(message.sender) || (this.cutoff !== null && row.dueAt <= this.cutoff)

  /** What a host that was off a long while does not wake a sleeping session for (`cutoff`): what came due before and needs no one */
  private readonly skipOld = (message: MailRow, row: RecipientRow): boolean =>
    this.cutoff !== null && row.dueAt <= this.cutoff && !needsReceiver(message)

  /**
   * `skipOld` for a session whose process runs: only what would start a turn of its own. Its quiet mail still goes into the process
   * (no turn), and a message that needs the receiver is never skipped. A resume is not a turn (#1951)
   */
  private readonly skipOldWake = (message: MailRow, row: RecipientRow): boolean => this.skipOld(message, row) && wakesMessage(message)

  /**
   * A session that left the host's list without telling the mailbox (the host stopped between the trash move and `partyGone`, or the call
   * failed) still holds watched mail: it is settled now (§7.7). Cheap: only the parties of watched rows not settled
   */
  private moveOnWorkOfGoneSessions(): void {
    for (const address of this.records.openParties().filter(this.here)) {
      const party = parseAddress(address)
      if (party?.kind !== 'session' || this.sessions.receiver(party.sessionId).kind !== 'gone') continue
      try {
        this.service.stops.partyGone(address)
      } catch (e) {
        console.error(`[mail] ${address}: the work it held could not be moved on (${errorMessage(e)})`)
      }
    }
  }

  /** The tool did not take the wake: tried again after a wait that doubles, or held for the person when it has failed too often */
  private failedTry(recipient: string, messageIds: readonly string[], error: string): void {
    const attempts = this.records.attemptsOf(recipient, messageIds)
    if (attempts >= this.o.maxAttempts) {
      this.records.transaction(() => {
        this.records.failedTry(recipient, messageIds, error, this.now())
        this.service.holds.hold(recipient, messageIds.map((messageId) => ({ messageId, reason: 'failed' })))
      })
      this.tellHeldFailed(recipient, messageIds, error)
      return
    }
    const retryIn = Math.min(this.o.maxRetryMs, this.o.retryBaseMs * 2 ** Math.max(0, attempts - 1))
    this.records.transaction(() => this.records.failedTry(recipient, messageIds, error, this.now() + retryIn))
    this.look(recipient)
  }

  /**
   * A note or task that could not be delivered tells its session sender, quietly (#2258): no report comes for a note, and none for a task until
   * the person sends it again, so this is how the sender learns of it and can tell the person at its next turn (a task given again until it is held,
   * #2385). The person's Inbox holds it. Best effort: the hold is committed already, and a notice that fails is logged, never the hold's failure
   */
  private tellHeldFailed(recipient: string, messageIds: readonly string[], error: string): void {
    for (const id of messageIds) {
      try {
        const m = this.records.message(id)
        if (!m || !(isSendNote(m) || m.kind === 'task') || parseAddress(m.sender)?.kind !== 'session') continue
        this.service.notice(m.sender, {
          body: `Your ${m.kind === 'task' ? 'task' : 'note'} ${id} to ${this.service.labelOf(recipient)} could not be delivered (${oneLineText(error, 200)}). It is held in the person's Inbox, where they can send it again or dismiss it.`,
          facts: { quiet: true, heldFailed: { message: id, to: recipient } },
          dedupeKey: `heldfailed:${id}:${recipient}`,
        })
      } catch (e) {
        console.error(`[mail] ${recipient}: its sender could not be told that ${id} failed (${errorMessage(e)})`)
      }
    }
  }

  /**
   * The tool failed a wake after the wait for it ran out and the wake was counted as taken (§7.6.2). Counted as taken, the mail was
   * delivered and read; failed, it must not stay so. It is not sent again by itself, though: a failure told this late (the session was
   * stopped or closed, a turn that took the input among others ended in an error) does not prove the tool never ran it, and sending
   * work twice is worse than asking. So it is treated as a restart's uncertain delivery (§7.6.5, `HeldMail.deliveryFailedLate`): unread
   * and undelivered again, held `uncertain` for the person (Inbox: Send again), said in the thread to the sender and in the receiver's
   * conversation, and never sent again by itself, unless it is news that starts no work. Only the receipts that wake delivered:
   * mail delivered again since by another wake, handled, or held is left alone
   */
  private takeBack(recipient: string, messageIds: readonly string[], deliveredAt: number, cause: Error): void {
    console.error(`[mail] ${recipient}: the tool failed a wake after it had been counted as taken (${errorMessage(cause)}); not sent again by itself`)
    const { held } = this.service.holds.deliveryFailedLate(recipient, messageIds, deliveredAt)
    const party = parseAddress(recipient)
    if (held > 0 && party?.kind === 'session') {
      const n = held === 1 ? 'A delivery' : `${held} deliveries`
      this.sessions.note(party.sessionId, `${n} may have reached you although the tool reported a failure, and was not sent again: the Inbox has Resend and Dismiss`)
    }
  }

  /** A delivery the previous host left half done is held or sent again (`reconcileInterrupted`), and the receiver is told when it is held */
  private sayWhatWasLeftHalfDone(): void {
    try {
      for (const { recipient, held } of this.service.holds.reconcileInterrupted()) {
        const party = parseAddress(recipient)
        if (held > 0 && party?.kind === 'session') {
          const n = held === 1 ? 'A delivery' : `${held} deliveries`
          this.sessions.note(party.sessionId, `${n} may not have arrived when Centralu restarted, and was not sent again: the Inbox has Resend and Dismiss`)
        }
      }
    } catch (e) {
      console.error(`[mail] could not look at what the last host left half done: ${errorMessage(e)}`)
    }
  }

  /** Looks at a mailbox: now if its mail is due, else when it is */
  private look(recipient: string): void {
    if (!this.running) return
    const party = parseAddress(recipient)
    // The person reads in the Inbox and an app takes mail from slice 7: neither is woken
    if (party?.kind !== 'session') return
    const now = this.now()
    // Mail already due is delivered now; mail that falls due later is looked at then
    if (this.records.hasDue(recipient, now)) void this.process(recipient)
    this.lookLater(recipient, now)
  }

  /** Looks at a mailbox again when its next mail falls due: what the sweep and an event leave for later (a move's rows, a debounce) */
  private lookLater(recipient: string, now: number): void {
    const due = this.records.nextDue(recipient, now)
    if (due === null) return
    this.timers.get(recipient)?.()
    this.timers.delete(recipient)
    const fire = (): void => {
      this.timers.delete(recipient)
      // A timer may run a moment before the clock reaches its time (Node's do): the mail is not due yet, and a look now would find nothing and leave
      // it to the sweep, a minute on
      const early = due - this.now()
      if (early > 0) this.timers.set(recipient, this.schedule(early, fire))
      else void this.process(recipient)
    }
    this.timers.set(recipient, this.schedule(due - now, fire))
  }

  /** Delivers to one mailbox what is due, once, if the receiver can take it now */
  async process(recipient: string): Promise<void> {
    if (!this.running) return
    const party = parseAddress(recipient)
    if (party?.kind !== 'session') return
    // In the crowd the person has not answered for, or told to be left for its next turn: not woken by what came before that, but
    // by the person's own words since (they wrote to it)
    const waiting = !!this.crowd?.includes(recipient) || this.left.has(recipient)
    if (this.inFlight.has(recipient)) {
      this.again.add(recipient)
      return
    }
    this.inFlight.add(recipient)
    try {
      await this.deliverOnce(recipient, party.sessionId, waiting)
    } catch (e) {
      console.error(`[mail] ${recipient}: delivery failed (${errorMessage(e)})`)
    } finally {
      this.inFlight.delete(recipient)
      // Mail that falls due after this one is looked at when it does: the timer that ran this was its only look (a turn it joins may not end soon).
      // A timer this pass set (the wake gap) is kept
      if (this.again.delete(recipient)) this.look(recipient)
      else if (!this.timers.has(recipient)) this.lookLater(recipient, this.now())
    }
  }

  private async deliverOnce(recipient: string, sessionId: string, waiting: boolean): Promise<void> {
    const state = this.sessions.receiver(sessionId)
    // Held, not lost: a session that comes to rest, answers its card, or is restored pokes it again
    if (state.kind !== 'ready') return

    /*
     * Revalidated in the transaction that writes the attempt (§7.5): what was read since is not sent, and nothing left sends
     * nothing. Whether to go ahead is decided before the attempt is written: a try that is not made leaves no trace
     */
    const now = this.now()
    const plan = this.records.transaction(() => {
      // Mail held back for a long stop waits for the session's next turn whether or not its process runs: a resume is not a turn (#1951). A turn running takes it
      const skip = waiting ? this.skipUnlessPersonSince : state.joins ? undefined : state.live ? this.skipOldWake : this.skipOld
      const drain = (skipping: typeof skip | undefined) => this.service.drain(recipient, { ...(skipping ? { skip: skipping } : {}), ...(state.joins ? { joining: true } : {}) })
      let drained = drain(skip)
      // A live session that other mail wakes takes it with the wake. A sleeping one was just resumed for what needs it, and the rest waits (§7.9)
      if (!waiting && state.live && this.cutoff !== null && drained.wake) drained = drain(undefined)
      this.service.holds.hold(recipient, drained.heldBack)
      if (drained.messageIds.length === 0) return { drained, go: false as const, waitMs: 0 }
      // Mail that wakes goes at most every 30 s, but the person's words and urgent mail do not wait (§7.9); mail joining a turn wakes nothing. Nor
      // does a delegation tool's task once the last wake's turn is over: held for the turn's end, it goes when that turn ends, as the tool's direct send would (§10.6.2)
      const goesAtTurnEnd = this.delegatedTask(drained) !== undefined && this.turns?.current(sessionId) === undefined
      if (drained.wake && !drained.immediate && !state.joins && !goesAtTurnEnd) {
        const gap = (this.lastWake.get(recipient) ?? -Infinity) + this.o.minWakeGapMs - now
        if (gap > 0) return { drained, go: false as const, waitMs: gap }
      }
      // Quiet mail goes into a process that takes it; asleep, or in a tool that cannot, it waits for the next wake, which carries it
      if (!drained.wake && !state.quiet) return { drained, go: false as const, waitMs: 0 }
      this.records.markAttempt(recipient, drained.messageIds, now)
      return { drained, go: true as const, waitMs: 0 }
    })
    if (!plan.go) {
      if (plan.waitMs > 0) this.later(recipient, plan.waitMs)
      return
    }
    const { drained } = plan
    const quiet = !drained.wake
    const joins = state.joins === true

    // A turn mail starts is known before the session's first event of it, and forgotten if the tool does not take the input
    const turn = quiet || joins ? undefined : this.turns?.begin(sessionId, { workMessage: drained.workMessage, starter: this.starterOf(drained) })
    const cancelTurn = () => {
      if (turn !== undefined) this.turns?.cancel(sessionId, turn)
    }
    const delivered: { at?: number } = {}
    const shown = quiet ? undefined : this.shownOf(drained)
    const inputId = joins ? randomUUID() : undefined
    const depth = Math.max(0, ...drained.messageIds.map((id) => this.records.message(id)?.facts.agentDepth ?? 0))
    // The tool took it (§7.6): delivered, and read for what went in whole. Once, as the tool takes it (`MailInput.taken`), else when `deliver` returns
    const taken = () => {
      if (delivered.at !== undefined) return
      const deliveredAt = this.now()
      delivered.at = deliveredAt
      this.records.transaction(() => {
        // Delivered in the turn this began, or quietly into the one running (§8.2): the rows name it, which the pair's count and a request's end read
        this.records.markDelivered(recipient, drained.messageIds, deliveredAt, turn ?? this.turns?.current(sessionId)?.turnSeq ?? null)
        this.records.markRead(recipient, drained.inline, deliveredAt)
      })
      const given = this.joined.get(recipient)
      if (inputId && given) this.joined.set(recipient, given.map((g) => (g.id === inputId ? { ...g, at: deliveredAt } : g)))
      if (!quiet && !joins) this.lastWake.set(recipient, this.now())
      // The person wrote to it and it took the words: it is no longer waiting for an answer about the crowd
      if (waiting) {
        this.left.delete(recipient)
        this.crowd = this.crowd?.filter((r) => r !== recipient) ?? null
        if (this.crowd?.length === 0) this.crowd = null
        this.crowdChanged()
      }
      // Last, so a warning that cannot be written leaves the delivery's own bookkeeping done. A join too: a task it carries is counted (`pairTurnsSince`)
      if (!quiet) this.warnIfRunning(recipient, drained.messageIds, deliveredAt)
    }
    // Not taken after all: no turn holds it, nor waits to run it
    const forget = () => {
      if (!inputId) return
      for (const inputs of [this.joined, this.queued]) {
        const rest = inputs.get(recipient)?.filter((g) => g.id !== inputId) ?? []
        if (rest.length > 0) inputs.set(recipient, rest)
        else inputs.delete(recipient)
      }
    }
    if (inputId) this.joined.set(recipient, [...(this.joined.get(recipient) ?? []), { id: inputId, ids: drained.messageIds, take: taken }])
    try {
      await this.sessions.deliver(sessionId, { text: drained.text, quiet, line: drained.line, listed: drained.listed, wanted: () => drained.messageIds.some((id) => this.records.recipient(id, recipient)?.settled !== 'withdrawn'), ...(joins ? { joins, id: inputId } : {}), ...(shown ? { shown } : {}), ...(depth ? { depth } : {}), taken }, (e) => {
        cancelTurn()
        // The tool never ran it: no turn after takes it either
        forget()
        if (delivered.at !== undefined) this.takeBack(recipient, drained.messageIds, delivered.at, e)
      })
    } catch (e) {
      // Taken already: what failed after it is not the delivery's, and giving the mail again could run the work twice
      if (delivered.at !== undefined) return void console.error(`[mail] ${recipient}: after the tool took the mail: ${errorMessage(e)}`)
      cancelTurn()
      forget()
      if (e instanceof MailNotAtRest) {
        this.records.takeBack(recipient, drained.messageIds)
        return
      }
      this.failedTry(recipient, drained.messageIds, errorMessage(e))
      return
    }
    taken()
  }

  /**
   * What the tool said of the inputs given the recipient (docs/plans/mailbox.md §10.6.3). At a turn's end, mail given into it that the turn did not take
   * is still queued in the tool, to run as a turn after: its rows leave that turn (no turn yet), so neither that turn's last response nor its stop
   * answers or releases it, and a queued one a later turn takes in is that turn's. A task a finished turn took in while it ran is given again at rest
   * (#2369). At an opening, the queued mail it runs for is the new turn's, and that mail started it, as a wake does: its starter is that mail's
   * (`starterOf`), which the pair's warning counts (§7.5). What was given into a turn is known in memory only: after a host restart, a turn's end
   * answers or files that mail as its rows say
   */
  turnInputs(recipient: string, turn: TurnInputs): void {
    const party = parseAddress(recipient)
    const sessionId = party?.kind === 'session' ? party.sessionId : null
    const current = sessionId === null ? null : (this.turns?.current(sessionId)?.turnSeq ?? null)
    const queued = this.queued.get(recipient) ?? []
    const named = 'opened' in turn ? turn.opened : turn.took
    if ('took' in turn) {
      // An input the turn folded in, named in its result before the tool says it took it (Claude Code): taken now, as this turn's
      if (Array.isArray(named)) for (const g of this.joined.get(recipient) ?? []) if (g.at === undefined && named.includes(g.id)) g.take()
      const given = this.joined.get(recipient) ?? []
      const claimed = this.claims.get(recipient)
      this.joined.delete(recipient)
      this.claims.delete(recipient)
      // Taken all (or none can be told): nothing waits in the tool any more
      if (!Array.isArray(named)) return void this.queued.delete(recipient)
      const left = given.filter((g) => !named.includes(g.id))
      if (left.length > 0) this.records.fileInTurn(recipient, left.flatMap((g) => g.ids), null)
      queued.push(...left)
      /*
       * A task the turn took in while it ran came after the work that turn was doing began, so that turn's end does not answer it (#2369): it is
       * given again at rest, its frame saying it came during the turn before, so a model that did it says so instead of doing it twice. A turn
       * stopped keeps it, so its giver is told of the stop; a turn cut to be continued keeps it for the turn that continues
       */
      const now = this.now()
      if (turn.finished) for (const g of given) if (g.at !== undefined && named.includes(g.id)) this.records.undeliver(recipient, g.ids.filter((id) => this.records.message(id)?.kind === 'task' && !claimed?.has(id)), g.at, { at: now })
    }
    const ran = queued.filter((q) => named?.includes(q.id))
    const ids = ran.flatMap((q) => q.ids)
    if (ids.length > 0) this.records.fileInTurn(recipient, ids, current)
    if (ids.length > 0 && 'opened' in turn && sessionId !== null) {
      const workMessage = ids.find((id) => this.records.message(id)?.kind === 'task') ?? null
      this.turns?.openedFor(sessionId, { workMessage, starter: this.starterOf({ workMessage, messageIds: ids }) })
    }
    const still = queued.filter((q) => !ran.includes(q))
    if (still.length > 0) this.queued.set(recipient, still)
    else this.queued.delete(recipient)
  }

  /**
   * The receiver says its running turn does task `id` (`mail handled`, #2493): that turn's end answers it with its report, and does not give it again.
   * One given again and waiting is delivered into that turn. False when it cannot be: not an open task of the receiver's, held, queued in its tool
   * for a turn after, or no turn of the receiver's is running
   */
  claim(recipient: string, id: string): boolean {
    const party = parseAddress(recipient)
    const turn = party?.kind === 'session' ? this.turns?.current(party.sessionId) : undefined
    const row = this.records.recipient(id, recipient)
    const open = this.records.message(id)?.kind === 'task' && row?.settled === null && (row.held === null || row.held === 'released')
    if (!turn || !row || !open || this.queuedFor(recipient).has(id)) return false
    if (row.deliveredAt === null) this.records.markDelivered(recipient, [id], this.now(), turn.turnSeq)
    // Its input stays as it was given, so a turn that did not take that input still leaves it queued for the turn after; one that took it does not give it again
    this.claims.set(recipient, new Set([...(this.claims.get(recipient) ?? []), id]))
    return true
  }

  /** The messages given the recipient that its tool holds queued for a turn after (`turnInputs`): no turn's last response answers them yet */
  queuedFor(recipient: string): ReadonlySet<string> {
    return new Set((this.queued.get(recipient) ?? []).flatMap((q) => q.ids))
  }

  /** The work a wake starts when a delegation tool sent it (`MailInput.task`): its task, else a send tool's note, which is no one's work (#2258) */
  private delegatedTask(drained: Pick<DrainResult, 'workMessage' | 'messageIds'>): { senderId: string; text: string; messageId: string } | undefined {
    const work = drained.workMessage === null ? undefined : this.records.message(drained.workMessage)
    const m = drained.workMessage === null ? drained.messageIds.map((id) => this.records.message(id)).find((n) => n !== undefined && isSendNote(n)) : work?.kind === 'task' && SEND_ORIGINS.has(work.origin ?? '') ? work : undefined
    const from = m && parseAddress(m.sender)
    return m && from?.kind === 'session' ? { senderId: from.sessionId, text: m.body, messageId: m.id } : undefined
  }

  /** What the receiver's conversation shows as a session's message (`MailInput.shown`): the delegated task, else a card's notice, from its session */
  private shownOf(drained: Pick<DrainResult, 'workMessage' | 'messageIds'>): MailInput['shown'] {
    const alone = drained.messageIds.length === 1
    const task = this.delegatedTask(drained)
    if (task) return { ...task, alone }
    for (const id of drained.messageIds) {
      const m = this.records.message(id)
      const about = m?.facts.card ? parseAddress(m.facts.card.session) : undefined
      if (m && about?.kind === 'session') return { senderId: about.sessionId, text: m.body, alone, messageId: id }
    }
    return undefined
  }

  /**
   * The message that starts the turn a wake begins (§8.2): its work message, else the person's words when it carries them (the person's word counts
   * toward no warning, §7.5), else its first item
   */
  private starterOf(drained: Pick<DrainResult, 'workMessage' | 'messageIds'>): string | null {
    return drained.workMessage ?? drained.messageIds.find((id) => isPerson(this.records.message(id)?.sender ?? '')) ?? drained.messageIds[0] ?? null
  }

  /**
   * One quiet mail to the person when mail between sessions runs on with no word from them (#2014, §7.5): for each pair of this turn's receiver and
   * a session whose mail it carries, past `warnPairTurns` in the hour, and for the host past `warnHostTurns`. At most one per clock hour each (its dedupe key
   * names the hour); nothing is held, deferred or refused for it, and it wakes no session
   */
  private warnIfRunning(recipient: string, messageIds: readonly string[], now: number): void {
    if (!this.turns) return
    const senders = new Set(messageIds.flatMap((id) => {
      const sender = this.records.message(id)?.sender
      return sender !== undefined && sender !== recipient && senderKind(sender) === 'session' ? [sender] : []
    }))
    for (const sender of senders) {
      const turns = this.turns.pairTurns(recipient, sender)
      if (turns <= this.o.warnPairTurns) continue
      const pair = [recipient, sender].sort()
      this.service.notice(PERSON, {
        body: WARNING_TEXT.pair(this.service.labelOf(pair[0] ?? recipient), this.service.labelOf(pair[1] ?? sender), turns),
        facts: { pairTurns: { sessions: pair, turns } },
        dedupeKey: hourlyKey(`pairturns:${pair.join('|')}`, now),
      })
    }
    const host = this.turns.hostTurns()
    // The key an earlier build's notice of its cap used: one line an hour whichever build writes it
    if (host > this.o.warnHostTurns) this.service.notice(PERSON, { body: WARNING_TEXT.host(host), facts: { hostCap: true }, dedupeKey: hourlyKey(`hostcap:${PERSON}`, now) })
  }

  /** The question about sleeping sessions came up, or was answered or went away: the Inbox is told */
  private crowdChanged(): void {
    this.service.announce()
  }

  /** Looks at the mailbox again after `ms` */
  private later(recipient: string, ms: number): void {
    this.timers.get(recipient)?.()
    this.timers.set(
      recipient,
      this.schedule(ms, () => {
        this.timers.delete(recipient)
        void this.process(recipient)
      }),
    )
  }
}
