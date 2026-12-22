import { liveTools, type SessionCore } from './session-core.js'
import type { SessionChildren } from './children/index.js'
import type { SessionInfo, ToolName } from '@cc/protocol'
import { errorMessage } from '@cc/protocol'
import { cutTurns, inTurn, turnCut } from '../idle.js'
import { crashedInSystemEnd, cutBySystemEnd, lastErrorIn, type SystemEnd } from '../lifecycle/system-end.js'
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
import { raceTimeout } from '../timing.js'

export const LATE_PROCESSES_MS = 3_000

export type HostTenureHost = Pick<SessionCore, 'adapters' | 'dropHandle' | 'emit' | 'handles' | 'meta' | 'putSession' | 'store'> & { readonly children: Pick<SessionChildren['children'], 'turnEnded' | 'noteContinuedCut' | 'dropContinuedCut'> } &
  Pick<SessionEventsHost, 'interruptions' | 'turnContinue'> &
  Pick<MailSessionsHost, 'events'> & {
    readonly keeperOpts: { updateResume?: UpdateResumeFolder; systemEnd?: SystemEnd | null }
    readonly apps: SessionAppWiring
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

export class HostTenure {
  constructor(
    private readonly host: HostTenureHost,
    private readonly modules: () => Pick<SessionsModules, 'mail' | 'projects' | 'updates' | 'usage'>,
  ) {}

  private continuedAfterUpdate: { sessionId: string; at: number }[] = []
  private updateLists: UpdateResumeLists | null = null
  private stoppingForUpdate = false
  disposing = false
  private keptAtStart: ReadonlySet<string> = new Set()

  keptInTurn(sessionId: string): boolean {
    const m = this.host.meta.get(sessionId)
    return this.keptAtStart.has(sessionId) && !!m && inTurn(m.state)
  }

  private turnLostInSwap(m: Readonly<SessionInfo>): void {
    const change = { type: 'state_change' as const, sessionId: m.id, state: 'idle' as const, reason: 'reattach_failed' }
    this.host.events.applyStateHint(change, m)
    this.host.interruptions.markTurnLost(m, true)
    this.host.store.sessions.upsertSession(m)
    this.host.emit(change)
    this.host.children.turnEnded(m.id)
    this.modules().mail.view.mailStopped(m.id, 'uncontinued')
  }

  updateStep({ sessionId, turn }: UpdateCut, step: UpdateStep, err?: unknown): void {
    if (step === 'going') {
      if (turn) this.host.children.noteContinuedCut(sessionId)
      return
    }
    if (step !== 'sent') this.host.children.dropContinuedCut(sessionId)
    if (step === 'left') return
    this.host.restartPolicy.continuingTurns.delete(sessionId)
    if (step === 'failed' && !turn) console.error(`[agent-host] ${sessionId.slice(0, 8)}: the agent could not be told what an update stopped (${errorMessage(err)})`)
    else if (step === 'failed') {
      console.error(`[agent-host] ${sessionId.slice(0, 8)}: the turn an update ended could not be continued (${errorMessage(err)})`)
      const m = this.host.meta.get(sessionId)
      if (m) this.turnLostInSwap(m)
    }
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

  private sweepingHandles = false
  lettingGo(): boolean {
    return this.sweepingHandles
  }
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
    const woken = this.stoppingForUpdate ? this.host.turnContinue.unanswered() : []
    this.host.turnContinue.stopAll()
    this.disposing = true
    this.leaveHost('Centralu is shutting down')
    const sessions = this.stoppingForUpdate && this.host.keeperOpts.updateResume ? this.host.listSessions() : []
    const cut = cutTurns({ sessions, terminals: 0, commandRuns: 0 }, woken.filter((w) => w.turn).map((w) => w.sessionId))
    const stopped = this.modules().updates.stoppedAtUpdate(sessions, (id, callId) => this.host.store.messages.toolCallInput(id, callId), woken.flatMap((w) => (w.stopped ? [w.stopped] : [])))
    for (const [id, run] of this.host.record.streams) this.host.record.flushStream(id, run)
    await Promise.allSettled([...[...this.host.handles.values()].map((h) => h.dispose()), raceTimeout(Promise.allSettled(this.host.processes.changing()), LATE_PROCESSES_MS, undefined), ...this.host.merges.mergeChecks, this.modules().projects.deletion.stop()])
    await Promise.allSettled([...this.host.adapters.values()].map((a) => a.settle?.() ?? Promise.resolve()))
    for (const id of [...this.host.record.streams.keys()]) this.host.record.closeStream(id)
    if ((cut.length || stopped.length) && this.host.keeperOpts.updateResume) {
      const mark = (id: string) => this.host.store.messages.nextSeq(id) - 1
      this.modules().updates.recordUpdateCut(this.host.keeperOpts.updateResume, cut.map((t) => ({ ...t, seq: mark(t.id) })), stopped.map((x) => ({ ...x, seq: mark(x.id) })))
    }
    for (const id of [...this.host.handles.keys()]) {
      this.host.externals.stampExternalSynced(id)
      this.host.dropHandle(id)
    }
  }

  private leaveHost(why: string): void {
    this.host.interruptions.stopAll()
    this.modules().projects.files.close()
    this.host.merges.mergeChecksStop.abort()
    this.host.apps.appsHub?.rt.attachBrokerHost(null)
    for (const readers of this.host.inputs.turnObservers.values()) for (const observer of readers) observer.fail(new Error(why))
    this.host.hostCards.endHostAsks()
    this.host.apps.appAccess?.dispose()
    this.host.apps.appsHub?.dispose()
  }

  restore(): void {
    this.modules().usage.startHistory(
      () => liveTools(this.host),
      (tool) => this.host.usageFor(tool),
    )
    this.restoreAtStart()
    this.host.assistantSlot.renameFromOldName()
    void this.host.handoffNotes.sweepOrphanHandoffNotes().catch(() => {})
    void this.host.handoffFlow.finishAssistantReplace().catch((e: unknown) => console.error(`[agent-host] the Assistant's replace was not finished: ${errorMessage(e)}`))
    void this.host.trash.sweepSessionFiles()
    this.host.worktree.sweepAtStart((id) => this.host.store.trash.isTrashed(id))
    this.modules().projects.creation.sweepUnfinishedPlaces()
    void this.modules().projects.deletion.settlePlaces()
    for (const pid of new Set([...this.host.meta.values()].flatMap((s) => (s.worktree && s.projectId ? [s.projectId] : [])))) {
      this.host.merges.checkMergedInBackground(pid)
    }
  }

  private restoreAtStart(): void {
    const { store, keeperOpts } = this.host
    const cutByUpdate: SessionInfo[] = []
    const stoppedBy = new Map<string, Stopped>()
    const lists = keeperOpts.updateResume ? new (this.modules().updates.UpdateResumeLists)(keeperOpts.updateResume) : null
    this.updateLists = lists
    for (const s of store.sessions.listSessions()) {
      const { fixed, lost, goesOn, bySystem } = resetLiveState(s, lists, store, keeperOpts.systemEnd)
      this.host.putSession(withHubMark(store.settings, fixed))
      if (lost) {
        console.error(`[agent-host] stale state reset: ${s.id.slice(0, 8)} ${s.state} -> idle${bySystem ? ' (the system was ending)' : ''}`)
        this.host.interruptions.markTurnLost(fixed, false, bySystem ? 'shutdown' : 'quit')
        store.sessions.upsertSession(fixed)
      }
      const stopped = lost ? null : lists?.stoppedOf(s.id, s.lastSeq) ?? null
      if (stopped) stoppedBy.set(s.id, stopped)
      if (goesOn) {
        console.error(`[agent-host] ${s.id.slice(0, 8)}: an update of this machine ended its turn; continuing it`)
        store.sessions.upsertSession(fixed)
        cutByUpdate.push(fixed)
        this.host.restartPolicy.continuingTurns.add(s.id)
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
    this.host.cardRests.restore(() => false)
    this.host.remoteAgents.restore()
    this.keptAtStart = goingOn
    this.host.turnContinue.restore(this.host.meta.values())
    this.host.turnContinue.wakeAfterUpdate(updateCuts)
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
