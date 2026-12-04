import { TurnOrigin } from '@cc/protocol'
import type { StoredMessage } from '@cc/protocol'
import type { Store } from '../dev-services/store.js'
import type { AgentRunWait } from './app-agents.js'
import { asObj, tryParseJson } from '../json-value.js'
import { isHubSender } from './hub-sender.js'
import { isSessionId } from '../mail/address.js'
import type { AgentStartRecord } from './agent-start-record.js'

/** One ask_project call's work in the target project (#371 part B) — see `ChildOwnership.delegations` */
export type Delegation = {
  callerId: string
  /** The delegated session, in the target project */
  sessionId: string
  target: { id: string; name: string; path: string }
  wait: AgentRunWait
  /** The turn's outcome, never rejecting */
  outcome: Promise<{ ok: true; answer?: string } | { ok: false; error: string }>
  readonly settled: boolean
  /** What the delegated session waits on, when it waits on the person */
  notice(): string | undefined
  /** Ends the wait and interrupts the turn */
  stop(why: string): void
  /** A child start_agent started in the caller's own project (#561), rather than ask_project's delegated session */
  agent?: boolean
  /** How many of the caller's calls are waiting on it right now (`awaitAgent`, `awaitDelegation`) */
  waiters?: number
  /** The owner's calls waiting on it now, ended when a handoff gives it to another session (#693) */
  leaving?: Set<() => void>
}

/**
 * Whose a turn is (#1377), as a hub is told of a turn's end (`LinkedReports`): the person's or the work's. `wrote`: the person's message went
 * into a turn of the work. `cut`: an update of Centralu cut the turn and Centralu continued it (#1966)
 */
export type TurnStarter = { by: 'person' | 'work'; wrote?: true; cut?: true }
/** What a message of the work that starts a turn is: a caller's own, a report or notice about another session (Centralu's), or an app's */
type TurnSource = 'caller' | 'report' | 'app'
type Entry = { id: string; by: 'person' | 'work'; source: TurnSource; origin?: TurnOrigin; from?: string; unowned?: true }
/**
 * The entry a user row is, when it went in under an input id (#1639): the person's when no one else is named on it. A first prompt and the
 * words read back from the tool's own record (`transcript`) carry none
 */
function entryOf(row: StoredMessage): Entry | undefined {
  const p = asObj(row.payload)
  if (row.role !== 'user' || typeof p.inputId !== 'string') return undefined
  const work = p.from !== undefined || p.fromApp !== undefined || p.fromScript !== undefined
  const hub = TurnOrigin.safeParse({ seq: row.seq, from: p.from })
  const from = asObj(p.from).sessionId
  return {
    id: p.inputId, by: work ? 'work' : 'person', source: p.relayed === true ? 'report' : p.fromApp !== undefined ? 'app' : 'caller',
    ...(hub.success && isHubSender(hub.data.from.sessionId) ? { origin: hub.data } : {}),
    ...(isSessionId(from) ? { from } : from !== undefined ? { unowned: true as const } : {}),
  }
}
/**
 * Whose a turn is, as the mailbox is told it (`TurnStart`): `cli`, it ran for no message (a mail wake, a compact, background tasks ended); `from`, the
 * session whose message of the work it ran for
 */
type Decided = { turn: TurnStarter; cli: boolean; source: TurnSource; from?: string; unowned?: true }
/**
 * Whose a turn that ran for these messages is (#1377): the work's if any is (the work's instruction is in it), with the person's noted
 * (`wrote`), and its source the first of the work's; else the person's; none, the CLI's own (the work's)
 */
function starterFor(ran: readonly Entry[]): Decided {
  const work = ran.find((e) => e.by === 'work')
  if (!work) return ran.length ? { turn: { by: 'person' }, cli: false, source: 'caller' } : { turn: { by: 'work' }, cli: true, source: 'caller' }
  return { turn: { by: 'work', ...(ran.some((e) => e.by === 'person') ? { wrote: true as const } : {}) }, cli: false, source: work.source, ...(work.from ? { from: work.from } : {}), ...(work.unowned ? { unowned: true as const } : {}) }
}
/**
 * Where a session's turns began (#1604, #1812), in `turn_span:<session>`, so a hub reads a turn's words after the next began, also across a
 * host swap. `starts`: the last `TURN_STARTS_KEPT` starts, kept beside `latest` and `previous`, which older builds read
 */
