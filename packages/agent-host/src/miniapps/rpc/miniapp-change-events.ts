import type { NormalizedEvent } from '@cc/protocol'
import type { MiniappCaller, MiniappRef } from '../runtime/runtime.js'

type MiniappChanged = Extract<NormalizedEvent, { type: 'external_app_state_changed' }>

export const MINIAPP_CHANGE_WINDOW_MS = 250

export function broadcastMiniappChanges(send: (e: MiniappChanged) => void, windowMs = MINIAPP_CHANGE_WINDOW_MS) {
  const pending = new Map<string, { ref: MiniappRef; cause: MiniappCaller | null; timer: NodeJS.Timeout }>()
  return {
    emit(ref: MiniappRef, cause: MiniappCaller | null = null): void {
      const key = JSON.stringify([ref.projectId, ref.appId])
      const open = pending.get(key)
      if (open) {
        if (!sameCause(open.cause, cause)) open.cause = null
        return
      }
      const timer = setTimeout(() => {
        const w = pending.get(key)
        pending.delete(key)
        if (w) send({ type: 'external_app_state_changed', appId: w.ref.appId, projectId: w.ref.projectId, ...(w.cause ? { cause: w.cause } : {}) })
      }, windowMs)
      timer.unref()
      pending.set(key, { ref, cause, timer })
    },
    dispose(): void {
      for (const w of pending.values()) clearTimeout(w.timer)
      pending.clear()
    },
  }
}

type MiniappRunsChanged = Extract<NormalizedEvent, { type: 'external_app_runs_changed' }>

export function broadcastMiniappRuns(send: (e: MiniappRunsChanged) => void, windowMs = MINIAPP_CHANGE_WINDOW_MS) {
  const pending = new Map<string, NodeJS.Timeout>()
  return {
    emit(ref: MiniappRef): void {
      const key = JSON.stringify([ref.projectId, ref.appId])
      if (pending.has(key)) return
      const timer = setTimeout(() => {
        pending.delete(key)
        send({ type: 'external_app_runs_changed', appId: ref.appId, projectId: ref.projectId })
      }, windowMs)
      timer.unref()
      pending.set(key, timer)
    },
    dispose(): void {
      for (const t of pending.values()) clearTimeout(t)
      pending.clear()
    },
  }
}

const sameCause = (a: MiniappCaller | null, b: MiniappCaller | null): boolean => a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b)
