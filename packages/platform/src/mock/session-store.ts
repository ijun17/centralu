import {
  appViewRecord,
  applySessionState,
  continuesStreamRow,
  endsStreamRow,
  isRecord,
  keepsSubagentStep,
  nextContext,
  recordedRowKind,
  setsAsideStreamRow,
  streamRowKind,
  subagentStepRow,
  lossWithoutStop,
  type NormalizedEvent,
  type SessionInfo,
  type StoredMessage,
} from '@cc/protocol/client'
import type { MockClock } from './clock.js'

const withSeq = (e: NormalizedEvent, seq: number): NormalizedEvent => Object.assign({}, e, { seq })

export class SessionStore {
  sessions = new Map<string, SessionInfo>()
  messages = new Map<string, StoredMessage[]>()
  subagentMessages = new Map<string, StoredMessage[]>()
  subagentTrashedAt = new Map<string, number>()
  subagentReads = 0
  private streams = new Map<string, StoredMessage>()
  private aside = new WeakSet<StoredMessage>()

  pushMessage(m: StoredMessage): void {
    this.streams.delete(m.sessionId)
    const arr = this.messages.get(m.sessionId) ?? []
    arr.push(m)
    this.messages.set(m.sessionId, arr)
  }

  recordSubagentStep(event: Extract<NormalizedEvent, { type: 'subagent_event' }>): number | null {
    const step = event.step
    if (!keepsSubagentStep(step)) return null
    const key = `${event.sessionId} ${event.parentCallId}`
    const rows = this.subagentMessages.get(key) ?? []
    const stepSeq = (rows.at(-1)?.seq ?? 0) + 1
    rows.push({ sessionId: event.sessionId, seq: stepSeq, ...subagentStepRow(step), payload: step, ts: this.clock.now() })
    this.subagentMessages.set(key, rows)
    return stepSeq
  }

  isRepeatedNotice(event: NormalizedEvent): boolean {
    return !!(
      event.type === 'notice' &&
      event.oncePerSession &&
      (this.messages.get(event.sessionId) ?? []).some(
        (m) => m.kind === 'marker' && isRecord(m.payload) && m.payload.type === 'notice' && m.payload.text === event.text,
      )
    )
  }

  applyLiveFacts(s: SessionInfo, event: NormalizedEvent): void {
    applySessionState(s, event, this.clock.now())
    if (event.type === 'worktree_merged') {
      s.worktreeMerged = true
    } else if (event.type === 'worktree_pr') {
      s.worktreePr = event.pr
    }
    s.context = nextContext(s.context, event)
    if (event.type === 'agent_version') s.agentVersion = event.version
    if (event.type === 'session_live') s.live = event.live
    if (event.type === 'interruption') s.interruption = event.interruption
    if (event.type === 'state_change' && event.state === 'working') s.interruption = lossWithoutStop(s.interruption)
    if (event.type === 'settings_changed') {
      s.model = event.model
      s.effort = event.effort
      s.verbosity = event.verbosity
      s.serviceTier = event.serviceTier ?? null
      if (event.permissionPreset) s.permissionPreset = event.permissionPreset
    }
  }

  record(s: SessionInfo, event: NormalizedEvent, incoming: NormalizedEvent): NormalizedEvent {
    const streamKind = streamRowKind(event)
    if (streamKind) {
      const piece = 'text' in event && typeof event.text === 'string' ? event.text : ''
      const run = this.streams.get(s.id)
      if (run && continuesStreamRow({ ...run, aside: this.aside.has(run) }, event)) {
        const before = isRecord(run.payload) ? run.payload : {}
        run.payload = { ...before, text: (typeof before.text === 'string' ? before.text : '') + piece }
        s.lastSeq = Math.max(s.lastSeq, run.seq)
        return withSeq(incoming, run.seq)
      }
      this.streams.delete(s.id)
      if (!piece) return incoming
      const row = this.append(s, 'assistant', streamKind, event)
      this.streams.set(s.id, row)
      return withSeq(incoming, row.seq)
    }
    const open = this.streams.get(s.id)
    const setAside = open !== undefined && setsAsideStreamRow(open, event)
    if (endsStreamRow(event)) this.streams.delete(s.id)
    const recorded = recordedRowKind(event)
    if (recorded) {
      const row = this.append(s, 'system', recorded, event.type === 'app_view' ? appViewRecord(event) : event)
      if (setAside) {
        this.aside.add(open)
        this.streams.set(s.id, open)
      }
      return withSeq(incoming, row.seq)
    }
    if (event.type === 'user_message' || event.type === 'message_image') {
      const row = event.type === 'user_message' ? this.append(s, 'user', 'text', event) : this.append(s, 'system', 'image', event)
      return withSeq(incoming, row.seq)
    }
    return incoming
  }

  private append(s: SessionInfo, role: StoredMessage['role'], kind: StoredMessage['kind'], payload: unknown): StoredMessage {
    const row: StoredMessage = { sessionId: s.id, seq: (this.messages.get(s.id)?.length ?? 0) + 1, role, kind, payload, ts: this.clock.now() }
    this.pushMessage(row)
    s.lastSeq = row.seq
    return row
  }

  constructor(
    private readonly clock: MockClock,
  ) {}
}