const turnSpanKey = (sessionId: string) => `turn_span:${sessionId}`
const TURN_STARTS_KEPT = 8
type TurnSpan = { latest?: { since: number; ended?: true }; previous?: { since: number }; starts?: readonly number[] }
function readTurnSpan(raw: string | null): TurnSpan {
  if (raw === null) return {}
  const p = asObj(tryParseJson(raw))
  const [l, before] = [asObj(p.latest), asObj(p.previous)]
  const latest = typeof l.since === 'number' ? { since: l.since, ...(l.ended === true ? { ended: true as const } : {}) } : undefined
  const previous = typeof before.since === 'number' ? { since: before.since } : undefined
  const listed: unknown[] = Array.isArray(p.starts) ? p.starts : []
  const starts = listed.filter((s): s is number => typeof s === 'number')
  const kept = latest && starts.length === listed.length && starts.at(-1) === latest.since
  return { ...(latest ? { latest } : {}), ...(previous ? { previous } : {}), ...(kept ? { starts } : {}) }
}
/** The turn starts a span keeps, oldest first: its list, or the two a build before it kept */
function startsOf(span: TurnSpan): readonly number[] {
  return span.starts ?? [span.previous?.since, span.latest?.since].filter((s): s is number => s !== undefined)
}

/** What one owner change moves (`ChildOwnership.moveOwner`), as the session manager chose it */
export type OwnerMove = {
  /** The child sessions that move, in the order the handoff note lists them */
  sessions: readonly string[]
  /** The original's start_agent requests still open that move with it */
  starts: readonly AgentStartRecord[]
}

type OwnershipStore = Pick<Store, 'children' | 'settings' | 'mailbox' | 'messages'>

/**
 * Who owns a child session's work (#428): the delegations and start requests a session made, and what a handoff gave away. A change with a
 * store mirror writes it here; a handoff's move of what only memory holds is `moveOwner`, the stored move `Store.moveChildren`
 */
export class ChildOwnership {
  /**
   * Whose the running turn is, by session (#1377): guessed as it starts (`turnStarted`), decided by the inputs the tool names (`turnNamed`),
   * read at its end. Memory only: a host that takes a session over mid-turn reads its turn as the work's
   */
  private readonly starters = new Map<string, Decided>()
  /** Sessions whose running turn an update cut and Centralu continued (#1966): the turn's end carries it, once. Memory only */
  private readonly continuedCuts = new Set<string>()
  /** Running turns whose opening input the tool named (`turnNamed`); one not named is decided by the inputs its end names */
  private readonly named = new Set<string>()
  /**
   * ask_project's delegations still owed to their caller (#371 part B) — `<caller session>><target project>><target session>` -> the
   * delegation. One per chosen session at a time: a second task while the first runs is refused, and a call with no task waits
   * on this one. Removed once the caller has read the outcome; an outcome nobody comes back for goes with the caller.
   */
  private readonly runs = new Map<string, Delegation>()
  readonly delegations: ReadonlyMap<string, Delegation> = this.runs
  /**
   * start_agent requests whose card stands or stood (#673) — request id -> the request. A card outlives the call's bound: the call answers
   * "pending" with the request id as a handle, the card stays until the person answers, and an approval starts the child then. Mirrored in
   * the store's `agent_start_requests` while it stands, so the next host raises it again (`resumeAgentStart`). Kept after it ends, for
   * agent_session on the handle, until the caller goes.
   */
  private readonly starts = new Map<string, AgentStartRecord>()
  readonly agentStarts: ReadonlyMap<string, AgentStartRecord> = this.starts
  /**
   * What a handoff gave away (#693): child session or start request id -> the original and the session that took over.
   * An original that stays (a handoff that keeps it) and asks about one of them is told where it went, rather than "not
   * a session this session started". Live only, like the delegations it explains; goes when either session is deleted.
   */
  private readonly given = new Map<string, { from: string; to: string }>()
  readonly handedOver: ReadonlyMap<string, { from: string; to: string }> = this.given
  constructor(private readonly store: OwnershipStore) {}

