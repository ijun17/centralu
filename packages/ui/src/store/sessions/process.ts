import { errorMessage } from '@cc/protocol/client'
import { isAway } from '@cc/core'
import type { AppState, StoreGet, StoreSet } from '../state.js'
import { ifSessionStill, omitKey } from '../patch.js'
import { trackWorkingSince } from '../sessionList.js'

type ProcessActions = Pick<
  AppState,
  | 'resumeSession'
  | 'wake'
  | 'restartSession'
  | 'interrupt'
  | 'stopBackgroundTask'
  | 'clearBackgroundTasks'
  | 'switchTool'
  | 'updateSessionSettings'
>

async function withResuming(set: StoreSet, sessionId: string, run: () => Promise<void>): Promise<void> {
  set((st) => ({ resuming: { ...st.resuming, [sessionId]: true } }))
  try {
    await run()
  } finally {
    set((st) => ({ resuming: omitKey(st.resuming, sessionId) }))
  }
}

const picks = new Map<string, number>()

export const processActions = (set: StoreSet, get: StoreGet): ProcessActions => ({
  async resumeSession(sessionId) {
    const platform = get().platform
    if (!platform) return false
    try {
      const res = await platform.agents.resumeSession(sessionId)
      set(
        ifSessionStill(sessionId, (s, cur) => ({
          sessions: { ...s.sessions, [sessionId]: { ...cur, live: res.resumed } },
          toast: res.resumed ? null : `Could not resume: ${res.reason ?? 'unknown reason'}`,
        })),
      )
      return res.resumed
    } catch (err) {
      set({ toast: `Could not resume: ${errorMessage(err)}` })
      return false
    }
  },

  async wake(sessionId) {
    const s = get()
    const session = s.sessions[sessionId]
    const platform = s.platform
    if (!platform || !session || session.live || s.resuming[sessionId]) return
    if (isAway(session, s.machines)) return

    await withResuming(set, sessionId, async () => {
      try {
        const res = await platform.agents.resumeSession(sessionId)
        set(
          ifSessionStill(sessionId, (st, cur) => ({
            sessions: { ...st.sessions, [sessionId]: { ...cur, live: res.resumed } },
            wakeError: res.resumed
              ? omitKey(st.wakeError, sessionId)
              : { ...st.wakeError, [sessionId]: { reason: res.reason ?? 'unknown reason' } },
            wakeLocked:
              res.resumed || !res.lockedElsewhere
                ? omitKey(st.wakeLocked, sessionId)
                : { ...st.wakeLocked, [sessionId]: true },
          })),
        )
      } catch (e) {
        set(
          ifSessionStill(sessionId, (st) => ({
            wakeError: { ...st.wakeError, [sessionId]: { reason: errorMessage(e) } },
            wakeLocked: omitKey(st.wakeLocked, sessionId),
          })),
        )
      }
    })
  },

  async restartSession(sessionId) {
    const platform = get().platform
    if (!platform || get().resuming[sessionId]) return false
    set((s) => {
      const sessions = { ...s.sessions, [sessionId]: { ...s.sessions[sessionId]!, state: 'idle' as const } }
      return {
        sessions,
        workingSince: trackWorkingSince(s.workingSince, sessions, Date.now()),
        resuming: { ...s.resuming, [sessionId]: true },
      }
    })
    try {
      const r = await platform.agents.restartSession(sessionId)
      set(
        ifSessionStill(sessionId, (s, cur) => ({
          sessions: { ...s.sessions, [sessionId]: { ...cur, live: r.resumed } },
          wakeError: r.resumed
            ? omitKey(s.wakeError, sessionId)
            : { ...s.wakeError, [sessionId]: { reason: r.reason ?? '' } },
          toast: r.resumed ? 'Agent restarted' : `Could not restart: ${r.reason ?? ''}`,
        })),
      )
      return r.resumed
    } catch (e) {
      set({ toast: `Could not restart: ${errorMessage(e)}` })
      return false
    } finally {
      set((s) => ({ resuming: omitKey(s.resuming, sessionId) }))
    }
  },

  async interrupt(sessionId) {
    set((s) => ({ stopping: { ...s.stopping, [sessionId]: { turn: s.workingSince[sessionId] } } }))
    try {
      await get().platform!.agents.interrupt(sessionId)
    } catch (err) {
      set((s) => ({ toast: `Could not stop: ${errorMessage(err)}`, stopping: omitKey(s.stopping, sessionId) }))
    }
  },

  async stopBackgroundTask(sessionId, taskId) {
    try {
      await get().platform!.agents.stopBackgroundTask(sessionId, taskId)
    } catch (err) {
      set({ toast: `Could not stop the task: ${errorMessage(err)}` })
    }
  },

  async clearBackgroundTasks(sessionId) {
    try {
      await get().platform!.agents.clearBackgroundTasks(sessionId)
    } catch (err) {
      set({ toast: `Could not clear the list: ${errorMessage(err)}` })
    }
  },

  async switchTool(sessionId, tool) {
    const platform = get().platform
    const before = get().sessions[sessionId]
    if (!platform) return false
    const pick = (picks.get(sessionId) ?? 0) + 1
    picks.set(sessionId, pick)
    const last = () => picks.get(sessionId) === pick
    const shown = { tool, model: null, effort: null, verbosity: null, serviceTier: null }
    set(ifSessionStill(sessionId, (st, cur) => ({ sessions: { ...st.sessions, [sessionId]: { ...cur, ...shown } } })))
    try {
      const info = await platform.agents.switchTool(sessionId, tool)
      if (!last()) return true
      set(ifSessionStill(sessionId, (st, cur) => ({
        sessions: {
          ...st.sessions,
          [sessionId]: {
            ...cur,
            tool: info.tool,
            model: info.model,
            effort: info.effort,
            verbosity: info.verbosity,
            serviceTier: info.serviceTier,
            live: false,
          },
        },
      })))
      return true
    } catch (e) {
      if (before && last()) {
        const { tool: t, model, effort, verbosity, serviceTier } = before
        set(ifSessionStill(sessionId, (st, cur) =>
          cur.tool === tool ? { sessions: { ...st.sessions, [sessionId]: { ...cur, tool: t, model, effort, verbosity, serviceTier } } } : {},
        ))
      }
      set({ toast: `Could not switch the agent: ${errorMessage(e)}` })
      return false
    }
  },

  async updateSessionSettings(sessionId, s) {
    const platform = get().platform
    if (!platform) return
    try {
      const info = await platform.agents.updateSettings(sessionId, s)
      set(ifSessionStill(sessionId, (st, cur) => ({
        sessions: {
          ...st.sessions,
          [sessionId]: {
            ...cur,
            model: info.model,
            effort: info.effort,
            verbosity: info.verbosity,
            serviceTier: info.serviceTier,
            permissionPreset: info.permissionPreset,
            worktree: info.worktree,
          },
        },
      })))
      const changed =
        s.model !== undefined
          ? `Model: ${info.model ?? 'Default'}`
          : s.effort !== undefined
            ? `Effort: ${info.effort ?? 'default'}`
            : s.verbosity !== undefined
              ? `Verbosity: ${info.verbosity ?? 'default'}`
              : s.serviceTier !== undefined
                ? `Speed: ${info.serviceTier ?? 'default'}`
                : `Perms: ${info.permissionPreset}`
      const when =
        info.applied === 'restarted' ? 'agent restarted'
        : info.applied === 'after_turn' ? 'applies when this turn ends'
        : 'from next turn'
      set({ toast: `${changed} (${when})` })
    } catch (e) {
      set({ toast: `Could not change settings: ${errorMessage(e)}` })
    }
  },
})
