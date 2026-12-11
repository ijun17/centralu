import { APP_ARRIVAL_ID_PREFIX, isAppArrivalId } from '@cc/core'
import { NEW_SESSION_PRESET, errorMessage, usableDefaults } from '@cc/protocol/client'
import { markRead as markReadPure, rename as renamePure, type SessionSummary } from '@cc/core'
import type { AppState, StoreGet, StoreSet } from '../state.js'
import { ifSessionStill, inOrder, omitKey, stillInOrder } from '../patch.js'
import { writingProject } from '../projects.js'
import { shownFirst, type Field } from '../shownFirst.js'
import { replayPendingEvents, sessionFromInfo } from '../sessionList.js'
import { bumpChatKeysAbove, messagesToChat, nextChatKey, type ChatItem } from '../transcript.js'

/** Where an archived session went; the toast has no action, as nothing brings a session back */
const archivedToast = (name: string) => `Archived ${name} · Settings → Archive keeps it`

/**
 * Never overwrites (#172): the host broadcasts `session_created`, `handoff` and `user_message` before the response, so
 * they are drawn already, and an overwrite would draw the prompt twice.
 */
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

/** A session's field as `shownFirst` writes it: absent once the session is gone, when nothing is written */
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
    // A suggestion (#69) is consumed when any door opens it, or it would leak into the next dialog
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
    // A second click while the first is still starting would make a second session
    if (!project || !platform || get().startingSessions[projectId] !== undefined) return
    let tool = project.defaultTool ?? get().tools[0]?.name ?? ''
    // Shown at once with the remembered tool (#2786): the detect, the models and the create below take up to a second
    const had = Object.values(get().sessions).flatMap((x) => (x.projectId === projectId ? [x.id] : []))
    const starting = (t: string | null) =>
      set((s) => ({ startingSessions: t === null ? omitKey(s.startingSessions, projectId) : { ...s.startingSessions, [projectId]: { tool: t, had } } }))
    starting(tool)
    try {
      // The host checks no login when it creates a session, so the dialog's rule applies here: a tool that cannot run
      // gives way, and with none the dialog says why. Failing to ask is not "unusable".
      const found = await platform.agents.detect(project.machine ?? null).catch(() => [])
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
      // What comes next is the first instruction (#528): the composer takes the keyboard, as it does after the dialog's Start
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
    // Only this tool's memory (#107): one model per project would refill what a tool-switching handoff clears
    // The project's machine (#82): the models are the ones its own CLI offers
    const remembered = await usableDefaults(project.defaultModels?.[tool], () => platform.agents.models(tool, project.machine))
    // The host records the tool as this project's default while it makes the session (#719): a list read must not undo it
    const info = await writingProject(
      projectId,
      () => void get().refreshProjects(),
      () =>
        platform.agents.createSession({
          projectId,
          cwd: project.path,
          tool,
          model: opts?.model ?? remembered.model ?? undefined,
          // Effort follows the memory too (#69)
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
    // Over the row `session_created` may have registered: replacing it would wind `lastSeq` back (#2171)
    set((s) => ({
      sessions: { ...s.sessions, [info.id]: sessionFromInfo(info, s.sessions[info.id]) },
      // The pick becomes the project's default, as the host decides (`personsPick`, #2350); shown at once
      projects:
        opts?.tool && s.projects[projectId]
          ? { ...s.projects, [projectId]: { ...s.projects[projectId], defaultTool: opts.tool } }
          : s.projects,
      // `pending`, so the host's `user_message` for it confirms the row rather than drawing it twice, as in `send()`
      chat: opts?.initialPrompt ? withOpeningPrompt(s.chat, info.id, opts.initialPrompt) : s.chat,
    }))
    // Through `focusSession`, which shows it: onboarding opens the Assistant first (#63)
    get().focusSession(info.id)

    // An imported session already has past conversation piled up on the host — pull it onto the screen
    if (opts?.importHistory && opts.resumeExternalId) {
      const msgs = await platform.agents.loadMessages(info.id)
      if (msgs.length > 0) {
        const restored = messagesToChat(msgs)
        bumpChatKeysAbove(restored)
        set((s) => ({ chat: { ...s.chat, [info.id]: restored } }))
      }
    }

    replayPendingEvents(get)
    return info
  },

  /** The toast says where it went (#204): leaving the sidebar unannounced is the retired hide-a-session again (FR-20) */
  async deleteSession(sessionId, deleteWorktree, deleteExternal) {
    const platform = get().platform
    if (!platform) return
    const name = get().sessions[sessionId]?.name ?? 'Session'
    try {
      await platform.agents.deleteSession(sessionId, deleteWorktree, deleteExternal)
      set({ toast: archivedToast(name) })
    } catch (e) {
      set({ toast: `Could not delete: ${errorMessage(e)}` })
    }
  },

  /**
   * The dialog's Archive before the person has seen the host's losses (#1512, #1589, #1595). Null: done (archived, or
   * failed and said). Lines: not moved, what the archive would lose. No lines: not at rest; the dialog moves it with
   * `deleteSession` if still open. With the worktree deleted the host's at-rest check cannot run (it never removes one),
   * so only the losses are read.
   */
  async archiveSession(sessionId, deleteWorktree, deleteExternal) {
    const platform = get().platform
    const s = get().sessions[sessionId]
    if (!platform || !s) return null
    try {
      if (deleteWorktree) return await platform.agents.archiveLosses(sessionId)
      const r = await platform.agents.archiveIfAtRest(sessionId, deleteExternal)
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
    await shownFirst(field, next, () => platform.agents.rename(sessionId, next)).catch((e: unknown) => set({ toast: `Could not rename: ${errorMessage(e)}` }))
  },

  /** As `rename`; the host's session_starred tells the other windows */
  async setStarred(sessionId, starred) {
    const platform = get().platform
    if (!platform) return
    const field = sessionField(set, get, sessionId, 'starred', (s) => s.starred, (s, v) => ({ ...s, starred: v }), false)
    await shownFirst(field, starred, () => platform.agents.setStarred(sessionId, starred)).catch((e: unknown) =>
      set({ toast: `Could not ${starred ? 'star' : 'unstar'} it: ${errorMessage(e)}` }),
    )
  },

  async markRead(sessionId) {
    // Done on an app's arrival notice (#1141) takes it off; it is not a session
    if (isAppArrivalId(sessionId)) return get().dismissAppArrival(sessionId.slice(APP_ARRIVAL_ID_PREFIX.length))
    const s = get().sessions[sessionId]
    const platform = get().platform
    if (!s || !platform || s.lastReadSeq >= s.lastSeq) return
    // Shown at once (#2815): the row leaves as the person says Done; a host that refuses puts it back and says why
    const field = sessionField(set, get, sessionId, 'lastReadSeq', (x) => x.lastReadSeq, (x, v) => ({ ...x, lastReadSeq: v }), 0)
    // Offline or mid-swap (#842). Callers fire and forget, so said, not thrown
    await shownFirst(field, s.lastSeq, () => platform.agents.markRead(sessionId, s.lastSeq)).catch((e: unknown) =>
      set({ toast: `Could not mark as read: ${errorMessage(e)}` }),
    )
  },

  async stopContinue(sessionId) {
    const platform = get().platform
    if (!platform) return
    // The wait goes when the host says so (its `interruption` event): every window hears the same
    await platform.agents.stopContinue(sessionId).catch((e: unknown) => set({ toast: `Could not stop the continue: ${errorMessage(e)}` }))
  },

  async markDone(sessionId) {
    const s = get().sessions[sessionId]
    const platform = get().platform
    if (s?.state !== 'error' || !platform) return get().markRead(sessionId)
    let result: { cleared: boolean; newer: boolean }
    try {
      result = await platform.agents.clearError(sessionId, s.lastSeq)
    } catch (e) {
      set({ toast: `Could not clear the error: ${errorMessage(e)}` })
      return
    }
    // The state is the host's to say: forcing `idle` would wipe a newer card from another window. Only the read mark is ours.
    set(ifSessionStill(sessionId, (st, cur) => ({ sessions: { ...st.sessions, [sessionId]: markReadPure(cur, s.lastSeq) } })))
    // Done that cleared nothing says why, instead of seeming to do nothing
    if (result.newer) set({ toast: 'A newer error arrived. It stays marked' })
  },

  /*
   * An opened app-agent session stays the person's (#378): `markRead` sends nothing when nothing is unread, usual for
   * these, and a run ending before the 3-second read mark would delete it. It sends the host's own position: moves nothing.
   */
  async markOpened(sessionId) {
    const s = get().sessions[sessionId]
    if (!s?.appId) return
    try {
      await get().platform!.agents.markRead(sessionId, s.lastReadSeq)
    } catch {
      // Offline or mid-swap: the 3-second read mark tries again, and a draft in a session deleted meanwhile is kept
    }
  },

  async reorderSessions(projectId, orderedIds) {
    const platform = get().platform
    if (!platform) return
    const before = get().sessions
    // Only this project's sessions get the new order; everything else stays exactly where it was
    const mine = new Set(orderedIds)
    const reordered: typeof before = {}
    for (const [id, s] of Object.entries(before)) {
      if (!mine.has(id)) reordered[id] = s
    }
    for (const id of orderedIds) if (before[id]) reordered[id] = before[id]!
    set({ sessions: reordered })
    try {
      await platform.agents.reorderSessions(projectId, orderedIds)
    } catch (e) {
      // Only the order goes back (#842, `inOrder`), and only while the order shown is still this drag's
      set((st) => ({
        ...(stillInOrder(st.sessions, orderedIds)
          ? { sessions: inOrder(st.sessions, Object.keys(before)) }
          : {}),
        toast: `Could not save order: ${errorMessage(e)}`,
      }))
    }
  },
})