  /** The session is deleted: nothing kept of its turns (for a hub that followed them) is kept (`purgeSession` removes the same keys by their shape) */
  forgetTurns(sessionId: string): void {
    this.store.settings.deleteAppSetting(turnSpanKey(sessionId))
    this.starters.delete(sessionId)
    this.named.delete(sessionId)
  }
  /**
   * A turn began after row `seq` of the session's record: the turn's own text is every row after it (#1604). Kept for every session, not only
   * one a hub follows: a stop notice quotes the stopped turn's words, never the turn before's (#1946)
   */
  noteTurnStart(sessionId: string, seq: number): void {
    this.store.settings.updateAppSetting(turnSpanKey(sessionId), (raw) => {
      const was = readTurnSpan(raw)
      const starts = [...startsOf(was), seq].slice(-TURN_STARTS_KEPT)
      return JSON.stringify({ latest: { since: seq }, ...(was.latest ? { previous: { since: was.latest.since } } : {}), starts })
    })
  }
  /**
   * The turn ended: its words are settled, and the turn after it begins where they stop (`turnRows`). Also where the process that ran the
   * turn is gone (#1604): this host started with no process for a session the last one left mid-turn, so that turn never sends its end, and
   * its words are those said so far (or none), never the turn before's
   */
  noteTurnEnd(sessionId: string): void {
    const key = turnSpanKey(sessionId)
    const raw = this.store.settings.appSetting(key)
    if (raw === null || readTurnSpan(raw).latest?.ended) return
    this.store.settings.updateAppSetting(key, (current) => {
      const was = readTurnSpan(current)
      return was.latest ? JSON.stringify({ ...was, latest: { ...was.latest, ended: true } }) : (current ?? '{}')
    })
  }
  /**
   * The rows of the last turn that ended (#1604): the latest when it has ended, else the one before it up to where the latest began. `since`
   * (#1812): the turn that began after that row, while it is a start kept. Undefined when no turn was seen to begin
   */
  turnRows(sessionId: string, since?: number): { after: number; through?: number } | undefined {
    const span = readTurnSpan(this.store.settings.appSetting(turnSpanKey(sessionId)))
    const kept = startsOf(span)
    if (since !== undefined && kept.includes(since)) {
      const next = kept.find((s) => s > since)
      return next === undefined ? { after: since } : { after: since, through: next }
    }
    if (span.latest?.ended) return { after: span.latest.since }
    if (span.latest && span.previous) return { after: span.previous.since, through: span.latest.since }
    return span.latest ? { after: span.latest.since } : undefined
  }
  /** The rows of the turn that began last, ended or not (#1946): the turn a stop cut, though an update's continue runs on in it */
  latestTurnRows(sessionId: string): { after: number } | undefined {
    const since = readTurnSpan(this.store.settings.appSetting(turnSpanKey(sessionId))).latest?.since
    return since === undefined ? undefined : { after: since }
  }
  /** Whose a turn is is read from the store's user rows (#1639, docs/plans/turn-starter.md "After #1948 step 3"): the session's entries after row `after` */
  private entries(sessionId: string, after: number, inputs?: readonly string[]): Entry[] {
    return this.store.messages.loadUserRowsFrom(sessionId, after).flatMap((row) => {
      const e = entryOf(row)
      return e && (!inputs || inputs.includes(e.id)) ? [e] : []
    })
  }
  /**
   * The entries the tool named, looked up from the oldest turn start kept: a message given that many turns ago is no longer run. Every row while
   * fewer are kept: a message given before the first turn begins is before every start
   */
  private namedEntries(sessionId: string, inputs: readonly string[]): Entry[] {
    const kept = startsOf(readTurnSpan(this.store.settings.appSetting(turnSpanKey(sessionId))))
    return this.entries(sessionId, kept.length < TURN_STARTS_KEPT ? 0 : (kept[0] ?? 0), inputs)
  }

