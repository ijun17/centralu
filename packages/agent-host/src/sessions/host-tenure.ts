import type { SessionCore } from './session-core.js'
import type { SessionChildren } from './children/index.js'
import type { SessionInfo, ToolName } from '@cc/protocol'
import { errorMessage } from '@cc/protocol'
import { cutTurns, inTurn, turnCut } from '../idle.js'
import { crashedInSystemEnd, cutBySystemEnd, type SystemEnd } from '../lifecycle/system-end.js'
import type { Ended, Stopped, UpdateResumeFolder, UpdateResumeLists } from '../updates/port.js'
import { refusedWith } from '../kernel/rpc-error.js'
import type { SessionCards } from './cards/index.js'
import type { SessionRemote } from './remote/port.js'
import type { ExternalConversations } from './external-conversations.js'
import { withHubMark } from '../links/starting-hub.js'
import type { MailSessionsHost } from '../mail/port.js'
import type { MergeChecks } from './merge-checks.js'
import type { RestartPolicy } from './restart-policy.js'
import type { SessionContext } from './context/port.js'
import type { SessionAppWiring } from './session-app-wiring.js'
import type { SessionEventsHost } from './session-events.js'
import type { SessionProcesses } from './session-processes.js'
import type { SessionRecord } from './session-record.js'
import type { UpdateCut, UpdateStep } from './turn-continue.js'
import type { TurnInputs } from './turn-inputs.js'
import type { SessionAssistant } from './assistant/index.js'
import type { SessionHandoff } from './handoff/index.js'
import type { SessionArchive } from './archive/index.js'
import type { SessionWorktree } from './worktree/index.js'
import { quittingNow } from '../kernel/tool-answers.js'
import type { SessionsModules } from './other-modules.js'

/**
 * What the host's tenure reaches of the sessions (#1143), typed as the sessions wire declares each member. The sessions wire builds it with
 * getters for its fields (`SessionsModule.parts`), so each is read when used, never kept.
 */
export type HostTenureHost = Pick<SessionCore, 'adapters' | 'dropHandle' | 'emit' | 'handles' | 'meta' | 'putSession' | 'store'> & { readonly children: Pick<SessionChildren['children'], 'turnEnded' | 'noteContinuedCut' | 'dropContinuedCut'> } &
  Pick<SessionEventsHost, 'interruptions' | 'turnContinue'> &
  Pick<MailSessionsHost, 'events'> & {
    /** What the stops before this start left (`SessionsDeps.keeperOpts`) */
    readonly keeperOpts: { updateResume?: UpdateResumeFolder; systemEnd?: SystemEnd | null }
    readonly apps: SessionAppWiring
    /** What a tool reports of its plan's use (`ToolQueries.usageFor`), for the usage history's first read */
    usageFor: (tool: ToolName) => Promise<unknown>
    readonly cardRests: Pick<SessionCards['cardRests'], 'restore'>
    readonly remoteAgents: Pick<SessionRemote['remoteAgents'], 'restore'>
    readonly externals: ExternalConversations
    readonly hostCards: Pick<SessionCards['hostCards'], 'endHostAsks'>
    readonly inputs: TurnInputs
    readonly merges: MergeChecks
    readonly processes: SessionProcesses
    readonly record: SessionRecord
    readonly restartPolicy: RestartPolicy
    readonly selfCompaction: SessionContext['selfCompaction']
    listSessions: () => SessionInfo[]
    stopSelfCompaction: () => void
    readonly assistantSlot: Pick<SessionAssistant, 'renameFromOldName'>
    readonly handoffNotes: Pick<SessionHandoff['handoffNotes'], 'sweepOrphanHandoffNotes'>
    readonly handoffFlow: Pick<SessionHandoff['handoffFlow'], 'finishAssistantReplace'>
    readonly trash: Pick<SessionArchive['trash'], 'sweepSessionFiles'>
    readonly worktree: Pick<SessionWorktree, 'sweepAtStart'>
  }

