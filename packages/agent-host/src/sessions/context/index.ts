import { autoCompactOf, errorMessage } from '@cc/protocol'
import { autoCompactPlan, ModelWindows } from './auto-compact.js'
import { ContextMeter } from './context-meter.js'
import { ContextNudges } from './context-nudges.js'
import { SelfCompaction } from './self-compaction.js'
import { settingThenKeep } from './then-keep.js'
import { hookSession, hookText, withHookText } from '../hooks.js'
import type { ContextDeps, SessionContext } from './port.js'

export type { AutoCompactPlan, CompactOutcome, CompactTexts, ContextDeps, SessionContext } from './port.js'
export { DECLARATIONS } from './rpc.js'

export function wire(deps: ContextDeps): SessionContext {
  const { host, own, modules, texts, hook } = deps
  const { settings } = host.store
  const mail = () => modules().mail.view
  const setting = () => autoCompactOf(modules().preferences.store.uiPreferences())
  const session = (id: string) => host.meta.get(id)
  const notice = (id: string, text: string, label: string) =>
    own().events.onEvent({ type: 'notice', sessionId: id, level: 'info', from: 'Centralu', label, audience: 'centralu', text })
  const nudgeNow = (id: string, text: string) => host.handles.get(id)?.nudge?.(text) ?? false
  const nudge = (id: string, text: string, stands = () => true) => own().restartPolicy.deferredRestarts.get(id)?.then(() => stands() && nudgeNow(id, text)) ?? nudgeNow(id, text)
  const modelWindows = new ModelWindows(settings)
  const window = (m: Parameters<ModelWindows['of']>[0]) => modelWindows.of(m)
  const askCompact = (id: string, phase: 'filling' | 'done', percent: number | null) => {
    const m = session(id)
    return (m && hook('compact', hookSession(m), { phase, percent })) ?? null
  }
  const percentNow = (id: string): number | null => {
    const m = session(id)
    const size = m && window(m)
    const used = m?.context ? selfCompaction.reading(id, m) : null
    return used !== null && size ? Math.round((used / size) * 100) : null
  }
  const nudgeFilling = (id: string, text: string, percent: number, stands: () => boolean) =>
    askCompact(id, 'filling', percent)?.then((a) => stands() && nudge(id, withHookText(text, hookText(a.parts)), stands)) ?? nudge(id, text, stands)
  const selfCompaction = new SelfCompaction({
    sessions: host.listSessions,
    session,
    idle: (id) => own().processes.sessionIdle(id),
    running: host.isLive,
    ready: (id) => mail().takesTurn(id),
    command: (id, tool, focus) => {
      const h = host.handles.get(id)
      if (h?.compactCommand) return h.compactCommand(focus)
      return host.adapters.get(tool)?.compactCommand?.(focus) ?? '/compact'
    },
    send: (id, text) => own().events.sendCompact(id, text),
    sendThen: (id, text, line, label, stands, compacted) => {
      const deliver = (whole: string) =>
        own().events.deliverMail(id, { text: whole, quiet: false, line, label, audience: 'centralu' }, { leaving: () => own().tenure.disposing, atRest: () => stands() && mail().takesTurn(id) })
      const asking = compacted ? askCompact(id, 'done', percentNow(id)) : null
      return asking ? asking.then((a) => deliver(withHookText(text, hookText(a.parts)))) : deliver(text)
    },
    queued: (id) => {
      const held = host.handles.get(id)?.queuedInputs?.()
      const waiting = mail().hooks.peek()?.waiting?.(id) ?? false
      return waiting || (held === undefined ? null : held > 0)
    },
    dropped: (id) => own().restartPolicy.applyDeferredRestart(id),
    warnCycles: (id, count) => mail().hooks.peek()?.compactCycles?.(id, count),
    nudge: (id, text) => nudge(id, text),
    addedAfter: (id) => askCompact(id, 'done', null)?.then((a) => hookText(a.parts)) ?? null,
    notice,
    texts,
    window,
    setting,
    keep: settingThenKeep(settings),
  })
  const contextNudges = new ContextNudges({ session, hasCompactTool: (id) => mail().canReadMail(id), texts, window, setting, floor: (id) => selfCompaction.floor(id), nudge: nudgeFilling, notice })
  const plan: SessionContext['autoCompactPlan'] = (m) => ({ ...autoCompactPlan(setting(), modelWindows, m), taken: host.adapters.get(m.tool)?.takesCompactPoint === true })
  return {
    compact: (sessionId, focus, then) => selfCompaction.request(sessionId, focus, then),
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
    modelWindows,
    contextMeter: new ContextMeter(),
  }
}
