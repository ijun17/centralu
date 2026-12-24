import { APP_ARRIVAL_ID_PREFIX, doneMeans, isAppArrivalId } from '@cc/core'
import { NEW_SESSION_PRESET, errorMessage, usableDefaults } from '@cc/protocol/client'
import { markRead as markReadPure, rename as renamePure, type SessionSummary } from '@cc/core'
import type { AppState, StoreGet, StoreSet } from '../state.js'
import { ifSessionStill, inOrder, omitKey, stillInOrder } from '../patch.js'
import { writingProject } from '../projects.js'
import { shownFirst, type Field } from '../shownFirst.js'
import { replayPendingEvents, sessionFromInfo } from '../sessionList.js'
import { bumpChatKeysAbove, messagesToChat, nextChatKey, type ChatItem } from '../transcript.js'

const archivedToast = (name: string) => `Archived ${name} · Settings → Archive keeps it`

function withOpeningPrompt(
  chat: Record<string, ChatItem[]>,
  id: string,
  text: string,
): Record<string, ChatItem[]> {
  const have = chat[id] ?? []
  if (have.some((it) => it.kind === 'user' && it.text === text)) return chat
  return {
    ...chat,
    [id]: [...have, { kind: 'user', seq: nextChatKey(), text, pending: true, at: Date.now() }],
  }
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

type LifecycleActions = Pick<
  AppState,
  | 'openNewSession'
  | 'startSessionNow'
  | 'createSession'
  | 'deleteSession'
  | 'archiveSession'
  | 'rename'
  | 'setStarred'
  | 'markRead'
  | 'markDone'
  | 'stopContinue'
  | 'markOpened'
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
      ...(prop ? { worktreeProposals: queue.filter((_, i) => i !== at) } : {}),
    })
  },

  async startSessionNow(projectId) {
    const project = get().projects[projectId]
    const platform = get().platform
    if (!project || !platform || get().startingSessions[projectId] !== undefined) return
    let tool = project.defaultTool ?? get().tools[0]?.name ?? ''
    const had = Object.values(get().sessions).flatMap((x) => (x.projectId === projectId ? [x.id] : []))
    const starting = (t: string | null) =>
      set((s) => ({ startingSessions: t === null ? omitKey(s.startingSessions, projectId) : { ...s.startingSessions, [projectId]: { tool: t, had } } }))
    starting(tool)
    try {
      const found = await platform.agents.detect({ machine: project.machine ?? null }).catch(() => [])
      const usable = (t: string) => {
        const d = found.find((x) => x.name === t)
        return d?.installed === true && d.loggedIn
      }
      if (found.length > 0 && !usable(tool)) {
        const other = found.find((x) => x.installed && x.loggedIn)?.name
        if (!other) return get().openNewSession(projectId)
        tool = other
        starting(tool)
      }
      const created = await get().createSession(projectId, { tool })
      get().askComposerFocus(created.id)
    } catch (e) {
      get().openNewSession(projectId)
      get().setToast(`Could not start a session: ${errorMessage(e)}`)
    } finally {
      starting(null)
    }
  },

  async createSession(projectId, opts) {
    const platform = get().platform!
    const project = get().projects[projectId]!
    const tool = opts?.tool ?? project.defaultTool ?? get().tools[0]?.name ?? ''
    const remembered = await usableDefaults(project.defaultModels?.[tool], () => platform.agents.models({ tool, machine: project.machine }))
    const info = await writingProject(
      projectId,
      () => void get().refreshProjects(),
      () =>
        platform.agents.createSession({
          projectId,
          cwd: project.path,
          tool,
          model: opts?.model ?? remembered.model ?? undefined,
          effort: opts?.effort ?? remembered.effort ?? undefined,
          verbosity: opts?.verbosity,
          serviceTier: opts?.serviceTier,
          permissionPreset: opts?.permissionPreset ?? NEW_SESSION_PRESET,
          initialPrompt: opts?.initialPrompt,
          handoff: opts?.handoff,
          resumeExternalId: opts?.resumeExternalId,
          importHistory: opts?.importHistory,
          worktree: opts?.worktree,
          worktreeBranch: opts?.worktreeBranch,
          worktreeBase: opts?.worktreeBase,
        }),
    )
    set((s) => ({
      sessions: { ...s.sessions, [info.id]: sessionFromInfo(info, s.sessions[info.id]) },
      projects:
        opts?.tool && s.projects[projectId]
          ? { ...s.projects, [projectId]: { ...s.projects[projectId], defaultTool: opts.tool } }
          : s.projects,
      chat: opts?.initialPrompt ? withOpeningPrompt(s.chat, info.id, opts.initialPrompt) : s.chat,
    }))
    get().focusSession(info.id)

    if (opts?.importHistory && opts.resumeExternalId) {
      const msgs = await platform.messages.load({ sessionId: info.id })
      if (msgs.length > 0) {
        const restored = messagesToChat(msgs)
        bumpChatKeysAbove(restored)
        set((s) => ({ chat: { ...s.chat, [info.id]: restored } }))
      }
    }

    replayPendingEvents(get)
    return info
  },

  async deleteSession(sessionId, deleteWorktree, deleteExternal) {
    const platform = get().platform
    if (!platform) return
    const name = get().sessions[sessionId]?.name ?? 'Session'
    try {
      await platform.agents.deleteSession({ sessionId, deleteWorktree, deleteExternal })
      set({ toast: archivedToast(name) })
    } catch (e) {
      set({ toast: `Could not delete: ${errorMessage(e)}` })
    }
  },

  async archiveSession(sessionId, deleteWorktree, deleteExternal) {
    const platform = get().platform
    const s = get().sessions[sessionId]
    if (!platform || !s) return null
    try {
      if (deleteWorktree) return (await platform.agents.archiveLosses({ sessionId })).asks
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

  async markRead(sessionId) {
    if (isAppArrivalId(sessionId)) return get().dismissAppArrival(sessionId.slice(APP_ARRIVAL_ID_PREFIX.length))
    const s = get().sessions[sessionId]
    const platform = get().platform
    if (!s || !platform || s.lastReadSeq >= s.lastSeq) return
    const field = sessionField(set, get, sessionId, 'lastReadSeq', (x) => x.lastReadSeq, (x, v) => ({ ...x, lastReadSeq: v }), 0)
    await shownFirst(field, s.lastSeq, () => platform.sessions.markRead({ sessionId, seq: s.lastSeq })).catch((e: unknown) =>
      set({ toast: `Could not mark as read: ${errorMessage(e)}` }),
    )
  },

  async stopContinue(sessionId) {
    const platform = get().platform
    if (!platform) return
    await platform.sessions.stopContinue({ sessionId }).catch((e: unknown) => set({ toast: `Could not stop the continue: ${errorMessage(e)}` }))
  },

  async markDone(sessionId) {
    const s = get().sessions[sessionId]
    const platform = get().platform
    if (!s || !platform || doneMeans(s) !== 'clearError') return get().markRead(sessionId)
    let result: { cleared: boolean; newer: boolean }
    try {
      result = await platform.sessions.clearError({ sessionId, seq: s.lastSeq })
    } catch (e) {
      set({ toast: `Could not clear the error: ${errorMessage(e)}` })
      return
    }
    set(ifSessionStill(sessionId, (st, cur) => ({ sessions: { ...st.sessions, [sessionId]: markReadPure(cur, s.lastSeq) } })))
    if (result.newer) set({ toast: 'A newer error arrived. It stays marked' })
  },

  async markOpened(sessionId) {
    const s = get().sessions[sessionId]
    if (!s?.appId) return
    try {
      await get().platform!.sessions.markRead({ sessionId, seq: s.lastReadSeq })
    } catch {}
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
