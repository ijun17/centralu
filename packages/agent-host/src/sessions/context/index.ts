import { autoCompactPlan, ModelWindows } from './auto-compact.js'
import { ContextMeter } from './context-meter.js'
import { ContextNudges } from './context-nudges.js'
import { SelfCompaction } from './self-compaction.js'
import { settingThenKeep } from './then-keep.js'
import type { ContextDeps, SessionContext } from './port.js'

export type { AutoCompactPlan, CompactOutcome, CompactTexts, ContextDeps, SessionContext } from './port.js'
export { DECLARATIONS } from './rpc.js'

/** The compaction and the context meter, built once for the host (docs/architecture.md §2) */
export function wire(deps: ContextDeps): SessionContext {
  const modelWindows = new ModelWindows(deps.settings)
  const window = (m: Parameters<ModelWindows['of']>[0]) => modelWindows.of(m)
  const selfCompaction = new SelfCompaction({
    ...deps.compaction,
    texts: deps.texts,
    window,
    setting: () => deps.setting(),
    keep: settingThenKeep(deps.settings),
  })
  const contextNudges = new ContextNudges({
    ...deps.nudges,
    texts: deps.texts,
    window,
    setting: () => deps.setting(),
    nudge: deps.compaction.nudge,
    notice: deps.compaction.notice,
  })
  const plan: SessionContext['autoCompactPlan'] = (m) => autoCompactPlan(deps.setting(), modelWindows, m)
  return {
    compact: (sessionId, focus, then) => selfCompaction.request(sessionId, focus, then),
    ceilingOf: (m) => plan(m).tokens,
    autoCompactPlan: plan,
    start: () => {
      selfCompaction.start()
      selfCompaction.recover()
    },
    stop: () => {
      selfCompaction.stop()
      contextNudges.stop()
    },
    selfCompaction,
    contextNudges,
    modelWindows,
    contextMeter: new ContextMeter(),
  }
}
