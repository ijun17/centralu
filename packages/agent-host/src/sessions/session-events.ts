import type { RunningConfig, SessionCore } from './session-core.js'
import type { SessionChildren } from './children/index.js'
import { relative, resolve, sep } from 'node:path'
import type { RestartPolicy } from './restart-policy.js'
import type { SessionRecord } from './session-record.js'
import type { SessionCards } from './cards/index.js'
import type { Attachment, Interruption, NormalizedEvent, SessionInfo, ToolName, TurnBy, TurnWho } from '@cc/protocol'
import { TurnStarts, type InputSource } from './turn-starts.js'
import type { TurnWait } from './turn-wait.js'
import { CONTINUE_WORDS, applyBackgroundTasks, applySessionState, nextContext, nextStateFor, type LiveStateFields } from '@cc/protocol'
import type { SessionHandle } from '../adapters/contract.js'
import { centraluInputId } from '../adapters/input-receipts.js'
import { gitHeadSha } from '../dev-services/git.js'
import { looksLikeGitCommit, parseCommitSha } from '../dev-services/git-attrib.js'
import { canonicalPath, isInside } from '../dev-services/path-guard.js'
import { inTurn } from '../idle.js'
import { rpcError } from '../kernel/rpc-error.js'
import type { MailInput } from '../mail/port.js'
import { stopOf } from './interruptions.js'
import type { AppMessageSource, AppViewPlace, SessionTexts } from './session-texts.js'
import { truncate } from './external-conversations.js'
import { labelOf } from './transcript-view.js'
import type { InterruptionWatch } from './interruption-watch.js'
import type { TurnContinue } from './turn-continue.js'
import type { SessionRecordHost } from './session-record.js'
import type { SessionStartsHost } from './session-start.js'
import type { WorktreeHost } from './worktree/index.js'
import type { SessionContext } from './context/index.js'
import { notice as noticeHead } from '../kernel/notice.js'
import type { SessionsModules } from './other-modules.js'

/**
 * What a session's events and inputs reach of the sessions (#428), typed as the sessions wire declares each member.
 * The sessions wire builds it with getters for its fields (`SessionsModule.parts`), so each is read when used, never kept.
 */
export type SessionEventsHost = Pick<SessionCore, 'dropHandle' | 'emit' | 'handles' | 'meta' | 'store' | 'writeSession'> &
  {
    /** `SessionProcesses.running`, typed here: session-processes.ts imports back into this file */
    readonly running: Map<string, RunningConfig>
  } &
  {
    /** `TurnInputs.turnObservers`, typed here: turn-inputs.ts imports back into this file */
    readonly turnObservers: Map<string, Set<TurnWait>>
  } &
  {
    readonly children: Pick<SessionChildren['children'], 'turnEnded' | 'noteContinuedCut'>
    cwdFor: (m: SessionInfo) => string
    readonly sessionTexts: SessionTexts
  } &
  Pick<SessionRecordHost, 'modelWindows'> &
   { usageFor: (tool: ToolName) => Promise<unknown> } &
  { readonly hostCards: Pick<SessionCards['hostCards'], 'isHostAsk' | 'raiseHostAsks'>; readonly record: SessionRecord; readonly restartPolicy: RestartPolicy } &
  Pick<WorktreeHost, 'resuming'> &
  Pick<SessionStartsHost, 'apps' | 'cardRests' | 'launches' | 'openSession' | 'tools'> & {
    /** Whether the session's tool reads the context size with every request, so a turn needs no estimate of it (`contextAtRequest`) */
    contextAtRequest(sessionId: string): boolean
    /** Sessions whose hub task's input is tracked (`sendFromHub`): its own turn takes the depth mark down, no other */
    readonly interruptions: InterruptionWatch
    /** A stopped turn waiting for its cause to clear to be continued (turn-continue.ts) */
    readonly turnContinue: TurnContinue
    /** Refuses a session whose worktree is being removed */
    notBeingRemoved: (sessionId: string) => void
    /** A session's live process, or `session_not_found` */
    requireHandle: (sessionId: string) => SessionHandle
    /** An event of a session, and whether it ended its turn: what compaction at a break reads (#1451, self-compaction.ts). Never throws */
    compactEvent: (e: NormalizedEvent, endedTurn: boolean) => void
    /** Whether the session's running turn is one Centralu started to compact it (#1451) */
    readonly selfCompaction: Pick<SessionContext['selfCompaction'], 'compactTurn' | 'stepOpens'>
    readonly context: Pick<SessionContext, 'contextMeter'>
    resumeSession: (sessionId: string) => Promise<{ session: SessionInfo; resumed: boolean; reason?: string; lockedElsewhere?: boolean }>
  }

/** Whose a turn was, as the session's starter reads it as it ends (`ChildOwnership.turnEnded`) */
type TurnStarter = ReturnType<SessionEventsHost['children']['turnEnded']>

/** What an event did to its session's turn, as it was applied (`SessionEvents.applyToSession`); `by`: what started the turn it ended (#2816) */
type Applied = { seq: number | null; endedTurn: boolean; interruptionBefore?: Interruption | null; by?: TurnBy | null }

/** An event of no session this host knows: no row, no turn. `interruptionBefore` undefined: no interruption is told after it */
const NOT_APPLIED: Applied = { seq: null, endedTurn: false }

/** What the turn an event ended took in, and whether its end is the work's (`SessionEvents.readTurnEnd`) */
type TurnEnd = { processWent: boolean; taken?: readonly string[] | null; ownTurn: boolean }

/** What a handle already set aside still says: what closes something on screen (#157) */
const CLOSES_ON_SCREEN: ReadonlySet<NormalizedEvent['type']> = new Set(['approval_resolved', 'question_resolved', 'tool_result'])

