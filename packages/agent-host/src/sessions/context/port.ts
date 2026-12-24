import type { NormalizedEvent, SessionInfo } from '@cc/protocol'
import type { HookPort } from '../hooks.js'
import type { HostTenure } from '../host-tenure.js'
import type { RestartPolicy } from '../restart-policy.js'
import type { SessionCore, SessionTable } from '../session-core.js'
import type { SessionEvents } from '../session-events.js'
import type { SessionProcesses } from '../session-processes.js'
import type { SessionsModules } from '../other-modules.js'
import type { CompactOutcome, CompactTexts, SelfCompaction } from './self-compaction.js'
import type { ContextMeter } from './context-meter.js'
import type { ModelWindows } from './auto-compact.js'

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
  readonly selfCompaction: Pick<SelfCompaction, 'compactTurn' | 'stepOpens' | 'compacts' | 'requested' | 'goesOn' | 'observe' | 'forget' | 'takeHeld'>
  readonly modelWindows: Pick<ModelWindows, 'note' | 'shareWindow' | 'started' | 'forget' | 'of'>
  readonly contextMeter: Pick<ContextMeter, 'stale' | 'observe'>
}

export type ContextDeps = {
  readonly host: Pick<SessionCore, 'adapters' | 'handles' | 'meta' | 'store'> & Pick<SessionTable, 'isLive' | 'listSessions'>
  readonly own: () => {
    readonly events: Pick<SessionEvents, 'deliverMail' | 'onEvent' | 'sendCompact'>
    readonly processes: Pick<SessionProcesses, 'sessionIdle'>
    readonly restartPolicy: Pick<RestartPolicy, 'applyDeferredRestart' | 'deferredRestarts'>
    readonly tenure: Pick<HostTenure, 'disposing'>
  }
  readonly modules: () => Pick<SessionsModules, 'mail' | 'preferences'>
  readonly texts: CompactTexts
  readonly hook: HookPort
}
