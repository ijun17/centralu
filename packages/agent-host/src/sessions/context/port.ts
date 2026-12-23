import type { AutoCompact, NormalizedEvent, SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter, SessionHandle } from '../../adapters/contract.js'
import type { CompactOutcome, CompactTexts, SelfCompaction, SelfCompactionHost } from './self-compaction.js'
import type { ContextNudgesHost } from './context-nudges.js'
import type { ContextMeter } from './context-meter.js'
import type { ModelWindows, WindowSettings } from './auto-compact.js'
import type { ThenSettings } from './then-keep.js'

export type { CompactOutcome, CompactTexts }

type Planned = Pick<SessionInfo, 'tool' | 'model' | 'projectId'>

export type AutoCompactPlan = { controlled: boolean; share: number; tokens: number | null }

export type SessionContext = {
  compact: SelfCompaction['request']
  ceilingOf(m: Planned): number | null
  autoCompactPlan(m: Planned): AutoCompactPlan
  start(): void
  stop(): void
  observe(e: NormalizedEvent, ended: boolean): void
  readonly selfCompaction: Pick<SelfCompaction, 'compactTurn' | 'stepOpens' | 'compacts' | 'requested' | 'goesOn' | 'observe' | 'forget'>
  readonly modelWindows: Pick<ModelWindows, 'note' | 'shareWindow' | 'started' | 'forget' | 'of'>
  readonly contextMeter: Pick<ContextMeter, 'stale' | 'observe'>
}

export type ContextDeps = {
  readonly settings: WindowSettings & ThenSettings
  readonly texts: CompactTexts
  setting(): AutoCompact
  readonly compaction: Omit<SelfCompactionHost, 'texts' | 'window' | 'setting' | 'keep' | 'command' | 'queued' | 'nudge' | 'notice'> & {
    readonly handle: (sessionId: string) => SessionHandle | undefined
    readonly adapter: (tool: ToolName) => AgentAdapter | undefined
    readonly mailWaiting: (sessionId: string) => boolean
    readonly restarting: (sessionId: string) => Promise<void> | undefined
    readonly note: (e: NormalizedEvent) => void
  }
  readonly nudges: Omit<ContextNudgesHost, 'texts' | 'window' | 'setting' | 'nudge' | 'notice'>
}