/** The process went with the turn (a crash, a lost conversation) */
const processGone = (e: NormalizedEvent): boolean => e.type === 'error' && (e.error.code === 'adapter_crashed' || e.error.code === 'conversation_locked')

/**
 * What a session's tool says, received: kept on the session, stored, broadcast, and what its turn's end settles
 * (`onEvent`); a state the host states itself (`settleState`); the commits a tool call makes; and what goes into a
 * session's conversation (`deliver`). What it reaches of the
 * sessions is `SessionEventsHost`.
 */
export class SessionEvents {
  /** What started each running turn, from the inputs it took (#2816) */
  readonly turnStarts = new TurnStarts()

  constructor(
    private readonly host: SessionEventsHost,
    private readonly modules: () => Pick<SessionsModules, 'mail' | 'projects' | 'usage'>,
  ) {}

  /** Receive event -> update metadata -> persist message -> broadcast */
  onEvent(raw: NormalizedEvent, from: SessionHandle | null = null): void {
    const e = this.admit(raw, from)
    if (e === null) return
    // The inputs a turn opens from are named only while its opening is handled (Claude's is a second `working`); null elsewhere
    if (e.type === 'state_change' && e.state === 'working') {
      const started = this.host.handles.get(e.sessionId)?.turnStartInputs?.()
      if (Array.isArray(started)) this.turnStarts.opened(e.sessionId, started, this.host.meta.get(e.sessionId)?.turnBy ?? null)
    }
    const applied = e.sessionId ? this.applyToSession(e, e.sessionId, from) : NOT_APPLIED
    // Read before an event subscriber can send more input into this conversation
    const end = this.readTurnEnd(e, applied.endedTurn)
    // A wait on the turn reads its end from the input's turn, not this one
    if (!end.ownTurn && e.sessionId) for (const observer of this.host.turnObservers.get(e.sessionId) ?? []) observer.onEvent(e)
    // What the turn's end says (an update's cut, #1966), read once as it ends
    const owned = applied.endedTurn && e.sessionId ? this.host.children.turnEnded(e.sessionId) : undefined
    if (end.ownTurn && e.sessionId) this.ownTurnEnded(e.sessionId, owned)
    this.host.emit(this.said(e, applied, applied.by ? { ...owned, by: applied.by } : owned))
    this.closeIntoRest(e)
    // After the event that caused it, so a window reads the error first and the reason for it second (#698)
    const nowInterrupted = e.sessionId ? this.host.meta.get(e.sessionId)?.interruption ?? null : null
    if (e.sessionId && applied.interruptionBefore !== undefined && nowInterrupted !== applied.interruptionBefore) {
      this.host.emit({ type: 'interruption', sessionId: e.sessionId, interruption: nowInterrupted })
    }
    if (applied.endedTurn && e.sessionId) this.answerTurnEnd(e, e.sessionId, end, nowInterrupted)
    if (e.sessionId) this.afterEvent(e, e.sessionId, applied.endedTurn)
  }

  /** The event as it is to be applied, or null when it goes no further: dropped, kept for later, or recorded aside. Nothing of a session changes before */
  private admit(raw: NormalizedEvent, from: SessionHandle | null): NormalizedEvent | null {
    let e = raw.type === 'files_touched' ? this.projectRelative(raw) : raw
    if (from && e.type === 'background_tasks' && this.host.handles.get(e.sessionId) !== from) return this.setAsideTasks(e)
    if (from && e.sessionId && this.host.handles.get(e.sessionId) !== from && !CLOSES_ON_SCREEN.has(e.type)) return null
    // A turn the provider ended because its servers are at capacity is not ended yet: a retry is waited for (#1693, turn-continue.ts)
    if (e.type === 'error') e = this.host.turnContinue.hold(e)
    if (e.sessionId) this.host.turnContinue.observe(e)
    const unborn = e.sessionId && !this.host.meta.has(e.sessionId) ? this.host.record.unborn.get(e.sessionId) : undefined
    if (unborn) {
      unborn.push(e)
      return null
    }
    if (e.type === 'subagent_event') {
      this.host.record.recordSubagentStep(e)
      return null
    }
    // The tool's reading of the turn before, landing after this turn's own requests moved the figure, would put an older size over a newer one (#1492)
    if (e.type === 'context_update' && this.host.context.contextMeter.stale(e)) {
      // The compaction rule still hears it: it decides a request on the size the turn ended at
      this.host.compactEvent(e, false)
      return null
    }
    // What the tool read is against the window it reports; what the screen and the agent are told is against the model's (#1553)
    if (e.type === 'context_update' && e.exactness !== 'estimate') e = this.shareOf(e)
    if (e.type === 'settings_changed' && e.by === 'tool') {
      this.host.record.recordToolSettings(e)
      return null
    }
    // A task's ending a restart's own line already named (#2360, `RestartPolicy.endingSaid`)
    if (this.host.restartPolicy.endingSaid(e)) return null
    // Text the tool repeats on every start (#304): one stored line per session is enough
    if (e.type === 'notice' && e.oncePerSession && e.sessionId && this.host.store.handoffs.hasNotice(e.sessionId, e.text)) return null
    return e
  }

  /**
   * A set-aside handle's background work (#290): only its endings are its to say. Its tasks went with its process, and the live set is the
   * registered handle's, which a late empty set from the old one must not wipe
   */
  private setAsideTasks(e: Extract<NormalizedEvent, { type: 'background_tasks' }>): null {
    const m = this.host.meta.get(e.sessionId)
    if (m && e.ended?.length) this.onEvent({ ...e, live: m.backgroundTasks.filter((t) => t.status === 'running') })
    return null
  }

