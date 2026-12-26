import type { RestartPolicy, SessionAppWiring, SessionEvents, SessionProcesses, TurnContinue, TurnInputs } from './port.js'
import type { InterruptionWatch } from './interruption-watch.js'
import type { ToolQueries } from './tool-queries.js'
import { type HostValues, liveTools, type SessionCore, type SessionTable } from './session-core.js'
import type { SessionChildren } from './children/port.js'
import type { SessionInfo } from '@cc/protocol'
import { errorMessage } from '@cc/protocol'
import { cutTurns, inTurn, turnCut } from '../idle.js'
import { crashedInSystemEnd, cutBySystemEnd, lastErrorIn, type SystemEnd } from '../lifecycle/system-end.js'
import type { Ended, Stopped, UpdateResumeLists } from '../updates/port.js'
import { refusedWith } from '../kernel/rpc-error.js'
import type { SessionCards } from './cards/port.js'
import type { SessionRemote } from './remote/port.js'
import type { ExternalConversations } from './external-conversations.js'
import { withHubMark } from '../links/starting-hub.js'
import type { MergeChecks } from './merge-checks.js'
import type { SessionContext } from './context/port.js'
import type { SessionRecord } from './session-record.js'
import type { UpdateCut, UpdateStep } from './turn-continue.js'
import type { SessionAssistant } from './assistant/port.js'
import type { SessionHandoff } from './handoff/port.js'
import type { SessionArchive } from './archive/port.js'
import type { SessionWorktree } from './worktree/port.js'
import { quittingNow } from '../kernel/tool-answers.js'
import type { SessionsModules } from './other-modules.js'
import { raceTimeout } from '../timing.js'

export const LATE_PROCESSES_MS = 3_000

export type HostTenureHost = Pick<SessionCore, 'adapters' | 'dropHandle' | 'emit' | 'handles' | 'meta' | 'putSession' | 'store'> & Pick<SessionTable, 'listSessions'> & Pick<HostValues, 'keeperOpts'>

export type HostTenureOwn = {
  readonly apps: Pick<SessionAppWiring, 'appAccess' | 'appsHub'>
  readonly archive: Pick<SessionArchive, 'trash'>
  readonly assistantSlot: Pick<SessionAssistant, 'renameFromOldName'>
  readonly cards: Pick<SessionCards, 'cardRests' | 'hostCards'>
  readonly children: Pick<SessionChildren, 'children'>
  readonly context: Pick<SessionContext, 'stop'>
  readonly events: Pick<SessionEvents, 'applyStateHint' | 'closeHandle' | 'settleState' | 'turnStarts'>
  readonly externals: Pick<ExternalConversations, 'stampExternalSynced'>
  readonly handoffs: Pick<SessionHandoff, 'handoffFlow' | 'handoffNotes'>
  readonly inputs: Pick<TurnInputs, 'turnObservers'>
  readonly interruptions: Pick<InterruptionWatch, 'markTurnLost' | 'stopAll'>
  readonly merges: Pick<MergeChecks, 'checkMergedInBackground' | 'mergeChecks' | 'mergeChecksStop'>
  readonly processes: Pick<SessionProcesses, 'changing' | 'processesClosing'>
  readonly record: Pick<SessionRecord, 'closeStream' | 'flushStream' | 'streams'>
  readonly remote: Pick<SessionRemote, 'remoteAgents'>
  readonly restartPolicy: Pick<RestartPolicy, 'continuingTurns'>
  readonly toolQueries: Pick<ToolQueries, 'usageFor'>
  readonly turnContinue: Pick<TurnContinue, 'cutTurnsStanding' | 'queueAfterUpdate' | 'restore' | 'stopAll' | 'unanswered' | 'wakeAfterUpdate'>
  readonly worktree: Pick<SessionWorktree, 'sweepAtStart'>
}

export class HostTenure {
  constructor(
    private readonly host: HostTenureHost,
    private readonly own: () => HostTenureOwn,
    private readonly modules: () => Pick<SessionsModules, 'mail' | 'projects' | 'updates' | 'usage'>,
  ) {}

  private continuedAfterUpdate: { sessionId: string; at: number }[] = []
  private updateLists: UpdateResumeLists | null = null
  private stoppingForUpdate = false
  disposing = false
  private keptAtStart: ReadonlySet<string> = new Set()
  private projectsAtStart: readonly string[] = []

  keptInTurn(sessionId: string): boolean {
    const m = this.host.meta.get(sessionId)
    return this.keptAtStart.has(sessionId) && !!m && inTurn(m.state)
  }

  private turnLostInSwap(m: Readonly<SessionInfo>): void {
    const change = { type: 'state_change' as const, sessionId: m.id, state: 'idle' as const, reason: 'reattach_failed' }
    this.own().events.applyStateHint(change, m)
    this.own().interruptions.markTurnLost(m, true)
    this.host.store.sessions.upsertSession(m)
    this.host.emit(change)
    this.own().children.children.turnEnded(m.id)
    this.modules().mail.view.mailStopped(m.id, 'uncontinued')
  }