  /** A turn starts (#1377): a first guess until the tool names its inputs (`turnNamed`); docs/plans/turn-starter.md "After #1948 step 3" */
  turnStarted(sessionId: string): void {
    this.named.delete(sessionId)
    this.decide(sessionId, starterFor(this.entries(sessionId, this.store.messages.nextSeq(sessionId) - 2)), false)
  }
  /**
   * The tool names the inputs the turn opening now runs for (#1639, `SessionHandle.turnStartInputs`), once per turn: the rows given under them
   * decide it (`starterFor`); none (a mail wake, a compact, a quiet note, `[]`): the CLI's own. `null`: not an opening, nothing changes.
   * Returns the hub's message it ran for, the last one named (#1604), said with the event that opens it
   */
  turnNamed(sessionId: string, inputs: readonly string[] | null | undefined): TurnOrigin | undefined {
    if (inputs === null || inputs === undefined || this.named.has(sessionId)) return undefined
    this.named.add(sessionId)
    const ran = this.namedEntries(sessionId, inputs)
    this.decide(sessionId, starterFor(ran), true)
    return ran.at(-1)?.origin
  }
  /** Records whose the running turn is; `again`: it was guessed before, and is only recorded when it differs */
  private decide(sessionId: string, decided: Decided, again: boolean): void {
    const was = this.starters.get(sessionId)
    if (again && was && was.turn.by === decided.turn.by && !!was.turn.wrote === !!decided.turn.wrote && was.cli === decided.cli) return
    this.starters.set(sessionId, decided)
  }
  /**
   * The turn ends (#1377): whose it was, kept nowhere after. `taken`: the inputs the tool says the turn took in (`SessionHandle.turnInputs`); undefined
   * when it takes in every message sent to a running turn, null when it cannot tell. A turn whose opening was not named (a card was up, the tool
   * answered without a stream, or this host did not see it begin) is decided by them; `wrote` as docs/plans/turn-starter.md "After #1948 step 3" says
   */
  turnEnded(sessionId: string, taken?: readonly string[] | null): TurnStarter {
    if (!this.named.has(sessionId) && taken?.length) this.turnNamed(sessionId, taken)
    this.named.delete(sessionId)
    const turn: TurnStarter = { ...(this.starters.get(sessionId)?.turn ?? { by: 'work' as const }) }
    this.starters.delete(sessionId)
    if (this.continuedCuts.delete(sessionId)) turn.cut = true
    const began = this.latestTurnRows(sessionId)?.after
    const joined = taken ? this.namedEntries(sessionId, taken) : taken === undefined && began !== undefined ? this.entries(sessionId, began) : []
    if (turn.by === 'work' && joined.some((e) => e.by === 'person')) turn.wrote = true
    this.noteTurnEnd(sessionId)
    return turn
  }
  /** The turn running was cut by an update and continued (#1966): its report says so in one line */
  noteContinuedCut(sessionId: string): void {
    this.continuedCuts.add(sessionId)
  }
  /** The Continue did not go in after all: the turn's end is a stopped turn's, not a continued one's */
  dropContinuedCut(sessionId: string): void {
    this.continuedCuts.delete(sessionId)
  }

  setDelegation(key: string, d: Delegation): void {
    this.runs.set(key, d)
  }
  dropDelegation(key: string, only?: Delegation): void {
    if (only && this.runs.get(key) !== only) return
    this.runs.delete(key)
  }

  addAgentStart(rec: AgentStartRecord): void {
    this.starts.set(rec.req.requestId, rec)
  }
  dropAgentStart(requestId: string): void {
    this.starts.delete(requestId)
  }

  /** A start_agent call whose request a handoff gave away made its child (#693): the child is the new owner's */
  recordHandedOver(id: string, from: string, to: string): void {
    this.given.set(id, { from, to })
  }
  forgetHandedOver(sessionId: string): void {
    for (const [id, h] of [...this.given]) if (id === sessionId || h.from === sessionId || h.to === sessionId) this.given.delete(id)
  }

  /**
   * Moves what `from` owns of the given children to `to`, in memory (#693, #738): its delegations and observer notes on them (their keys name the
   * caller) and the start requests that made them. `moveCards` runs next, for the cards that stand for the moving `starts`; then what moved is
   * recorded as handed over, and the original's calls still waiting on it are ended. The caller has already moved what is stored
   * (`Store.moveChildren`) and the sessions' own `askedBy` and `parentSessionId`. Nothing here awaits, so no event lands in the middle.
   */
  moveOwner(from: string, to: string, move: OwnerMove, moveCards: () => void): void {
    const { sessions, starts } = move
    const moving = new Set(sessions)
    // A delegation's key names its caller (`<caller>><child>`, `<caller>><project>><child>`)
    for (const [key, d] of [...this.runs]) {
      if (d.callerId !== from || !moving.has(d.sessionId)) continue
      this.runs.delete(key)
      d.callerId = to
      this.runs.set(to + key.slice(from.length), d)
    }
    // A start that already made its child: its handle follows the child
    for (const r of this.starts.values()) if (r.req.callerId === from && r.ended && 'childId' in r.ended && moving.has(r.ended.childId)) r.req.callerId = to
    moveCards()
    // The original learns what it no longer follows (#693): a handoff can keep it, and its next agent_session or ask_project about one of these says
    // where it went. Its calls still waiting on one of them end now, with that answer, so the result is read once, by the new session.
    for (const id of [...sessions, ...starts.map((r) => r.req.requestId)]) this.given.set(id, { from, to })
    for (const r of starts) r.detached = true
    for (const d of this.runs.values()) if (d.callerId === to && moving.has(d.sessionId)) for (const leave of [...(d.leaving ?? [])]) leave()
    for (const r of starts) for (const leave of [...(r.leaving ?? [])]) leave()
  }
}