  /** The event on its session: its state, its turn opening or ending, its row; and a process it says is gone, retired */
  private applyToSession(e: NormalizedEvent, id: string, from: SessionHandle | null): Applied {
    const m = this.host.meta.get(id)
    const applied = m ? this.noteOnSession(e, m) : NOT_APPLIED
    // An adapter whose process went while its session was idle says so with `session_live` (false, asleep) instead of an error (#1397): the
    // handle is retired as a crashed one is, since nothing is behind it, and the next message resumes. Only from the handle registered now: a
    // set-aside handle's last word is not this session's
    if (e.type === 'session_live' && !e.live && e.reason === 'asleep' && from && this.host.handles.get(id) === from) this.asleep(id, from)
    // A dead process's handle is removed at once: left in place, send() checks only handles.has, pushes onto a dead queue, and the next message
    // silently disappears until an explicit restart; removed, send()'s "resume if missing" path recovers by itself.
    // A lock error after a lazy resume handed the handle out (#168, item 5) leaves a handle with no thread — the same as a crash
    const dead = processGone(e) ? this.host.handles.get(id) : undefined
    if (dead) {
      this.retire(id, dead)
      // No process any more, and none coming by itself (#648): the windows stop showing it live
      this.host.emit({ type: 'session_live', sessionId: id, live: false, reason: 'crashed' })
    }
    return applied
  }

  /**
   * The event on a session this host knows: state, card rest, interruption, a turn opening or ending, its stored row. Whether its turn ended
   * is read again at each step (`turnEnds`), as each step may have moved the state
   */
  private noteOnSession(e: NormalizedEvent, m: Readonly<SessionInfo>): Applied {
    const handle = this.host.handles.get(m.id)
    if (handle?.externalId && m.externalId !== handle.externalId) this.host.writeSession(m, { externalId: handle.externalId })
    const wasBusy = inTurn(m.state)
    const turnEnds = () => wasBusy && !inTurn(m.state)
    const before = m.state
    this.applyStateHint(e, m)
    this.host.cardRests.note(e, m.id, before)
    const interruptionBefore = m.interruption ?? null
    this.host.interruptions.trackInterruption(e, m, turnEnds())
    // A stop the network or a usage limit made waits to be continued, stored with the interruption below (#1415)
    this.host.turnContinue.armAfter(e, m, turnEnds())
    // Heard from: an unknown background state is bounded by quiet, not by age (#648, `backgroundKnown`)
    if (this.host.restartPolicy.backgroundUnknown.has(m.id)) this.host.restartPolicy.backgroundUnknown.set(m.id, Date.now())
    // A turn opens: a compaction's next step it was sent for is no longer waiting to open (#2164)
    if (!wasBusy && inTurn(m.state)) {
      this.host.selfCompaction.stepOpens(m.id)
      this.modules().mail.view.mailRuns(m.id)
    }
    const endedTurn = turnEnds()
    // Kept on the session and stored with it before its end is said, so the Inbox and the stop notice read it
    const by = endedTurn ? this.turnStarts.ended(m.id, handle?.turnInputs?.()) : undefined
    if (by !== undefined) this.host.writeSession(m, { turnBy: by })
    // An image takes its row here too, in order; its file is written after (#40 part 2, #868: `persistImage`)
    const seq = this.host.record.persistMessage(e, m)
    // Commit attribution (#50) — caught in passing whenever a git commit tool call goes by
    if (e.type === 'tool_call' || e.type === 'tool_result') this.observeCommit(e, m)
    this.host.store.sessions.upsertSession(m)
    return { seq, endedTurn, interruptionBefore, by }
  }

  /**
   * The tool said it is idle, so a turn the session still reads as running had its end lost, and no process is left to send one (#1829).
   * Not a card of the host's own (#673): it was raised between turns, needs no process, and closes into its own rest
   */
  private asleep(sessionId: string, from: SessionHandle): void {
    this.retire(sessionId, from)
    const m = this.host.meta.get(sessionId)
    const hostCard = !!m?.pendingApproval && this.host.hostCards.isHostAsk(m.pendingApproval.requestId)
    if (m && inTurn(m.state) && !hostCard) this.onEvent({ type: 'state_change', sessionId, state: 'waiting_input' })
  }

  /** Closed before it is removed — so a message issued during close (notice of an unsent message) still arrives as a message from the registered handle (#157) */
  private retire(sessionId: string, handle: SessionHandle): void {
    void handle.dispose().catch(() => {})
    this.host.dropHandle(sessionId)
    this.host.running.delete(sessionId)
  }

  /** What the turn this event ended took in, and whether its end is the work's */
  private readTurnEnd(e: NormalizedEvent, endedTurn: boolean): TurnEnd {
    // The process went with the turn (a crash, a lost conversation): it runs none of the messages given it after. Any other error or limit leaves it, and a message it holds queued can still run (#1604)
    const processWent = processGone(e)
    const taken = endedTurn && e.sessionId ? this.host.handles.get(e.sessionId)?.turnInputs?.() : undefined
    // A turn the tool ran on its own (it names none of the inputs given it) while an input given it still waits to run (#2318): Claude Code's turn
    // for a background task's notification, run before the input that came with it, or its end of its own as it resumes after an update (#2312).
    // Not the work's end: that input's turn carries the work on, and its end answers. Read as the end, it would answer a task, or a call waiting
    // on the turn, with the notification's words, and the real end would find it settled
    const ownTurn = e.type === 'turn_complete' && Array.isArray(taken) && taken.length === 0 && (this.host.handles.get(e.sessionId)?.queuedInputs?.() ?? 0) > 0
    return { processWent, taken, ownTurn }
  }

  /** Whose an input is (#2816); the person's, joining a running turn of a tool that merges it in (no `turnInputs`), makes that turn theirs */
  private noteInput(sessionId: string, inputId: string, source: InputSource): void {
    this.turnStarts.noted(inputId, source)
    const merges = this.host.handles.get(sessionId)?.turnInputs === undefined
    if (source === 'person' && merges && inTurn(this.host.meta.get(sessionId)?.state ?? 'idle')) this.turnStarts.joinedByPerson(sessionId)
  }

