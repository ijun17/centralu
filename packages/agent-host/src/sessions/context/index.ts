import { errorMessage } from '@cc/protocol'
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
  const { handle, adapter, mailWaiting, note, ...compaction } = deps.compaction
  // Centralu's own housekeeping, which asks nothing of the person: placed for Centralu, so the line starts closed and its capsule says what happened (#2338)
  const notice = (id: string, text: string, label: string) => note({ type: 'notice', sessionId: id, level: 'info', from: 'Centralu', label, audience: 'centralu', text })
  const nudge = (id: string, text: string) => handle(id)?.nudge?.(text) ?? false
  const modelWindows = new ModelWindows(deps.settings)
  const window = (m: Parameters<ModelWindows['of']>[0]) => modelWindows.of(m)
  const selfCompaction = new SelfCompaction({
    ...compaction,
    command: (id, tool, focus) => {
      const h = handle(id)
      if (h?.compactCommand) return h.compactCommand(focus)
      return adapter(tool)?.compactCommand?.(focus) ?? '/compact'
    },
    // What waits to start a turn behind the compact turn: what the tool holds (a tool that cannot say answers null) and mail waiting for the session
    queued: (id) => {
      const held = handle(id)?.queuedInputs?.()
      return mailWaiting(id) || (held === undefined ? null : held > 0)
    },
    nudge,
    notice,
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
    nudge,
    notice,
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
    observe: (e, ended) => {
      try {
        selfCompaction.observe(e, ended)
      } catch (err) {
        console.error(`[compact] ${e.sessionId?.slice(0, 8) ?? '?'}: ${errorMessage(err)}`)
      }
      try {
        contextNudges.observe(e)
      } catch (err) {
        console.error(`[compact] ${e.sessionId?.slice(0, 8) ?? '?'}: ${errorMessage(err)}`)
      }
    },
    selfCompaction,
    contextNudges,
    modelWindows,
    contextMeter: new ContextMeter(),
  }
}
