import type { AutoCompact, SessionInfo } from '@cc/protocol'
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
  readonly compaction: Omit<SelfCompactionHost, 'texts' | 'window' | 'setting' | 'keep'>
  readonly nudges: Omit<ContextNudgesHost, 'texts' | 'window' | 'setting' | 'nudge' | 'notice'>
}