  /** The tool ended a turn of its own while an input given it waits to run (#2318): not the work's end */
  private ownTurnEnded(sessionId: string, owned: TurnStarter | undefined): void {
    console.error(`[agent-host] ${sessionId.slice(0, 8)}: its tool ended a turn of its own while an input waits to run: not the work's end (#2318)`)
    // An update's cut stays the next turn's to tell (#1966)
    if (owned?.cut) this.host.children.noteContinuedCut(sessionId)
  }

  /**
   * The event as broadcast, with the in-session seq it was stored at (the basis for the UI's unread tracking). One that ends a turn says that an
   * update cut it (#1966) or that Centralu started it to compact the conversation (#1451: the window raises no "done" for it)
   */
  private said(e: NormalizedEvent, applied: Applied, owned: TurnWho | undefined): NormalizedEvent {
    const turnBy = e.sessionId && applied.endedTurn && this.host.selfCompaction.compactTurn(e.sessionId) ? { ...owned, compaction: true as const } : owned
    const endsTurn = e.type === 'turn_complete' || e.type === 'state_change' || e.type === 'error' || e.type === 'limit_reached'
    const turnSaid = turnBy && Object.keys(turnBy).length > 0 && endsTurn ? { ...e, turn: turnBy } : e
    return applied.seq != null ? ({ ...turnSaid, seq: applied.seq } as NormalizedEvent) : turnSaid
  }

  /**
   * A turn that ends without finishing, however it ends (#166: two adapters emit no turn_complete for a failed turn), tells the senders of mail
   * it owed a reply (W19). Not the turn Centralu started to compact the conversation, nor one Centralu continues (an update's cut, #1975)
   */
  private answerTurnEnd(e: NormalizedEvent, id: string, end: TurnEnd, nowInterrupted: Interruption | null): void {
    if (end.ownTurn || this.host.selfCompaction.compactTurn(id) || this.host.restartPolicy.continuingTurns.has(id)) return
    const stopWhy = stopOf(e, nowInterrupted)
    if (stopWhy) this.modules().mail.view.mailStopped(id, stopWhy, e.type === 'error' ? e.error.message : undefined)
  }

  /** What follows an event of a session once it is said: its cards, a turn's end, the mail and compaction rules, the context estimate */
  private afterEvent(e: NormalizedEvent, id: string, endedTurn: boolean): void {
    const cardClosed = e.type === 'question_resolved' || e.type === 'approval_resolved'
    // The card slot is now empty — if a capability question was waiting, it is raised (D-4). Either the
    // adapter's card just closed, or a card that had been hiding ours just closed
    if (e.type === 'approval_resolved') this.host.hostCards.raiseHostAsks(id)
    if (endedTurn) this.turnEndSettles(id)
    // A turn ended, a card was answered or a state was stated: the mail it was holding may go (#1347)
    // Counted before anything is poked: a delivery it lets go must see the turn that just ended
    if (endedTurn) this.modules().mail.view.mailTurnEnded(id)
    this.host.compactEvent(e, endedTurn)
    // A request of the turn moves the context figure before the turn's end brings the tool's reading (#1492)
    const meta = this.host.meta.get(id)
    const estimate = meta ? this.host.context.contextMeter.observe(e, meta, this.host.contextAtRequest(meta.id)) : null
    if (estimate) this.onEvent(estimate)
    if (endedTurn || cardClosed || e.type === 'state_change') this.modules().mail.view.mailPoke(id)
    if (e.type === 'background_tasks') {
      // A deferred restart also waits for the session's background work (#648): the moment it ends is a boundary too
      this.host.restartPolicy.applyDeferredRestart(id)
    }
  }

  /** What a turn's end settles of the session itself: a card it hid, the commit calls it left, a setting it deferred */
  private turnEndSettles(id: string): void {
    // A card still standing when the turn ends is raised again (#673): a start_agent request that answered "pending" outlives the call, and the
    // turn's own events cleared the slot meanwhile. An error is left showing; the card comes back at the next turn's end
    if (this.host.meta.get(id)?.state !== 'error') this.host.hostCards.raiseHostAsks(id)
    // A commit call still unanswered when its turn ends never will be: interrupted, or its process gone (#392)
    this.forgetCommits(id)
    // A setting that changed mid-turn applies now (#164); one reverted in between is no drift, and nothing happens
    this.host.restartPolicy.applyDeferredRestart(id)
  }

  /**
   * The tool's reading of the context, as the rest of the host and the screens see it (#1553): `window` is the model's full window
   * (`ModelWindows.shareWindow`), `capped` says it is not known, `compactAt` is where the adapter says the session's process compacts. The
   * reading itself is what `ModelWindows` learns the model's window from, so it is noted first, against the window the tool reported. An
   * estimate from a request (#1492) is no reading of the model's window and carries what the last reading did (`ContextMeter`).
   */
  private shareOf(e: Extract<NormalizedEvent, { type: 'context_update' }>): NormalizedEvent {
    const m = this.host.meta.get(e.sessionId)
    if (!m) return e
    this.host.modelWindows.note(m, e.window, e.model)
    const { window, capped } = this.host.modelWindows.shareWindow(m, e.window)
    // The adapter's point, where the process really compacts; one not under the window says nothing (a window that shrank since the start)
    const { compactAt: said, ...rest } = e
    const compactAt = said !== undefined && said > 0 && said < window ? said : null
    return { ...rest, window, ...(capped ? { capped: true } : {}), ...(compactAt !== null ? { compactAt } : {}) }
  }