  updateStep({ sessionId, turn }: UpdateCut, step: UpdateStep, err?: unknown): void {
    if (step === 'going') {
      if (turn) this.own().children.children.noteContinuedCut(sessionId)
      return
    }
    if (step !== 'sent') this.own().children.children.dropContinuedCut(sessionId)
    if (step === 'left') return
    this.own().restartPolicy.continuingTurns.delete(sessionId)
    if (step === 'failed' && !turn) console.error(`[agent-host] ${sessionId.slice(0, 8)}: the agent could not be told what an update stopped (${errorMessage(err)})`)
    else if (step === 'failed') {
      console.error(`[agent-host] ${sessionId.slice(0, 8)}: the turn an update ended could not be continued (${errorMessage(err)})`)
      const m = this.host.meta.get(sessionId)
      if (m) this.turnLostInSwap(m)
    }
    if (step === 'dropped' && turn) console.error(`[agent-host] ${sessionId.slice(0, 8)}: the turn an update ended is not continued (the session was ${this.host.meta.get(sessionId)?.state ?? 'gone'})`)
    if (step === 'dropped' || (step === 'failed' && turn)) this.notContinued(sessionId)
    this.updateLists?.done(sessionId, step === 'dropped')
  }

  leavingForUpdate(): boolean {
    return this.disposing && this.stoppingForUpdate
  }

  private notContinued(sessionId: string): void {
    this.continuedAfterUpdate = this.continuedAfterUpdate.filter((c) => c.sessionId !== sessionId)
  }

  stopForUpdate(): void {
    this.stoppingForUpdate = true
  }

  takeUpdateEnded(): Ended {
    return this.updateLists?.takeEnded() ?? { terminals: [], runs: [] }
  }

  updateContinued(): { sessionId: string; at: number }[] {
    return [...this.continuedAfterUpdate]
  }

  lettingGo(): boolean {
    return this.disposing
  }
  refuseWhileLettingGo(): void {
    if (this.lettingGo()) throw refusedWith(quittingNow(), { reason: 'quitting' })
  }

  async disposeAll(): Promise<void> {
    this.modules().usage.recorder.stop()
    this.own().context.stop()
    const woken = this.stoppingForUpdate ? this.own().turnContinue.unanswered() : []
    const standing = this.own().turnContinue.cutTurnsStanding()
    this.own().turnContinue.stopAll()
    this.disposing = true
    this.leaveHost('Centralu is shutting down')
    const sessions = this.stoppingForUpdate && this.host.keeperOpts.updateResume ? this.host.listSessions() : []
    const running = cutTurns({ sessions, terminals: 0, commandRuns: 0 }, woken.filter((w) => w.turn).map((w) => w.sessionId))
    const stopped = this.modules().updates.stoppedAtUpdate(sessions, (id, callId) => this.host.store.messages.toolCallInput(id, callId), woken.flatMap((w) => (w.stopped ? [w.stopped] : [])))
    for (const [id, run] of this.own().record.streams) this.own().record.flushStream(id, run)
    const unbegun = new Set<string>()
    const disposed = [...this.host.handles].map(async ([id, h]) => {
      const neverBegan = this.own().events.turnStarts.neverBegan(id)
      await this.own().processes.processesClosing.get(id)
      await this.own().events.closeHandle(id, h)
      if (!neverBegan() || standing.has(id)) return
      unbegun.add(id)
      const m = this.host.meta.get(id)
      if (m && inTurn(m.state)) this.own().events.settleState(m, { type: 'state_change', sessionId: id, state: 'waiting_input' })
    })
    await Promise.allSettled([...disposed, raceTimeout(Promise.allSettled([...this.own().processes.changing(), this.modules().projects.creation.filled()]), LATE_PROCESSES_MS, undefined), ...this.own().merges.mergeChecks, this.modules().projects.deletion.stop()])
    await Promise.allSettled([...this.host.adapters.values()].map((a) => a.settle?.() ?? Promise.resolve()))
    for (const id of [...this.own().record.streams.keys()]) this.own().record.closeStream(id)
    const cut = running.filter((t) => !unbegun.has(t.id))
    if ((cut.length || stopped.length) && this.host.keeperOpts.updateResume) {
      const mark = (id: string) => this.host.store.messages.nextSeq(id) - 1
      this.modules().updates.recordUpdateCut(this.host.keeperOpts.updateResume, cut.map((t) => ({ ...t, seq: mark(t.id) })), stopped.map((x) => ({ ...x, seq: mark(x.id) })))
    }
    for (const id of [...this.host.handles.keys()]) {
      this.own().externals.stampExternalSynced(id)
      this.host.dropHandle(id)
    }
  }

  private leaveHost(why: string): void {
    this.own().interruptions.stopAll()
    this.modules().projects.files.close()
    this.own().merges.mergeChecksStop.abort()
    this.own().apps.appsHub?.rt.attachBrokerHost(null)
    for (const readers of this.own().inputs.turnObservers.values()) for (const observer of readers) observer.fail(new Error(why))
    this.own().cards.hostCards.endHostAsks()
    this.own().apps.appAccess?.dispose()
    this.own().apps.appsHub?.dispose()
  }

