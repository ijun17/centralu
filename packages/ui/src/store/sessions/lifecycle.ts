import { APP_ARRIVAL_ID_PREFIX, isAppArrivalId } from '@cc/core'
import { AUTO_FOR_OLDER_BUILDS, errorMessage, stopSeen, usableDefaults, type RpcResult, type StopMark } from '@cc/protocol/client'
import { rename as renamePure, type SessionSummary } from '@cc/core'
import { unsettled } from '../settledHere.js'
import type { AppState, StoreGet, StoreSet } from '../state.js'
import { ifSessionStill, inOrder, omitKey, stillInOrder } from '../patch.js'
import { usableChoice } from '../usableChoice.js'
import { machineNameOf } from '../names.js'
import { writingProject } from '../projects.js'
import { shownFirst, type Field } from '../shownFirst.js'
import { replayPendingEvents, sessionFromInfo } from '../sessionList.js'

const archivedToast = (name: string) => `Archived ${name} · Settings → Archive keeps it`

function worktreeToast(name: string, end: RpcResult<'agents.deleteSession'>, machine: string): string {
  if (end.folder === 'deleted') return `Archived ${name} and deleted its worktree.`
  if (end.folder === 'stayed') return `Archived ${name}, but its worktree stayed: ${end.reason ?? 'it could not be deleted'}.`
  return `Archived ${name}. Its worktree goes when you delete the session for good: ${machine} runs an older Centralu.`
}

function sessionField<V>(set: StoreSet, get: StoreGet, sessionId: string, name: string, read: (s: SessionSummary) => V, put: (s: SessionSummary, v: V) => SessionSummary, gone: V): Field<V> {
  return {
    key: `session:${sessionId}:${name}`,
    read: () => {
      const s = get().sessions[sessionId]
      return s ? read(s) : gone
    },
    write: (v) => set(ifSessionStill(sessionId, (st, cur) => ({ sessions: { ...st.sessions, [sessionId]: put(cur, v) } }))),
  }
}

const markOf = (s: SessionSummary): StopMark => ({ seq: s.lastSeq, at: s.interruption?.at })

const showSeen = (sessionId: string, mark: StopMark) =>
  ifSessionStill(sessionId, (st, cur) => {
    const interruption = stopSeen(cur, mark)
    return interruption ? { sessions: { ...st.sessions, [sessionId]: { ...cur, interruption } } } : {}
  })

type LifecycleActions = Pick<
  AppState,
  | 'openNewSession'
  | 'startSessionNow'
  | 'createSession'
  | 'deleteSession'
  | 'archiveSession'
  | 'rename'
  | 'setStarred'
  | 'markSeen'
  | 'markDone'
  | 'stopContinue'
  | 'reorderSessions'
>