  /** A state hint, for storage: the core reducer's rules on the host's copy (`applySessionState`, protocol session-state.ts) */
  applyStateHint(e: NormalizedEvent, m: Readonly<SessionInfo>): void {
    const live: LiveStateFields = { state: m.state, waitingSince: m.waitingSince, pendingApproval: m.pendingApproval, pendingQuestions: m.pendingQuestions, activity: m.activity, limit: m.limit }
    // An illegal transition is ignored and logged, as the window does (docs/state-management.md §2)
    if (applySessionState(live, e, Date.now()).illegal) console.warn(`[agent-host] ignored ${e.type} for ${m.id.slice(0, 8)}: ${m.state} cannot go to ${nextStateFor(e)}`)
    this.host.writeSession(m, live)
    this.trackLiveFacts(e, m)
  }

  /**
   * An adapter's card raised between turns closes back into that rest once answered (#428), as the host's own cards do
   * (`restAfterCard`, host-cards.ts): without `onEvent`, since no turn ended (no report, no deferred restart).
   */
  private closeIntoRest(e: NormalizedEvent): void {
    const m = e.sessionId ? this.host.meta.get(e.sessionId) : undefined
    const rest = m ? this.host.cardRests.restAfter(e, m) : null
    if (!m || rest === null) return
    this.settleState(m, { type: 'state_change', sessionId: m.id, state: rest })
  }

  /**
   * A state the host itself states (a resume, a tool change, a card's rest): through the same rules as an event, so the stored copy is what
   * the window makes of the same `state_change` (#428), then stored and broadcast. Not `onEvent`: no turn ended.
   */
  settleState(m: Readonly<SessionInfo>, change: Extract<NormalizedEvent, { type: 'state_change' }>): void {
    // The host has said what the state is: no card rest or asked-for turn of before stands over it
    this.host.cardRests.forget(m.id)
    this.applyStateHint(change, m)
    this.host.store.sessions.upsertSession(m)
    this.host.emit(change)
    this.modules().mail.view.mailPoke(m.id)
  }

  /**
   * Records the live facts in metadata that a reconnected UI needs to pick back up: with state=waiting_approval alone it has no payload to
   * draw the approval card with, nor a requestId to answer it. Never put in the DB (upsert does not know these fields), so a host restart
   * loses them; the context reading is the exception (#48, store v17). The cards, the activity and the limit are set with the state they
   * belong to (`applySessionState`, protocol session-state.ts); these are the rest.
   */
  private trackLiveFacts(e: NormalizedEvent, m: Readonly<SessionInfo>): void {
    switch (e.type) {
      case 'usage_update': {
        this.host.writeSession(m, { usage: e.tokens })
        const counted = e.request && this.modules().usage.ledger.record(m.tool, m.id, e.request, undefined, m.model)
        if (e.request && counted) this.modules().usage.recorder.request({ sessionId: m.id, projectId: m.projectId, tool: m.tool, model: m.model ?? undefined }, e.request, counted)
        break
      }
      case 'turn_complete':
        // A turn end is when a window has just moved: read the limits (at most every couple of minutes) for the history
        this.modules().usage.recorder.turnEnded(m.tool, (tool) => this.host.usageFor(tool))
        break
      case 'context_update':
        this.host.writeSession(m, { context: nextContext(m.context, e) })
        break
      case 'conversation_reset':
        // The old conversation's reading describes nothing (#304); the tool reports the new one when the turn ends
        this.host.writeSession(m, { context: nextContext(m.context, e) })
        this.modules().usage.ledger.note(m.id, 'compaction')
        break
      case 'compaction':
        // The size it came out at, until the tool's next reading (#1282); stored with the session like any reading
        this.host.writeSession(m, { context: nextContext(m.context, e) })
        // The conversation the next request sends begins with a summary the cache has never seen (§6.1)
        this.modules().usage.ledger.note(m.id, 'compaction')
        break
      case 'goal':
        // The goal (2026-09-07) is a live field too: after a restart the tool tells us again (codex fetches it on resume)
        this.host.writeSession(m, { goal: e.goal })
        break
      case 'background_tasks':
        // The same merge the UI's reducer and the mock run (#290), so a reconnect reads back what the screen showed
        this.host.writeSession(m, { backgroundTasks: applyBackgroundTasks(m.backgroundTasks, e) })
        // Kept for the host that may adopt this process (#648). Only the tool's own full list settles what an adopted process holds: a level
        // built from an ending or a `/loop` timer says nothing of a shell this host never saw, and recording it would hand the next host a list
        // it takes as complete
        if (e.snapshot) this.host.restartPolicy.backgroundUnknown.delete(m.id)
        if (!this.host.restartPolicy.backgroundUnknown.has(m.id)) this.host.launches.rememberBackgroundTasks(m)
        break
      case 'agent_version':
        // What the process says it runs (#297) replaces what was assumed when it started
        this.host.writeSession(m, { agentVersion: e.version })
        break
    }
  }

  /** A tool_call's callId -> the session that call's `git commit` belonged to (#50) */
  private pendingCommits = new Map<string, string>()

  forgetCommits(sessionId: string): void {
    for (const [callId, sid] of this.pendingCommits) if (sid === sessionId) this.pendingCommits.delete(callId)
  }

  /**
   * Commit attribution with no hooks involved (#50): an agent commits through a tool call whose output is in this stream, so the hash is
   * picked up from the `[branch abc1234]` line, or, when the output got truncated, the current HEAD is that commit. Nothing is written to the
   * repository itself (decided 2026-08-23).
   */
  observeCommit(e: Extract<NormalizedEvent, { type: 'tool_call' | 'tool_result' }>, m: SessionInfo): void {
    if (e.type === 'tool_call') {
      if (looksLikeGitCommit(e.summary.title)) this.pendingCommits.set(e.callId, m.id)
      return
    }
    const sid = this.pendingCommits.get(e.callId)
    if (!sid) return
    this.pendingCommits.delete(e.callId)
    const projectId = m.projectId
    if (!e.ok || !projectId) return
    const sha = parseCommitSha(e.summary)
    if (sha) {
      this.host.store.sessions.recordCommit(projectId, sha, sid)
      return
    }
    void gitHeadSha(this.modules().projects.registry.cwdOf(projectId))
      .then((head) => head && this.host.store.sessions.recordCommit(projectId, head, sid))
      .catch(() => {})
  }

