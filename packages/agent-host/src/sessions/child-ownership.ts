import { TurnOrigin } from '@cc/protocol'
import type { StoredMessage } from '@cc/protocol'
import type { Store } from '../dev-services/store.js'
import { asObj, tryParseJson } from '../json-value.js'
import { isHubSender } from './hub-sender.js'
import type { AgentStartRecord } from './agent-start-record.js'

/** What a turn's end says (`TurnWho`): `cut`, an update of Centralu cut the turn and Centralu continued it (#1966) */
export type TurnStarter = { cut?: true }
type Entry = { id: string; origin?: TurnOrigin }
/**
 * The entry a user row is, when it went in under an input id (#1639), with the hub's session it came from. A first prompt and the words read
 * back from the tool's own record (`transcript`) carry none
 */
function entryOf(row: StoredMessage): Entry | undefined {
  const p = asObj(row.payload)
  if (row.role !== 'user' || typeof p.inputId !== 'string') return undefined
  const hub = TurnOrigin.safeParse({ seq: row.seq, from: p.from })
  return { id: p.inputId, ...(hub.success && isHubSender(hub.data.from.sessionId) ? { origin: hub.data } : {}) }
}
/**
 * Where a session's turns began (#1604), in `turn_span:<session>`, also across a host swap: `latest`, the turn a stop cut (`latestTurnRows`), and
 * `starts`, the last `TURN_STARTS_KEPT`, where the inputs a tool names are looked up (`turnNamed`)
 */
const turnSpanKey = (sessionId: string) => `turn_span:${sessionId}`
const TURN_STARTS_KEPT = 8
type TurnSpan = { latest?: { since: number }; starts?: readonly number[] }
function readTurnSpan(raw: string | null): TurnSpan {
  if (raw === null) return {}
  const p = asObj(tryParseJson(raw))
  const l = asObj(p.latest)
  const latest = typeof l.since === 'number' ? { since: l.since } : undefined
  const listed: unknown[] = Array.isArray(p.starts) ? p.starts : []
  const starts = listed.filter((s): s is number => typeof s === 'number')
  const kept = latest && starts.length === listed.length && starts.at(-1) === latest.since
  return { ...(latest ? { latest } : {}), ...(kept ? { starts } : {}) }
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
 * Who owns a child session's work (#428): the start requests a session made, and what a handoff gave away. A change with a
 * store mirror writes it here; a handoff's move of what only memory holds is `moveOwner`, the stored move `Store.moveChildren`
 */
export class ChildOwnership {
  /** Sessions whose running turn an update cut and Centralu continued (#1966): the turn's end carries it, once. Memory only */
  private readonly continuedCuts = new Set<string>()
  /** Running turns whose opening input the tool named (`turnNamed`), once per turn */
  private readonly named = new Set<string>()
  /** start_agent requests whose card stands or whose worktree is set up (#673), by request id, until each ends */
  private readonly starts = new Map<string, AgentStartRecord>()
  readonly agentStarts: ReadonlyMap<string, AgentStartRecord> = this.starts
  /** What a handoff gave away (#693): child session or start request id -> the original and its heir. Live only */
  private readonly given = new Map<string, { from: string; to: string }>()
  readonly handedOver: ReadonlyMap<string, { from: string; to: string }> = this.given
  constructor(private readonly store: OwnershipStore) {}

  /** The session is deleted: nothing kept of its turns (for a hub that followed them) is kept (`purgeSession` removes the same keys by their shape) */
  forgetTurns(sessionId: string): void {
    this.store.settings.deleteAppSetting(turnSpanKey(sessionId))
    this.named.delete(sessionId)
  }
  /**
   * A turn began after row `seq` of the session's record: the turn's own text is every row after it (#1604). Kept for every session, not only
   * one a hub follows: a stop notice quotes the stopped turn's words, never the turn before's (#1946)
   */
  noteTurnStart(sessionId: string, seq: number): void {
    this.store.settings.updateAppSetting(turnSpanKey(sessionId), (raw) => {
      const was = readTurnSpan(raw)
      const starts = [...(was.starts ?? []), seq].slice(-TURN_STARTS_KEPT)
      return JSON.stringify({ latest: { since: seq }, starts })
    })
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
    const kept = readTurnSpan(this.store.settings.appSetting(turnSpanKey(sessionId))).starts ?? []
    return this.entries(sessionId, kept.length < TURN_STARTS_KEPT ? 0 : (kept[0] ?? 0), inputs)
  }

  /**
   * The tool names the inputs the turn opening now runs for (#1639, `SessionHandle.turnStartInputs`), once per turn: the rows given under them
   * decide it (`starterFor`); none (a mail wake, a compact, a quiet note, `[]`): the CLI's own. `null`: not an opening, nothing changes.
   * Returns the hub's message it ran for, the last one named (#1604), said with the event that opens it
   */
  turnNamed(sessionId: string, inputs: readonly string[] | null | undefined): TurnOrigin | undefined {
    if (inputs === null || inputs === undefined || this.named.has(sessionId)) return undefined
    this.named.add(sessionId)
    return this.namedEntries(sessionId, inputs).at(-1)?.origin
  }
  /** The turn ends: what its end says (`TurnStarter`), kept nowhere after */
  turnEnded(sessionId: string): TurnStarter {
    this.named.delete(sessionId)
    return this.continuedCuts.delete(sessionId) ? { cut: true } : {}
  }
  /** The turn running was cut by an update and continued (#1966): its end says so (`TurnStarter.cut`) */
  noteContinuedCut(sessionId: string): void {
    this.continuedCuts.add(sessionId)
  }
  /** The Continue did not go in after all: the turn's end is a stopped turn's, not a continued one's */
  dropContinuedCut(sessionId: string): void {
    this.continuedCuts.delete(sessionId)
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
   * Moves what `from` owns of the given children to `to`, in memory (#693, #738): its start requests still open. `moveCards` runs
   * next, for the cards that stand for the moving `starts`; then what moved is
   * recorded as handed over, and the original's calls still waiting on it are ended. The caller has already moved what is stored
   * (`Store.moveChildren`) and the sessions' own `askedBy` and `parentSessionId`. Nothing here awaits, so no event lands in the middle.
   */
  moveOwner(from: string, to: string, move: OwnerMove, moveCards: () => void): void {
    const { sessions, starts } = move
    moveCards()
    // The original learns what it no longer follows (#693): a handoff can keep it, and its next agent_session or ask_project about one of these says
    // where it went.
    for (const id of [...sessions, ...starts.map((r) => r.req.requestId)]) this.given.set(id, { from, to })
  }
}

