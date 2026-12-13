import type { NormalizedEvent } from '@cc/protocol'
import type { AppCaller, AppRef } from './external/runtime.js'

type AppChanged = Extract<NormalizedEvent, { type: 'external_app_state_changed' }>

export const APP_CHANGE_WINDOW_MS = 250

export function broadcastAppChanges(send: (e: AppChanged) => void, windowMs = APP_CHANGE_WINDOW_MS) {
  const pending = new Map<string, { ref: AppRef; cause: AppCaller | null; timer: NodeJS.Timeout }>()
  return {
    emit(ref: AppRef, cause: AppCaller | null = null): void {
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

type AppRunsChanged = Extract<NormalizedEvent, { type: 'external_app_runs_changed' }>

export function broadcastAppRuns(send: (e: AppRunsChanged) => void, windowMs = APP_CHANGE_WINDOW_MS) {
  const pending = new Map<string, NodeJS.Timeout>()
  return {
    emit(ref: AppRef): void {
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

const sameCause = (a: AppCaller | null, b: AppCaller | null): boolean => a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b)