/**
 * The host's tenure: what it takes over at its start (the sessions as the last host left them, the turns an update cut), and
 * how it lets them go (a quit, or a stop for an update). What it reaches of the sessions is `HostTenureHost`.
 */
export class HostTenure {
  constructor(
    private readonly host: HostTenureHost,
    private readonly modules: () => Pick<SessionsModules, 'mail' | 'projects' | 'updates' | 'usage'>,
  ) {}

  /**
   * The turns this host continues because an update cut them, and when its start took them up (#1618): said in every hello,
   * for a hub's callers. Taken at the start, before this host answers any hello, so a hub that connects while a Continue is
   * still on its way is told of it too (#1626); one that turns out lost leaves it (`turnLostInSwap`)
   */
  private continuedAfterUpdate: { sessionId: string; at: number }[] = []
  /** The lists of the turns an update cut that the stops before this start left (#1618), each removed once dealt with */
  private updateLists: UpdateResumeLists | null = null
  /** A linked hub stops this host for an update (`host.stop { forUpdate }`): the turns its stop ends are listed (#1618) */
  private stoppingForUpdate = false
  /** `disposeAll` has begun (#673): a card it withdraws is not the person's answer, and its request stays stored */
  disposing = false
  /** The sessions this host took over mid-run: the turns an update cut and this host continues */
  private keptAtStart: ReadonlySet<string> = new Set()

  /**
   * Whether the session's turn goes on from the host before: cut by an update and continued (#1618). Its mail turn row is not
   * lost, so what the turn sends keeps that turn's cause and depth (mailbox §8.2 step 6)
   */
  keptInTurn(sessionId: string): boolean {
    const m = this.host.meta.get(sessionId)
    return this.keptAtStart.has(sessionId) && !!m && inTurn(m.state)
  }

  /**
   * The turn an update cut could not be continued (#698): the session goes idle with the quit mark and its line, and the senders of what it left
   * open are told now (the stop notice)
   */
  private turnLostInSwap(m: Readonly<SessionInfo>): void {
    // The same statement the window gets, through the same rules (#428)
    const change = { type: 'state_change' as const, sessionId: m.id, state: 'idle' as const, reason: 'reattach_failed' }
    this.host.events.applyStateHint(change, m)
    this.host.interruptions.markTurnLost(m, true)
    this.host.store.sessions.upsertSession(m)
    this.host.emit(change)
    this.host.children.turnEnded(m.id)
    // Centralu cut this turn and could not continue it: the mailbox decides what that ends (a cut of the host's ends no reply owed, `stopReason`)
    this.modules().mail.view.mailStopped(m.id, 'uncontinued')
  }

  /**
   * How a wake the start handed the engine went (#1618, #1902; `TurnContinue.wakeAfterUpdate`, which wakes them a few at a time, #1913). The
   * session was left `working` by the start if its turn was cut; its note goes in through Centralu's own channel (`deliverMail`: no message of
   * the person's, so the turn stays whose it was). Its requester is told nothing of the cut: the continued turn's end says so to a hub that
   * follows it (`TurnStarter.cut`, #1966, marked here before the note goes in). One that cannot be continued ends idle, marked stopped
   * (`turnLostInSwap`). Its id leaves the list once its note was sent, its loss recorded or it
   * no longer stood (`UpdateResumeLists.done`), not before, so a host stopped in between leaves it for the next. A session at rest whose tasks
   * the stop ended is woken for the note alone: a continue of the update, not a turn a message or mail started (docs/plans/mailbox.md §8.2)
   */
  updateStep({ sessionId, turn }: UpdateCut, step: UpdateStep, err?: unknown): void {
    if (step === 'going') {
      if (turn) this.host.children.noteContinuedCut(sessionId)
      return
    }
    // Not continued after all (or by the next host): the turn's end is no continued one's
    if (step !== 'sent') this.host.children.dropContinuedCut(sessionId)
    // Left: still listed, for the host that starts next
    if (step === 'left') return
    this.host.restartPolicy.continuingTurns.delete(sessionId)
    if (step === 'failed' && !turn) console.error(`[agent-host] ${sessionId.slice(0, 8)}: the agent could not be told what an update stopped (${errorMessage(err)})`)
    else if (step === 'failed') {
      console.error(`[agent-host] ${sessionId.slice(0, 8)}: the turn an update ended could not be continued (${errorMessage(err)})`)
      const m = this.host.meta.get(sessionId)
      if (m) this.turnLostInSwap(m)
    }
    if (step === 'dropped' || (step === 'failed' && turn)) this.notContinued(sessionId)
    // Sent or dealt with: a host that starts after this one does not send it again
    // One that no longer stands (the person's Stop writes no row) must not be read again, whatever it costs the list it is in
    this.updateLists?.done(sessionId, step === 'dropped')
  }

