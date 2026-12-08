import type { AutoCompact, NormalizedEvent, SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter, SessionHandle } from '../../adapters/contract.js'
import type { CompactOutcome, CompactTexts, SelfCompaction, SelfCompactionHost } from './self-compaction.js'
import type { ContextNudges, ContextNudgesHost } from './context-nudges.js'
import type { ContextMeter } from './context-meter.js'
import type { ModelWindows, WindowSettings } from './auto-compact.js'
import type { ThenSettings } from './then-keep.js'

export type { CompactOutcome, CompactTexts }

/** A session as the auto-compact plan reads it */
type Planned = Pick<SessionInfo, 'tool' | 'model' | 'projectId'>

/** Where a session's tool compacts by itself (#1376): whether Centralu sets it, the share of the window, and the tokens */
export type AutoCompactPlan = { controlled: boolean; share: number; tokens: number | null }

/** The compaction and the context meter (docs/architecture.md §2), as the other modules take them from `wire()` */
export type SessionContext = {
  /** A session's own request to compact (`sessions` compact) */
  compact: SelfCompaction['request']
  /** The tokens a session's tool compacts at by itself, null when Centralu sets none */
  ceilingOf(m: Planned): number | null
  autoCompactPlan(m: Planned): AutoCompactPlan
  /** Starts compacting the sessions at rest over the lower share (#1451), and takes up what the last host left of a `sessions` compact (#2024) */
  start(): void
  /** Stops the compaction's and the nudges' clocks; the shutdown plan does it before the sessions are let go of */
  stop(): void
  /** An event of a session, heard by the compaction and the nudges; `ended`: it ends a turn. Never throws: a session's event must not fail for them */
  observe(e: NormalizedEvent, ended: boolean): void
  readonly selfCompaction: Pick<SelfCompaction, 'compactTurn' | 'stepOpens' | 'compacts' | 'goesOn' | 'observe'>
  readonly contextNudges: Pick<ContextNudges, 'observe'>
  readonly modelWindows: Pick<ModelWindows, 'note' | 'shareWindow' | 'started' | 'forget' | 'of'>
  readonly contextMeter: Pick<ContextMeter, 'stale' | 'observe'>
}

/** What the module is built from: the store's settings it keeps its records in, its words, the person's setting, and the session side of each service */
export type ContextDeps = {
  readonly settings: WindowSettings & ThenSettings
  readonly texts: CompactTexts
  setting(): AutoCompact
  readonly compaction: Omit<SelfCompactionHost, 'texts' | 'window' | 'setting' | 'keep' | 'command' | 'queued' | 'nudge' | 'notice'> & {
    /** The session's live handle, when its process runs */
    readonly handle: (sessionId: string) => SessionHandle | undefined
    readonly adapter: (tool: ToolName) => AgentAdapter | undefined
    /** Whether mail waits to wake the session (`MailHooks.waiting`) */
    readonly mailWaiting: (sessionId: string) => boolean
    /** An event of the session, as if its tool had said it */
    readonly note: (e: NormalizedEvent) => void
  }
  readonly nudges: Omit<ContextNudgesHost, 'texts' | 'window' | 'setting' | 'nudge' | 'notice'>
}