  /**
   * What goes into a session's conversation (`deliverNow`), after a continue waiting for its cause to clear (turn-continue.ts: an overloaded
   * provider, the network, a usage limit) is taken away: a message into the session carries the work on itself, and wins over a retry note on
   * its way (a restart waited out while it is sent). Taken away first, before any wait: the retry's own send checks it right before it hands
   * the note to the tool.
   * If the message is then refused, the turn it was meant to carry on is over, and the error the retry stood in for ends it.
   */
  async deliver(...args: Parameters<SessionEvents['deliverNow']>): Promise<void> {
    const [sessionId, text, , from, relayed, fromApp] = args
    // The person's own Continue (the inbox's, the Continue now above the composer) ends a stop's wait: the person goes on with the work
    if (text === CONTINUE_WORDS && !from && !relayed && !fromApp) this.host.turnContinue.personContinues(sessionId)
    const held = this.host.turnContinue.supersede(sessionId)
    try {
      await this.deliverNow(...args)
    } catch (e) {
      if (held !== null) this.host.turnContinue.lost(sessionId, held)
      throw e
    }
  }

  /**
   * The body of send(), with one more flag: whether this is an instruction or a relay (#120). A sender's profile answers "can this message be
   * trusted as an instruction", not "is this someone else's words", so a gate on the profile alone lets a manager's or coordinator's report
   * through. A report is someone else's words no matter who relays it, so it is flagged right where the relaying happens. The flag is never
   * exposed on send(), which anything else can call: a boundary that can be flipped on by accident is not a boundary.
   */
  async deliverNow(
    sessionId: string,
    text: string,
    attachments: Attachment[] | undefined,
    from: { sessionId: string; name: string } | undefined,
    /** Is this a body carrying over someone else's conversation (the report path)? An instruction is false: it must be the original text */
    relayed: boolean,
    /** If this message came from an inline app view, that app (M4 B-1). Reaches the agent wrapped as the app's text */
    fromApp?: AppMessageSource,
    /** Which route the app's text came through, each with a different header (`appMessageFrame`): an inline view's message (B-1), a pinned
     * view's message (it came from outside the conversation, B-4), or work the app asked for (D-1) */
    fromAppVia: AppViewPlace = 'inline',
    /** `inputId`: the name this message goes in under when it joins a running turn, for the tool to name it back (`turnInputs`, `turnStartInputs`) */
    sendInput?: (handle: SessionHandle, text: string, inputId?: string) => void,
    /** What the message rests on, read once the session is awake and before anything is written: a reason refuses it. A wake or a restart
     * waited out here takes seconds, and the trust a task was let through on can go meanwhile */
    stillAllowed?: () => string | null,
    /** For a relayed message, what the agent reads instead of the bare wake (#1186): the words Centralu wrote about the other session, never
     * that session's own. A line Centralu adds once (`rootAppsNotice`) goes with it as with any text */
    relayedText?: string,
    /** The person typed this themselves (the composer, a slash command, Continue): the tool is told so. Never set for a message that has a
     * source, or for words Centralu framed (a report, an app's notice). Not stamped either when Centralu puts a line of its
     * own in front of it (`rootAppsNotice`, once) */
    fromPerson = false,
    /** A script wrote this (a call with the limited credential, `label` from the connection, §8.1): stored and shown as the script's, handed to
     * the session under Centralu's header (`scriptMessageFrame`), never stamped as the person's and never naming the session. Set by the host
     * from the connection, not from a field of the call */
    fromScript?: { credential: string },
  ): Promise<void> {
    const { m, h } = await this.awake(sessionId, () => {
      const refused = stillAllowed?.()
      if (refused) throw rpcError(refused)
    })
    const seq = this.host.store.messages.nextSeq(sessionId)
    // Every message goes in named, so the tool says which turn runs it (#1639, `turnStartInputs`, `turnInputs`), with Centralu's mark as every
    // input the adapter names itself, so its line reads back as one Centralu wrote (`centraluInputId`)
    const inputId = centraluInputId()
    this.noteInput(sessionId, inputId, 'person')
    this.host.store.messages.appendMessages([
      {
        sessionId,
        seq,
        role: 'user',
        kind: 'text',
        // An attachment is part of the message too: only its path is kept (D-1), and loadMessages loads the image bytes back in.
        // The input id it goes in under and whether it is a report (#1639): the record of whose a turn it starts is.
        // `byPerson`: sent from the window (the composer, or the handoff prompt and Continue text the person's click sends), the one mark a request's citation accepts (docs/plans/cited-requests.md §3)
        payload: { text, ...(from ? { from } : {}), ...(fromApp ? { fromApp } : {}), ...(fromScript ? { fromScript } : {}), ...(fromPerson ? { byPerson: true } : {}), ...(attachments?.length ? { attachments } : {}), inputId, ...(relayed ? { relayed: true } : {}) },
        ts: Date.now(),
      },
    ])
    // Something we sent counts as read
    this.host.writeSession(m, { lastSeq: seq, lastReadSeq: seq })
    // A session's name is never coined from a message an app or another session sent (a
    // parent's task or note, an Assistant's instruction, #646) — the name always comes from the person's own words
    if (m.autoNamed && m.name === 'New session' && !fromApp && !from && !fromScript) {
      this.host.writeSession(m, { name: truncate(text) })
      this.host.emit({ type: 'session_title', sessionId, title: m.name, auto: true })
    }
    this.host.store.sessions.upsertSession(m)
    // Announces that a message was added: the UI draws its own, but the Assistant produces user messages too, and one injected without this
    // event is saved and never shows on screen
    this.host.emit({
      type: 'user_message',
      sessionId,
      seq,
      text,
      ...(from ? { from } : {}),
      ...(fromApp ? { fromApp } : {}),
      ...(fromScript ? { fromScript } : {}),
      // A message the host injected (an app's composer, C-5) only surfaces on screen through this event: without its attachments the bubble is incomplete
      ...(attachments?.length ? { attachments } : {}),
    })
    /*
     * The one place that swaps a vendor adapter's input for a notice of Centralu's, in two branches:
     *  - A relayed body: someone else's words no matter who sent them. Swapped unconditionally.
     *  - A lower-privilege instruction with a known source: swapped only when it is going to a target that has tools. An instruction between
     *    tool profiles, and an ordinary worker instruction, must stay the original text (#90).
     * Raw provenance stays in the store/UI, and the relayed body is only ever read as observation data via `sessions` read.
     */
    const adapterText =
      fromApp ? this.host.sessionTexts.appMessageFrame(fromApp, text, fromAppVia)
      // A script's text reaches the session as the script's, quoted under Centralu's header (§8.1)
      : fromScript ? this.host.sessionTexts.scriptMessageFrame(fromScript.credential, text)
      // A hub's Assistant directs as this host's own does (`sendFromHub`)
      : relayed && from && relayedText !== undefined ? relayedText
      : from && (relayed || (this.host.tools.directs(sessionId) && !this.host.tools.directs(from.sessionId) && !this.modules().mail.isHubSender(from.sessionId)))
        ? this.host.sessionTexts.sessionMessage(from)
        : null
    // Only the sender's own words carry its files: a framed or swapped text never names them, as it never names the words
    const files = adapterText === null && attachments?.length ? attachments : undefined
    const toAgent = files ? { attachments: files } : {}
    const { input, notice } = this.withRootAppsNotice(sessionId, adapterText ?? text)
    // A turn is asked for now, whether or not the tool announces it before its first card (`CardRests`)
    this.host.cardRests.turnAsked(sessionId)
    if (sendInput) sendInput(h, input, inputId)
    // Not with a line of Centralu's in front of it: that message is not only the person's words
    else if (fromPerson && !notice) h.send(input, { origin: { kind: 'human' }, id: inputId, ...toAgent })
    else h.send(input, { id: inputId, ...toAgent })
    // It takes messages again: what could not be told it before goes in now (#1186)
  }