  /** A host leaving for an update writes no line for a note the tool took meanwhile: the host after it writes the one (#1626) */
  leavingForUpdate(): boolean {
    return this.disposing && this.stoppingForUpdate
  }

  /** A turn the start took up that is not continued after all: the hello stops naming it (#1618) */
  private notContinued(sessionId: string): void {
    this.continuedAfterUpdate = this.continuedAfterUpdate.filter((c) => c.sessionId !== sessionId)
  }

  /**
   * A linked hub stops this host to update it, roll it back or put a version back (`host.stop { forUpdate }`, #1618): as the
   * sessions are let go of (`disposeAll`), the ones in a turn are listed for the host that starts next, which continues them
   */
  stopForUpdate(): void {
    this.stoppingForUpdate = true
  }

  /** The terminals and Run commands an update's stop left in the lists, once (#1902): the lists that held them go */
  takeUpdateEnded(): Ended {
    return this.updateLists?.takeEnded() ?? { terminals: [], runs: [] }
  }

  /** The turns this host continues after an update cut them (#1618), for the hello a linked hub reads */
  updateContinued(): { sessionId: string; at: number }[] {
    return [...this.continuedAfterUpdate]
  }

  /**
   * The handles are being let go of (#839): a quit sweeping them (`disposeAll`). A process that comes up now is missed
   * by the sweep, so whoever started it stops it, and no process is swapped for another.
   * Only during the quit's sweep, not after: a sessions module stopped this way is woken again in tests, and a quitting host
   * exits once the sweep is done.
   */
  private sweepingHandles = false
  lettingGo(): boolean {
    return this.sweepingHandles
  }
  /** Refuses a process swap asked for while the handles are let go of (#839): the sweep would miss the new process */
  refuseWhileLettingGo(): void {
    if (this.lettingGo()) throw refusedWith(quittingNow(), { reason: 'quitting' })
  }

  async disposeAll(): Promise<void> {
    this.modules().usage.recorder.stop()
    this.host.stopSelfCompaction()
    this.sweepingHandles = true
    try {
      await this.disposeEverything()
    } finally {
      this.sweepingHandles = false
    }
  }

