import { errorMessage, SUBAGENT_STEPS_PAGE } from '@cc/protocol/client'
import type { AppState, StoreGet, StoreSet } from './state.js'
import { SUBAGENT_STEPS_UNREAD, mergeBySeq, putSubagentSteps } from './historyPages.js'
import { formatCount } from '../app/format.js'

export type SubagentStepsActions = Pick<AppState, 'toggleSubagentSteps' | 'loadMoreSubagentSteps' | 'trashSubagentSteps' | 'restoreSubagentSteps'>

export const subagentStepsActions = (set: StoreSet, get: StoreGet): SubagentStepsActions => ({
  toggleSubagentSteps(sessionId, callId) {
    const cur = get().subagentSteps[sessionId]?.[callId]
    const open = !cur?.open
    set((s) => putSubagentSteps(s.subagentSteps, sessionId, callId, { ...(cur ?? SUBAGENT_STEPS_UNREAD), open }))
    if (open && (!cur || cur.error)) void get().loadMoreSubagentSteps(sessionId, callId)
  },

  async loadMoreSubagentSteps(sessionId, callId) {
    const platform = get().platform
    const cur = get().subagentSteps[sessionId]?.[callId]
    if (!platform || !cur || cur.loading) return
    const after = cur.rows.at(-1)?.seq ?? 0
    set((s) => putSubagentSteps(s.subagentSteps, sessionId, callId, { ...cur, loading: true, error: null }))
    try {
      const [page, trashed] = await Promise.all([
        platform.messages.subagent({ sessionId, parentCallId: callId, afterSeq: after, limit: SUBAGENT_STEPS_PAGE }),
        after === 0 ? platform.messages.subagentTrashed({ sessionId, parentCallId: callId }).then((r) => r.steps, () => cur.trashed) : cur.trashed,
      ])
      set((s) => {
        const now = s.subagentSteps[sessionId]?.[callId] ?? cur
        const rows = mergeBySeq(now.rows, page)
        return putSubagentSteps(s.subagentSteps, sessionId, callId, {
          ...now,
          rows,
          more: page.length >= SUBAGENT_STEPS_PAGE,
          loading: false,
          ...(trashed === undefined ? {} : { trashed }),
        })
      })
    } catch (e) {
      set((s) =>
        putSubagentSteps(s.subagentSteps, sessionId, callId, {
          ...(s.subagentSteps[sessionId]?.[callId] ?? cur),
          loading: false,
          error: errorMessage(e),
        }),
      )
    }
  },

  async trashSubagentSteps(sessionId) {
    const platform = get().platform
    if (!platform) return 'Not connected'
    try {
      const { steps } = await platform.subagents.trash({ sessionId })
      rereadSubagentSteps(sessionId, set, get)
      const name = get().sessions[sessionId]?.name ?? 'the session'
      set({
        toast: `Moved ${formatCount(steps)} subagent ${steps === 1 ? 'step' : 'steps'} of ${name} to the session archive`,
        toastAction: {
          label: 'Undo',
          run: () => {
            void get()
              .restoreSubagentSteps(sessionId)
              .then((error) => {
                if (error) set({ toast: `Could not undo: ${error}` })
              })
          },
        },
      })
      return null
    } catch (e) {
      return errorMessage(e)
    }
  },

  async restoreSubagentSteps(sessionId) {
    const platform = get().platform
    if (!platform) return 'Not connected'
    try {
      await platform.trash.restoreSubagentSteps({ sessionId })
      rereadSubagentSteps(sessionId, set, get)
      return null
    } catch (e) {
      return errorMessage(e)
    }
  },
})

function rereadSubagentSteps(sessionId: string, set: StoreSet, get: StoreGet): void {
  const cards = get().subagentSteps[sessionId]
  if (!cards) return
  const open = Object.entries(cards).filter(([, c]) => c.open)
  set((s) => ({
    subagentSteps: { ...s.subagentSteps, [sessionId]: Object.fromEntries(open.map(([callId]) => [callId, { ...SUBAGENT_STEPS_UNREAD, open: true }])) },
  }))
  for (const [callId] of open) void get().loadMoreSubagentSteps(sessionId, callId)
}