export const lifecycleActions = (set: StoreSet, get: StoreGet): LifecycleActions => ({
  openNewSession(projectId, opts) {
    const queue = get().worktreeProposals
    const at = projectId !== null ? queue.findIndex((p) => p.projectId === projectId) : -1
    const prop = at >= 0 ? queue[at] : undefined
    set({
      newSessionFor: projectId,
      newSessionWorktree: (opts?.worktree ?? false) || !!prop,
      newSessionBranch: prop?.branch ?? '',
      newSessionDraft: opts?.draft ?? '',
      ...(prop ? { worktreeProposals: queue.filter((_, i) => i !== at) } : {}),
    })
  },

  async startSessionNow(projectId, text = '') {
    const project = get().projects[projectId]
    const platform = get().platform
    if (!project || !platform || get().startingSessions[projectId] !== undefined) return
    const had = Object.values(get().sessions).flatMap((x) => (x.projectId === projectId ? [x.id] : []))
    const starting = (t: string | null) =>
      set((s) => ({ startingSessions: t === null ? omitKey(s.startingSessions, projectId) : { ...s.startingSessions, [projectId]: { tool: t, had } } }))
    starting(project.defaultTool ?? '')
    try {
      const found = await platform.agents.detect({ tool: project.defaultTool ?? undefined, machine: project.machine ?? null }).catch(() => null)
      const tool = found ? usableChoice(found, project.defaultTool) : project.defaultTool
      if (!tool || tool !== (project.defaultTool ?? tool)) return get().openNewSession(projectId, { draft: text })
      starting(tool)
      const created = await get().createSession(projectId, { tool })
      get().askComposerFocus(created.id)
      if (text.trim()) await get().send(created.id, text)
    } catch (e) {
      get().openNewSession(projectId, { draft: text })
      get().setToast(`Could not start a session: ${errorMessage(e)}`)
    } finally {
      starting(null)
    }
  },

  async createSession(projectId, opts) {
    const platform = get().platform!
    const project = get().projects[projectId]!
    const { tool } = opts
    const remembered = await usableDefaults(project.defaultModels?.[tool], () => platform.agents.models({ tool, machine: project.machine }))
    const info = await writingProject(
      projectId,
      () => void get().refreshProjects(),
      () =>
        platform.agents.createSession({
          projectId,
          cwd: project.path,
          tool,
          model: remembered.model ?? undefined,
          effort: remembered.effort ?? undefined,
          ...AUTO_FOR_OLDER_BUILDS,
          resumeExternalId: opts.resumeExternalId,
          importHistory: opts.importHistory,
          worktree: opts.worktree,
          worktreeBranch: opts.worktreeBranch,
          worktreeBase: opts.worktreeBase,
        }),
    )
    set((s) => ({
      sessions: { ...s.sessions, [info.id]: sessionFromInfo(info, s.sessions[info.id]) },
      projects:
        s.projects[projectId]
          ? { ...s.projects, [projectId]: { ...s.projects[projectId], defaultTool: tool } }
          : s.projects,
    }))
    get().focusSession(info.id)

    replayPendingEvents(get)
    return info
  },

  async deleteSession(sessionId, worktree, deleteExternal) {
    const platform = get().platform
    if (!platform) return
    const s = get().sessions[sessionId]
    const name = s?.name ?? 'Session'
    try {
      const end = await platform.agents.deleteSession({ sessionId, worktree, deleteWorktree: worktree !== 'keep', deleteExternal })
      set({ toast: worktree !== 'keep' ? worktreeToast(name, end, machineNameOf(get().machines, s?.machine ?? '')) : archivedToast(name) })
    } catch (e) {
      set({ toast: `Could not delete: ${errorMessage(e)}` })
    }
  },

  async archiveSession(sessionId, worktree, deleteExternal) {
    const platform = get().platform
    const s = get().sessions[sessionId]
    if (!platform || !s) return null
    try {
      if (worktree !== 'keep') return (await platform.agents.archiveLosses({ sessionId })).asks
      const r = await platform.agents.archiveIfAtRest({ sessionId, deleteExternal })
      if (r.archived) {
        set({ toast: archivedToast(s.name) })
        return null
      }
      if (r.asks.length > 0) return r.asks
    } catch (e) {
      set({ toast: `Could not archive: ${errorMessage(e)}` })
      return null
    }
    return []
  },

  async rename(sessionId, name) {
    const next = name.trim()
    if (!next) {
      set({ toast: 'Session name cannot be empty' })
      return
    }
    const platform = get().platform
    if (!platform) return
    const field = sessionField(set, get, sessionId, 'name', (s) => s.name, renamePure, '')
    await shownFirst(field, next, () => platform.sessions.rename({ sessionId, name: next })).catch((e: unknown) => set({ toast: `Could not rename: ${errorMessage(e)}` }))
  },

  async setStarred(sessionId, starred) {
    const platform = get().platform
    if (!platform) return
    const field = sessionField(set, get, sessionId, 'starred', (s) => s.starred, (s, v) => ({ ...s, starred: v }), false)
    await shownFirst(field, starred, () => platform.sessions.setStarred({ sessionId, starred })).catch((e: unknown) =>
      set({ toast: `Could not ${starred ? 'star' : 'unstar'} it: ${errorMessage(e)}` }),
    )
  },

  async markSeen(sessionId) {
    const s = get().sessions[sessionId]
    const platform = get().platform
    if (!s || !platform) return
    const mark = markOf(s)
    set(showSeen(sessionId, mark))
    await platform.sessions.markRead({ sessionId, ...mark }).catch((e: unknown) => set({ toast: `Could not save that you saw it, so it may come back to the Inbox: ${errorMessage(e)}` }))
  },

  async stopContinue(sessionId) {
    const platform = get().platform
    if (!platform) return
    await platform.sessions.stopContinue({ sessionId }).catch((e: unknown) => set({ toast: `Could not stop the continue: ${errorMessage(e)}` }))
  },

  async markDone(sessionId) {
    set({ settledHere: { id: sessionId } })
    if (isAppArrivalId(sessionId)) return get().dismissAppArrival(sessionId.slice(APP_ARRIVAL_ID_PREFIX.length))
    const s = get().sessions[sessionId]
    const platform = get().platform
    if (!s || !platform) return
    const mark = markOf(s)
    let result: { cleared: boolean; newer: boolean }
    try {
      result = await platform.sessions.clearError({ sessionId, ...mark })
    } catch (e) {
      set((st) => ({ ...unsettled(st, sessionId), toast: `Could not mark it done: ${errorMessage(e)}` }))
      return
    }
    set(showSeen(sessionId, mark))
    if (result.newer) set((st) => ({ ...unsettled(st, sessionId), toast: 'A newer error arrived. It stays marked' }))
  },

  async reorderSessions(projectId, orderedIds) {
    const platform = get().platform
    if (!platform) return
    const before = get().sessions
    const mine = new Set(orderedIds)
    const reordered: typeof before = {}
    for (const [id, s] of Object.entries(before)) {
      if (!mine.has(id)) reordered[id] = s
    }
    for (const id of orderedIds) if (before[id]) reordered[id] = before[id]!
    set({ sessions: reordered })
    try {
      await platform.sessions.reorder({ projectId, orderedIds })
    } catch (e) {
      set((st) => ({
        ...(stillInOrder(st.sessions, orderedIds)
          ? { sessions: inOrder(st.sessions, Object.keys(before)) }
          : {}),
        toast: `Could not save order: ${errorMessage(e)}`,
      }))
    }
  },
})