  private async disposeEverything(): Promise<void> {
    // The cards it closes below are not the person's answers: a standing start_agent request stays stored (#673)
    // An update's wake not answered yet is listed again below, as it was woken (#2264): read before the engine lets its wakes go
    const woken = this.stoppingForUpdate ? this.host.turnContinue.unanswered() : []
    // A retry waiting for the provider's capacity ends its turn with the error it stood in for: no later host would hear it again (#1693). Before the host is marked as leaving: the end is the error's, not a stop of the quit's. A stop's wait is stored, for the next host (#1415)
    this.host.turnContinue.stopAll()
    this.disposing = true
    this.leaveHost('Centralu is shutting down')
    /*
     * A linked hub's update stops this host (#1618): the turns it ends are the ones in a turn now, read in the same step as
     * the processes are let go of below, with no new turn taken since `leaveHost`. Listed once the processes are down and
     * their last output written (below), each with the last row of its conversation then: the mark the next start
     * continues it by. A list of its own, beside any an earlier stop left (turns this host had not continued yet)
     */
    const sessions = this.stoppingForUpdate && this.host.keeperOpts.updateResume ? this.host.listSessions() : []
    const cut = cutTurns({ sessions, terminals: 0, commandRuns: 0 }, woken.filter((w) => w.turn).map((w) => w.sessionId))
    /*
     * And what else the stop ends in them (#1902): the background tasks their processes hold, with the command of the call that
     * started each, and the cards that wait for the person. Read here, before the processes go: the tool reports each task gone
     * as its process ends, and the store's record of them is emptied at the next start. Idle sessions count: a dev server
     * outlives the turn that started it.
     */
    const stopped = this.modules().updates.stoppedAtUpdate(sessions, (id, callId) => this.host.store.messages.toolCallInput(id, callId), woken.flatMap((w) => (w.stopped ? [w.stopped] : [])))
    // The messages in progress are written as they stand — a shutdown must not swallow the last two seconds (#66).
    // Written, not closed: the supervisor may kill the host before the processes are down
    for (const [id, run] of this.host.record.streams) this.host.record.flushStream(id, run)
    // Even if one fails, the rest are still cleaned up — one rejection blocking the whole cleanup during
    // shutdown would leave orphans behind
    // No merge check's git or gh is still running once this returns (#368)
    await Promise.allSettled([...[...this.host.handles.values()].map((h) => h.dispose()), ...this.host.merges.mergeChecks])
    // The closed processes get a moment to leave on their own before the host's exit takes them along (#353)
    // An adapter with nothing to settle is waited for as one that settled at once
    await Promise.allSettled([...this.host.adapters.values()].map((a) => a.settle?.() ?? Promise.resolve()))
    // Closed once the processes are down, so their last deltas grow the open rows instead of opening new ones (#213)
    for (const id of [...this.host.record.streams.keys()]) this.host.record.closeStream(id)
    if ((cut.length || stopped.length) && this.host.keeperOpts.updateResume) {
      // One mark for both, read now: the processes are down and their last rows written, which the next start's reading must find
      const mark = (id: string) => this.host.store.messages.nextSeq(id) - 1
      this.modules().updates.recordUpdateCut(this.host.keeperOpts.updateResume, cut.map((t) => ({ ...t, seq: mark(t.id) })), stopped.map((x) => ({ ...x, seq: mark(x.id) })))
    }
    // Stamped after dispose finishes (see the comment on stampExternalSynced). Never stamped on a
    // crash — stamping the current time when the actual moment of death is unknown could swallow
    // whatever happened externally between death and discovery.
    for (const id of [...this.host.handles.keys()]) {
      this.host.externals.stampExternalSynced(id)
      this.host.dropHandle(id)
    }
  }

  /**
   * What ends with this host as it lets its sessions go (`disposeAll`): the reconnect clocks among them, which would
   * otherwise flag a session from a host that had already left. `why` is what the waits it fails hear.
   */
  private leaveHost(why: string): void {
    // Reconnect clocks die with the host (#698); the next one starts its own from the session's next event
    this.host.interruptions.stopAll()
    this.modules().projects.files.close()
    // Ends a merge check's gh; the check itself is waited for with the processes (#368). The next host checks merges
    // again at its start
    this.host.merges.mergeChecksStop.abort()
    this.host.apps.appsHub?.rt.attachBrokerHost(null)
    for (const readers of this.host.inputs.turnObservers.values()) for (const observer of readers) observer.fail(new Error(why))
    this.host.hostCards.endHostAsks()
    this.host.apps.appAccess?.dispose()
    this.host.apps.appsHub?.dispose()
  }