  restore(): void {
    this.modules().usage.startHistory(
      () => liveTools(this.host),
      (tool) => this.own().toolQueries.usageFor(tool),
    )
    this.restoreAtStart()
    this.own().assistantSlot.renameFromOldName()
    this.modules().projects.deletion.sweepUnfinishedPlaces()
    this.projectsAtStart = this.host.store.projects.listProjects().map((p) => p.id)
  }

  startPrograms(): void {
    this.own().turnContinue.restore(this.host.meta.values())
    this.own().turnContinue.wakeAfterUpdate()
    void this.own().handoffs.handoffFlow.finishAssistantReplace().catch((e: unknown) => console.error(`[agent-host] the Assistant's replace was not finished: ${errorMessage(e)}`))
    this.own().worktree.sweepAtStart((id) => this.host.store.trash.isTrashed(id))
  }

  async tidy(): Promise<void> {
    void this.own().handoffs.handoffNotes.sweepOrphanHandoffNotes().catch(() => {})
    void this.own().archive.trash.sweepSessionFiles()
    for (const pid of new Set([...this.host.meta.values()].flatMap((s) => (s.worktree && s.projectId ? [s.projectId] : [])))) {
      this.own().merges.checkMergedInBackground(pid)
    }
    await this.modules().projects.deletion.settlePlaces(this.projectsAtStart).catch((e: unknown) => console.error(`[projects] places were not settled: ${errorMessage(e)}`))
  }

  private restoreAtStart(): void {
    const { store, keeperOpts } = this.host
    const cutByUpdate: SessionInfo[] = []
    const stoppedBy = new Map<string, Stopped>()
    const lists = keeperOpts.updateResume ? new (this.modules().updates.UpdateResumeLists)(keeperOpts.updateResume) : null
    this.updateLists = lists
    store.trash.keepSharedConversations()
    for (const s of store.sessions.listSessions()) {
      const { fixed, lost, goesOn, bySystem } = resetLiveState(withHubMark(store.settings, s), lists, store, keeperOpts.systemEnd)
      this.host.putSession(fixed)
      if (lost) {
        console.error(`[agent-host] stale state reset: ${s.id.slice(0, 8)} ${s.state} -> idle${bySystem ? ' (the system was ending)' : ''}`)
        this.own().interruptions.markTurnLost(fixed, false, bySystem ? 'shutdown' : 'quit')
        store.sessions.upsertSession(fixed)
      }
      const stopped = lost ? null : lists?.stoppedOf(s.id, s.lastSeq) ?? null
      if (stopped) stoppedBy.set(s.id, stopped)
      if (goesOn) {
        console.error(`[agent-host] ${s.id.slice(0, 8)}: an update of this machine ended its turn; continuing it`)
        store.sessions.upsertSession(fixed)
        cutByUpdate.push(fixed)
        this.own().restartPolicy.continuingTurns.add(s.id)
        this.continuedAfterUpdate.push({ sessionId: s.id, at: Date.now() })
      }
    }
    for (const id of lists?.ids() ?? []) if (!cutByUpdate.some((s) => s.id === id) && !stoppedBy.has(id)) this.updateLists?.done(id)
    const goingOn = new Set(cutByUpdate.map((s) => s.id))
    const cutIds = new Set(cutByUpdate.map((s) => s.id))
    const updateCuts: UpdateCut[] = [
      ...cutByUpdate.map((s) => ({ sessionId: s.id, turn: true, stopped: stoppedBy.get(s.id) ?? null })),
      ...[...stoppedBy].filter(([id]) => !cutIds.has(id)).map(([id, stopped]) => ({ sessionId: id, turn: false, stopped })),
    ]
    this.own().cards.cardRests.restore(() => false)
    this.own().remote.remoteAgents.restore()
    this.keptAtStart = goingOn
    this.own().turnContinue.queueAfterUpdate(updateCuts)
  }
}

function resetLiveState(
  s: SessionInfo,
  lists: UpdateResumeLists | null,
  store: HostTenureHost['store'],
  end: SystemEnd | null | undefined,
): { fixed: SessionInfo; lost: boolean; goesOn: boolean; bySystem: boolean } {
  const cut = turnCut(s)
  const goesOn = s.state !== 'error' && !!lists?.cut(s.id, s.lastSeq, !cut)
  const stale = cut && !goesOn
  const recent = (end && stale) || s.state === 'error' ? store.messages.loadMessages(s.id, 20) : []
  const crashedAtEnd = !cut && crashedInSystemEnd(s, recent, end)
  const lost = stale || crashedAtEnd
  const bySystem = crashedAtEnd || (stale && cutBySystemEnd(end, recent.at(-1)?.ts))
  const fixed = lost
    ? { ...s, state: 'idle' as const, waitingSince: null }
    : goesOn
      ? { ...s, state: 'working' as const, waitingSince: null }
      : { ...s, ...(s.state === 'error' ? { lastError: lastErrorIn(recent) } : {}) }
  return { fixed, lost, goesOn, bySystem }
}
