import { isAssistantKind } from '@cc/protocol/client'
import { APP_ARRIVAL_ID_PREFIX, appKeyOf, gridSessionIds, isAppArrivalId, isProposalId, nextWaitingSession } from '@cc/core'
import type { AppState, StoreGet, StoreSet } from '../state.js'
import { foldGroupsHiding } from '../foldGroups.js'
import { sidebarProjectIdOf } from '../names.js'
import { trimWindow, withoutClosedSteps } from '../historyPages.js'
import { omitKey } from '../patch.js'
import { assistantScreen } from '../assistant.js'
import { sessionOnScreen } from '../screens.js'
import { computeInbox, currentWaitingId } from '../inbox.js'

let searchTargetAt = 0

type FocusActions = Pick<
  AppState,
  | 'openSearchHit'
  | 'clearSearchTarget'
  | 'openWaiting'
  | 'openNextWaiting'
  | 'focusSession'
>

export const focusActions = (set: StoreSet, get: StoreGet): FocusActions => ({
  openSearchHit(sessionId, seq) {
    const at = ++searchTargetAt
    set((s) => ({ searchTargets: { ...s.searchTargets, [sessionId]: { seq, at } } }))
    get().focusSession(sessionId, { targetSeq: seq })
  },

  clearSearchTarget(sessionId, at) {
    set((s) => {
      if (s.searchTargets[sessionId]?.at !== at) return {}
      return { searchTargets: omitKey(s.searchTargets, sessionId) }
    })
  },

  openWaiting(id, opts) {
    if (isProposalId(id)) void get().openAssistant()
    else if (isAppArrivalId(id)) {
      const key = id.slice(APP_ARRIVAL_ID_PREFIX.length)
      const arrival = get().appArrivals.find((a) => a.key === key)
      if (arrival) get().openApp(arrival.projectId, arrival.appId)
      get().dismissAppArrival(key)
    } else get().focusSession(id, { ...opts, toReply: true })
  },

  openNextWaiting() {
    const next = nextWaitingSession(computeInbox(get()), currentWaitingId(get()))
    if (next) get().openWaiting(next)
  },

  focusSession(id, opts) {
    const prev = get().focusedSessionId
    const projectId = id ? get().sessions[id]?.projectId : undefined
    const onGrid = !!id && !!opts?.preferGrid && gridSessionIds(get().gridPanels).includes(id)
    const assistant = !!id && (id === get().assistantId || isAssistantKind(get().sessions[id]?.kind))
    const picked = id ? get().sessions[id] : undefined
    const rowProject = picked?.projectId ? sidebarProjectIdOf(get().projects, picked.projectId) : null
    const reveal =
      opts?.reveal !== false && !!rowProject && get().foldedProjects.includes(rowProject)
    if (picked && opts?.reveal !== false) {
      const listed = new Set(get().externalApps.map((a) => appKeyOf(a.projectId, a.appId, a.machine)))
      const hiding = foldGroupsHiding(picked, get().sessions, (x) => appKeyOf(x.projectId, x.appId!, x.machine), listed, (p) =>
        sidebarProjectIdOf(get().projects, p),
      )
      const folded = get().prefs.foldedGroups
      if (hiding.some((k) => folded.includes(k))) get().setGroupsFolded(hiding, false)
    }
    const asked = get().composerFocusFor
    const replyAsk = onGrid && opts?.toReply ? { composerFocusFor: id } : asked !== null && asked !== id ? { composerFocusFor: null } : {}
    set({
      focusedSessionId: id,
      overlay: null,
      ...replyAsk,
      ...(reveal ? { foldedProjects: get().foldedProjects.filter((p) => p !== rowProject) } : {}),
      ...(id && assistant && !onGrid && !picked?.machine ? assistantScreen(id) : {}),
      ...(id
        ? {
            view: onGrid ? ('grid' as const) : assistant ? ('assistant' as const) : ('focus' as const),
          }
        : {}),
      ...(projectId ? { focusedProjectId: projectId } : {}),
    })
    get().saveWorkspace()

    if (prev && prev !== id && !sessionOnScreen(get(), prev)) {
      const items = get().chat[prev]
      const trimmed = items && trimWindow(items)
      if (trimmed) {
        set((s) => ({
          chat: { ...s.chat, [prev]: trimmed.items },
          history: {
            ...s.history,
            [prev]: { oldestSeq: trimmed.oldestSeq, more: trimmed.oldestSeq > 1, loading: false },
          },
          subagentSteps: withoutClosedSteps(s.subagentSteps, prev),
        }))
      }
    }

    if (!id) return
    void get().markRead(id)
    const cur = get()
    if (opts?.targetSeq !== undefined) {
      const targetSeq = opts.targetSeq
      set((s) => ({ history: { ...s.history, [id]: { oldestSeq: targetSeq, more: false, loading: true } } }))
      void get().loadHistoryAt(id, targetSeq)
    } else if (!cur.history[id]) void get().loadHistory(id)
  },
})