  /**
   * The way in a message and mail share: a restart under way is waited out, a wake in progress too, through the same call as the send that
   * woke it (#839: its process is registered before the catch-up, and a second send going straight to it would overtake it), and the session
   * is resumed if it sleeps. `check` is what the input rests on, read once it is awake and before anything is written: it throws to refuse.
   * The input that follows is a message boundary: continuing after an interrupt, everything before it is one chunk (#66)
   */
  private async awake(sessionId: string, check: () => void): Promise<{ m: SessionInfo; h: SessionHandle }> {
    const restarting = this.host.restartPolicy.deferredRestarts.get(sessionId)
    if (restarting) await restarting
    const m = this.host.openSession(sessionId)
    if (this.host.resuming.has(sessionId) && this.host.handles.has(sessionId)) await this.host.resumeSession(sessionId)
    if (!this.host.handles.has(sessionId)) {
      const r = await this.host.resumeSession(sessionId)
      if (!r.resumed) throw rpcError(`Could not resume the conversation: ${r.reason ?? 'unknown reason'}`, 'session_not_found')
    }
    check()
    this.host.notBeingRemoved(sessionId)
    const h = this.host.requireHandle(sessionId)
    this.host.record.closeStream(sessionId)
    return { m, h }
  }

  /**
   * The mailbox's delivery to a session (#1347, docs/plans/mailbox.md §7.1): the wake frame, as the CLI's input stamped as the
   * channel of Centralu, and a compact line in the conversation (§9.2). Never a message of the person's: no user row is written,
   * so nothing in the conversation reads as them. `quiet` goes into a live process without a turn; otherwise the session is woken
   * (resumed if it sleeps), as a message to it is. Throws when the tool does not take it, and the mailbox tries again
   */
  async deliverMail(
    sessionId: string,
    /** `label`: the conversation line's head (`mail` when absent: its kind; a compaction's next step says what happened); an update's continued turn says `update` (#1618). `audience`: whose the line is to act on, when it is placed (a compaction's next step is Centralu's) */
    input: { text: string; quiet: boolean; line: string; label?: string; audience?: 'you' | 'centralu'; skipLine?: () => boolean; shown?: MailInput['shown']; id?: string; listed?: MailInput['listed']; taken?: MailInput['taken']; by?: MailInput['by'] },
    gate: { leaving(): boolean; atRest(): boolean } = { leaving: () => false, atRest: () => true },
    late?: (e: Error) => void,
  ): Promise<void> {
    // Asked again after every wait and right before the send: what was true when the delivery began may not be (§4.2, §7.1)
    const clear = () => {
      if (gate.leaving()) throw rpcError('Centralu is restarting: the mail waits for the next host')
      if (!gate.atRest()) throw new (this.modules().mail.MailNotAtRest)()
    }
    if (input.quiet) {
      const restarting = this.host.restartPolicy.deferredRestarts.get(sessionId)
      if (restarting) await restarting
      this.host.openSession(sessionId)
      const handle = this.host.handles.get(sessionId)
      if (!handle) throw rpcError('The session is not running: quiet mail waits for its next wake')
      clear()
      handle.send(input.text, { origin: { kind: 'channel', server: 'centralu' }, quiet: true })
    } else {
      // The person's typing's own way in (design §5.3); the host started to leave meanwhile, or the session went into a turn it cannot join: the mail waits
      const { h: handle } = await this.awake(sessionId, clear)
      // A turn is asked for now, whether or not the tool announces it before its first card (`CardRests`)
      this.host.cardRests.turnAsked(sessionId)
      // Named, so the turn it opens or joins says whose it is (#2816)
      const id = input.id ?? centraluInputId()
      // Mail says whose it is; an input that does not (a compaction's next step, a continue, an update's note) is Centralu's
      this.noteInput(sessionId, id, input.by ?? 'centralu')
      await this.modules().mail.takeInput(handle, this.withRootAppsNotice(sessionId, input.text).input, { ...(late ? { late } : {}), id, ...(input.taken ? { taken: input.taken } : {}) })
    }
    /*
     * A Continue the tool took as a second update's stop began (#1626) is left to the host after it: that stop lists the turn again and the
     * host after continues it with a note and a line of its own, so the conversation shows one Continue. Only for that stop: a person's quit or
     * a swap lists nothing, so its line is the row that carries the conversation past the mark of the list still standing, and it is written.
     * Only for the update's note: a mail the tool took stays recorded by its line, which is its only trace
     */
    if (input.skipLine?.()) return
    // After the tool took it, so neither is about a delivery that did not happen; before the answer it starts. A delegated task shows as its
    // sender's message, as its direct send does (owner, #1948 option B), and a card's notice as from its session (§10.6.4); the line stays for
    // the rest of the mail
    const shown = !input.quiet && input.shown !== undefined && this.showSent(sessionId, input.shown)
    // A delivery's line counts the messages it opens to, so the window can fold it open to them (#2333), one list for both (`mailLine`): not the
    // one just shown as its sender's message, which would be counted and opened a second time; a delivery of that alone leaves no line. An
    // update's or a compaction's line stands for no messages
    const { line, mail } = input.listed ? this.modules().mail.mailLine(input.listed, shown ? input.shown?.messageId : undefined) : { line: input.line, mail: [] }
    if (line) this.onEvent({ type: 'notice', sessionId, level: 'info', from: 'Centralu', label: input.label ?? 'mail', ...(input.audience ? { audience: input.audience } : {}), text: line, ...(mail.length ? { mail } : {}) })
  }