  /**
   * What the sessions take over at the host's start, once the modules built over them exist: the usage figures the last host stored,
   * the sessions it left, and the sweeps of what it left part way
   */
  restore(): void {
    this.modules().usage.startHistory(
      () => [...new Set([...this.host.handles.keys()].map((id) => this.host.meta.get(id)?.tool).filter((t): t is ToolName => t !== undefined))],
      (tool) => this.host.usageFor(tool),
    )
    this.restoreAtStart()
    this.host.assistantSlot.renameFromOldName()
    // Orphaned handoff notes (#106): no handoff is under way at the start; a failure does not hold the restore, so it is not awaited
    void this.host.handoffNotes.sweepOrphanHandoffNotes().catch(() => {})
    void this.host.handoffFlow.finishAssistantReplace().catch((e: unknown) => console.error(`[agent-host] the Assistant's replace was not finished: ${errorMessage(e)}`))
    void this.host.trash.sweepSessionFiles()
    this.host.worktree.sweepAtStart((id) => this.host.store.trash.isTrashed(id))
    this.modules().projects.creation.sweepUnfinishedPlaces()
    // Places no session is in any more, as one whose sessions were archived before (#2677 D2); it reads git, so it is not awaited
    void this.modules().projects.deletion.settlePlaces()
    // Merges made in a terminal while the app was off (#69); a failure does not hold the restore, so it is not awaited
    for (const pid of new Set([...this.host.meta.values()].flatMap((s) => (s.worktree && s.projectId ? [s.projectId] : [])))) {
      this.host.merges.checkMergedInBackground(pid)
    }
  }

  /** The sessions as the last host left them, read once as this host starts (`restore`) */
  private restoreAtStart(): void {
    const { store, keeperOpts } = this.host
    /** Sessions whose turn a hub's update cut, continued once the start is done (#1618, `TurnContinue.wakeAfterUpdate`) */
    const cutByUpdate: SessionInfo[] = []
    /** What an update's stop ended in each session besides its turn (#1902), by session: told once the start is done (`TurnContinue.wakeAfterUpdate`) */
    const stoppedBy = new Map<string, Stopped>()
    const lists = keeperOpts.updateResume ? new (this.modules().updates.UpdateResumeLists)(keeperOpts.updateResume) : null
    this.updateLists = lists
    for (const s of store.sessions.listSessions()) {
      const { fixed, lost, goesOn, bySystem } = resetLiveState(s, lists, store, keeperOpts.systemEnd)
      // Started from a linked computer (#1273): kept beside the row, as its depth is
      this.host.putSession(withHubMark(store.settings, fixed))
      if (lost) {
        console.error(`[agent-host] stale state reset: ${s.id.slice(0, 8)} ${s.state} -> idle${bySystem ? ' (the system was ending)' : ''}`)
        // No window is attached yet: the marker and the interruption are read with the conversation and the list
        this.host.interruptions.markTurnLost(fixed, false, bySystem ? 'shutdown' : 'quit')
        store.sessions.upsertSession(fixed)
      }
      const stopped = lost ? null : lists?.stoppedOf(s.id, s.lastSeq) ?? null
      if (stopped) stoppedBy.set(s.id, stopped)
      if (goesOn) {
        console.error(`[agent-host] ${s.id.slice(0, 8)}: an update of this machine ended its turn; continuing it`)
        store.sessions.upsertSession(fixed)
        cutByUpdate.push(fixed)
        // Until its Continue is in: a wake meanwhile (a window that sees the machine back) keeps it in its turn (`SessionStarts`)
        this.host.restartPolicy.continuingTurns.add(s.id)
        this.continuedAfterUpdate.push({ sessionId: s.id, at: Date.now() })
      }
    }
    // A listed session this start does not find cut by that stop (at rest, gone, or in a later turn) has nothing to continue
    for (const id of lists?.ids() ?? []) if (!cutByUpdate.some((s) => s.id === id) && !stoppedBy.has(id)) this.updateLists?.done(id)
    /** What the start takes over as going on: the turns an update cut (#1618) */
    const goingOn = new Set(cutByUpdate.map((s) => s.id))
    // And a session at rest whose background tasks the stop ended is woken for the note alone (#1902)
    const cutIds = new Set(cutByUpdate.map((s) => s.id))
    const updateCuts: UpdateCut[] = [
      ...cutByUpdate.map((s) => ({ sessionId: s.id, turn: true, stopped: stoppedBy.get(s.id) ?? null })),
      ...[...stoppedBy].filter(([id]) => !cutIds.has(id)).map(([id, stopped]) => ({ sessionId: id, turn: false, stopped })),
    ]
    // No process outlives its host, so no card the previous host left standing is still asked (#428): every rest it wrote goes
    this.host.cardRests.restore(() => false)
    // The reports owed of children on linked machines (#1038): each settles once its machine says where it stands
    this.host.remoteAgents.restore()
    this.keptAtStart = goingOn
    // The stops the last host left waiting for the network or a usage limit's reset (stored with each session, #1415) are waited for again
    this.host.turnContinue.restore(this.host.meta.values())
    this.host.turnContinue.wakeAfterUpdate(updateCuts)
  }
}

