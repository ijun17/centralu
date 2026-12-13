import { errorMessage, inboxListing, type NormalizedEvent } from '@cc/protocol/client'
import { badgeCount, countWaiting, gridSessionIds, notificationFor, pendingProposals, proposalCandidates, type NotifyRequest, type SessionSummary } from '@cc/core'
import { notifyPolicyOf } from '@cc/protocol/client'
import { firstToRaise } from '../../app/notice-claim.js'
import { isOnScreen } from '../../app/onscreen.js'
import type { AppState, Notice, StoreGet, StoreSet } from '../state.js'
import { projectScreenSessions } from '../screens.js'
import { machineNameOf } from '../names.js'

export function syncBadge(get: () => AppState): void {
  const st = get()
  if (!st.platform) return
  const waiting = [...Object.values(st.sessions), ...proposalCandidates(pendingProposals(st))]
  void st.platform.system.setBadge(badgeCount(countWaiting(waiting)))
}

export function alertPerson(notice: NotifyRequest, event: string | undefined, set: StoreSet, get: StoreGet): void {
  void raisesHere(event).then((first) => {
    const st = get()
    if (!first || !st.platform) return
    void st.platform.system.notify(notice.title, notice.body).catch((e: unknown) => set({ toast: errorMessage(e) }))
    const kind = notice.kind === 'mail' ? 'done' : notice.kind
    void st.platform.system.alert(kind, notifyPolicyOf(st.prefs).sound).catch((e: unknown) => set({ toast: `Could not alert: ${errorMessage(e)}` }))
  })
}

function raisesHere(event: string | undefined): Promise<boolean> {
  return event === undefined ? Promise.resolve(true) : firstToRaise(event)
}

function pushNotice(set: (fn: (s: AppState) => Partial<AppState>) => void, notice: Notice): void {
  set((s) => {
    const at = s.notices.findIndex((n) => n.sessionId === notice.sessionId)
    if (at === -1) return { notices: [...s.notices, notice] }
    const notices = [...s.notices]
    notices[at] = notice
    return { notices }
  })
}

export function noticeEvent(e: NormalizedEvent, sessionId: string, set: StoreSet, get: StoreGet, id?: string): void {
  if (e.type === 'approval_request' && e.detail.kind === 'agent_start') {
    pushNotice(set, { sessionId, kind: 'agent_start', name: get().sessions[sessionId]?.name ?? sessionId, at: Date.now() })
  }
  if (e.type === 'question_request') {
    pushNotice(set, { sessionId, kind: 'question', name: get().sessions[sessionId]?.name ?? sessionId, at: Date.now() })
  }
  if (e.type === 'approval_resolved' && get().notices.some((n) => n.sessionId === sessionId && n.kind === 'agent_start')) {
    get().dismissNotices([sessionId])
  }

  if (e.type === 'turn_complete' && !e.turn?.compaction) {
    const s = get()
    const seen =
      s.appFocused &&
      isOnScreen(s.view, sessionId, {
        focusedSessionId: s.focusedSessionId,
        assistantId: s.assistantId,
        gridSessions: gridSessionIds(s.gridPanels),
        projectScreen: projectScreenSessions(s),
      })
    if (seen) set({ completion: { sessionId, at: Date.now() } })
    const forPerson = inboxListing({ state: 'waiting_input', interruption: s.sessions[sessionId]?.interruption ?? null, turnBy: e.turn?.by ?? null }) !== 'never'
    if (forPerson) pushNotice(set, { sessionId, kind: 'done', name: s.sessions[sessionId]?.name ?? sessionId, at: Date.now() })
    if (!seen && forPerson) {
      const policy = notifyPolicyOf(s.prefs)
      if (policy.done && (!s.appFocused || policy.whenFocused)) {
        void raisesHere(id === undefined ? undefined : `done:${id}`).then((first) => {
          if (!first) return
          void get()
            .platform?.system.alert('done', policy.sound)
            .catch((err: unknown) => set({ toast: `Could not alert: ${errorMessage(err)}` }))
        })
      }
    }

    const projectId = s.sessions[sessionId]?.projectId
    if (projectId) get().refreshProjectGit(projectId)
  }
}

function waitKind(e: NormalizedEvent, s: SessionSummary): Notice['kind'] {
  if (s.state === 'error') return 'error'
  if (e.type === 'approval_request' && e.detail.kind === 'agent_start') return 'agent_start'
  if (e.type === 'question_request') return 'question'
  return 'approval'
}

export function notifyStateChange(
  e: NormalizedEvent,
  sessionId: string,
  cur: SessionSummary,
  withSeq: SessionSummary,
  set: StoreSet,
  get: StoreGet,
): void {
  if (withSeq.state !== cur.state) {
    const st = get()
    if (!st.platform) return

    const ctx = { appFocused: st.appFocused, policy: notifyPolicyOf(st.prefs) }

    const named = withSeq.machine ? `${withSeq.name} on ${machineNameOf(st.machines, withSeq.machine)}` : withSeq.name
    const notice = notificationFor({ id: sessionId, name: named, state: withSeq.state }, cur.state, ctx)
    const card = e.type === 'approval_request' || e.type === 'question_request' ? e.requestId : undefined
    if (notice) alertPerson(notice, card === undefined ? undefined : `${notice.kind}:${sessionId}:${card}`, set, get)
    if (notice || withSeq.state === 'waiting_approval' || withSeq.state === 'error') {
      pushNotice(set, { sessionId, kind: waitKind(e, withSeq), name: withSeq.name, at: Date.now() })
    }
    syncBadge(get)
  }
}