  /**
   * A delegated task or a card's notice the mailbox gave, written in the receiver's conversation as its sender's message (`deliverMail`): stored and shown, never
   * sent to the tool, which read the mail frame. `mail`: no turn bookkeeping reads it as an input of its own (`ChildOwnership.held`). False when the
   * sender is not here to be named: the line says it then
   */
  private showSent(sessionId: string, task: { senderId: string; text: string }): boolean {
    const sender = this.host.meta.get(task.senderId)
    const m = this.host.meta.get(sessionId)
    if (!sender || !m) return false
    const from = { sessionId: sender.id, name: labelOf(this.host.store.messages, sender) }
    const seq = this.host.store.messages.nextSeq(sessionId)
    this.host.store.messages.appendMessages([{ sessionId, seq, role: 'user', kind: 'text', payload: { text: task.text, from, mail: true }, ts: Date.now() }])
    this.host.writeSession(m, { lastSeq: seq, lastReadSeq: seq })
    this.host.store.sessions.upsertSession(m)
    this.host.emit({ type: 'user_message', sessionId, seq, text: task.text, from })
    return true
  }

  /** An Assistant that had root apps attached reads once why their names are gone (#1205), before its first input that starts a turn, a message or mail; never stored or shown */
  private withRootAppsNotice(sessionId: string, text: string): { input: string; notice: string | null } {
    const notice = this.host.apps.rootAppsNotice(sessionId)
    return { input: notice ? `${noticeHead(notice)}\n\n${text}` : text, notice }
  }

  /**
   * Centralu's own compact command (#1451): the tool's `/compact` as a turn of its own, in no one's name and with no user row,
   * so nothing in the conversation reads as the person. Only a live process takes it; the caller has checked the session is at
   * rest or has just ended its turn.
   */
  sendCompact(sessionId: string, text: string): void {
    const handle = this.host.handles.get(sessionId)
    if (!handle) throw rpcError('The session is not running')
    this.host.record.closeStream(sessionId)
    // A turn is asked for now, whether or not the tool announces it before its first card (`CardRests`)
    this.host.cardRests.turnAsked(sessionId)
    handle.send(text, { compact: true })
  }

  /**
   * Turns a touched file into a path relative to the project (#185): the tool gives an absolute path (Claude's `file_path`, Codex's
   * `fileChange`), and the file tree's entries, which the "edited by agent" indicator matches, are relative to the project. A relative path
   * is read relative to the folder the session runs in. A path outside the project (a worktree session's own files, a settings file in the
   * home directory) is discarded: it is not in the project tree, and marking another file that shares the same relative path would be a lie.
   */
  private projectRelative(e: Extract<NormalizedEvent, { type: 'files_touched' }>): NormalizedEvent {
    const m = this.host.meta.get(e.sessionId)
    let root: string
    try {
      if (!m?.projectId) return { ...e, paths: [] }
      root = this.modules().projects.registry.cwdOf(m.projectId)
    } catch {
      return { ...e, paths: [] }
    }
    const base = this.host.cwdFor(m)
    // Both sides canonical (#428): a tool names its files under the real path of a root kept through a link (macOS's
    // `/tmp` is `/private/tmp`), and compared as written they fell outside and were dropped
    const rootReal = canonicalPath(root)
    const paths = new Set<string>()
    for (const p of e.paths) {
      const target = canonicalPath(resolve(base, p))
      const rel = relative(rootReal, target)
      if (!rel || !isInside(rootReal, target)) continue
      // git and the screen both speak in POSIX separators (#47) — so does a tree entry's path
      paths.add(rel.replaceAll(sep, '/'))
    }
    return { ...e, paths: [...paths] }
  }
}