/**
 * The row a session starts this host with. A live state is true only while a process exists, and the last host took its
 * processes with it: a turn it was in is lost and reset to idle, and the session wakes when something next addresses it.
 * The turns found cut are those a stop lists as cut: one definition, `turnCut` (idle.ts, #1618).
 */
function resetLiveState(
  s: SessionInfo,
  lists: UpdateResumeLists | null,
  store: HostTenureHost['store'],
  end: SystemEnd | null | undefined,
): { fixed: SessionInfo; lost: boolean; goesOn: boolean; bySystem: boolean } {
  const cut = turnCut(s)
  /*
   * Except where an update cut the turn (#1618): the turn goes on, in a new process. It stays `working` until it is continued, so a hub reading this machine meanwhile sees a
   * turn running, not one that ended; the report it owes stays owed. If it cannot be continued, it is reset there
   * (`turnLostInSwap`). Only the turn the stop listed: its
   * conversation still ends where it ended when that stop was done (`UpdateResumeLists.cut`), so a list left behind
   * names no later turn, such as one a stop of the person's cut after a rollback to a host that never reads lists. It
   * holds because every listed session leaves this start with a row past the mark: the Continue's line, or the stopped
   * mark `restoreAtStart` keeps (`turnLostInSwap` for one that cannot be continued)
   */
  // One that reads at rest only by a `woken` entry (`cutTurns`): a woken turn a second update stopped before its first answer
  const goesOn = s.state !== 'error' && !!lists?.cut(s.id, s.lastSeq, !cut)
  const stale = cut && !goesOn
  /*
   * Where the last host recorded the system ending (#1397): a turn it lost is the system's, unless the session has rows from
   * after that end (a later host's, of a build that reads no record). And a session in `error` by an `adapter_crashed` about
   * then: its agent got the system's termination too (exit 0) and the host wrote the error before it went. It is no crash,
   * so it is reset and marked as a lost turn is
   */
  const recent = end && (stale || s.state === 'error') ? store.messages.loadMessages(s.id, 20) : []
  const crashedAtEnd = !cut && crashedInSystemEnd(s, recent, end)
  const lost = stale || crashedAtEnd
  const bySystem = crashedAtEnd || (stale && cutBySystemEnd(end, recent.at(-1)?.ts))
  const fixed = lost ? { ...s, state: 'idle' as const, waitingSince: null } : goesOn ? { ...s, state: 'working' as const, waitingSince: null } : s
  return { fixed, lost, goesOn, bySystem }
}
