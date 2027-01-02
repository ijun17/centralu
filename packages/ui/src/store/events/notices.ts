import { errorMessage, isInTurn, isLossAlone, notifyPolicyOf, unseenStop, type NormalizedEvent } from '@cc/protocol/client'
import { arrivalOf, listedAlready, lossCame, mailNotification, needsAnswer, type Arrival, type InboxItem, type NotifyRequest, type SessionSummary } from '@cc/core'
import type { AlertKind } from '@cc/platform/ports'
import { firstToRaise } from '../../app/notice-claim.js'
import type { AppState, StoreGet, StoreSet } from '../state.js'
import { computeInbox } from '../inbox.js'
import { inboxLine } from '../inboxLine.js'
import { sessionOnScreen } from '../screens.js'
import { sessionNameOf } from '../names.js'

const CENTRALU = { kind: 'centralu', name: null, address: 'centralu' } as const

export function alertPerson(notice: NotifyRequest, kind: AlertKind, event: string, set: StoreSet, get: StoreGet, stands: () => boolean = () => true): void {
  void firstToRaise(event).then((first) => {
    const { platform, prefs } = get()
    if (!first || !platform || !stands()) return
    void platform.system.notify(notice.title, notice.body).catch((e: unknown) => set({ toast: errorMessage(e) }))
    void platform.system.alert(kind, notifyPolicyOf(prefs).sound).catch((e: unknown) => set({ toast: `Could not alert: ${errorMessage(e)}` }))
  })
}

const alertKind = (it: InboxItem): AlertKind => (needsAnswer(it) ? 'approval' : it.arrival ? 'done' : 'error')

export function raiseLine(id: string, line: string, set: StoreSet): void {
  set((s) => ({ raised: [...s.raised.filter((r) => r.id !== id), { id, line }] }))
}

export function raiseRow(id: string, event: string, set: StoreSet, get: StoreGet, same: (it: InboxItem) => boolean = () => true): void {
  const row = () => computeInbox(get()).find((it) => it.id === id && same(it))
  const it = row()
  if (!it) return
  const { appFocused, prefs, machines, sessions } = get()
  const line = inboxLine(it, Date.now(), sessionNameOf(machines, { name: it.name, machine: sessions[id]?.machine ?? null }))
  raiseLine(id, line, set)
  const notice = mailNotification({ from: CENTRALU, needsReply: needsAnswer(it), preview: line }, { appFocused, policy: notifyPolicyOf(prefs) })
  if (notice) alertPerson(notice, alertKind(it), event, set, get, () => row() !== undefined)
}

export function raiseRequest(id: string, set: StoreSet, get: StoreGet): void {
  const { appFocused, prefs } = get()
  const notice = mailNotification({ from: CENTRALU, needsReply: true, preview: 'A program on this computer asks for approval' }, { appFocused, policy: notifyPolicyOf(prefs) })
  if (notice) alertPerson(notice, 'approval', `request:${id}`, set, get, () => get().hostRequests.some((r) => r.requestId === id))
}

const arrivalKey = (arrival: Arrival | null, s: SessionSummary, id: string | undefined): string => {
  if (arrival?.sharedCause) return arrival.what
  if (arrival?.what.startsWith('card:')) return `${arrival.what}:${s.id}:`
  const lost = s.interruption?.undelivered ? s.interruption : null
  const what = !arrival || (lost && isLossAlone(lost)) ? 'loss' : arrival.what
  return `${what}:${s.id}:${lost ? `at ${lost.at}` : (id ?? s.lastSeq)}`
}

export function raiseSession(before: SessionSummary, now: SessionSummary, event: string | undefined, set: StoreSet, get: StoreGet): void {
  const arrival = arrivalOf(now)
  const loss = !isInTurn(now.state) && lossCame(before, now.interruption)
  if (!loss && (!arrival || listedAlready(before, now))) return
  if (unseenStop(now) && get().appFocused && sessionOnScreen(get(), now.id)) return
  raiseRow(now.id, arrivalKey(arrival, now, event), set, get, (it) => loss || arrivalOf(it)?.what === arrival?.what)
}

export function turnEnded(e: NormalizedEvent, sessionId: string, set: StoreSet, get: () => AppState): void {
  if (e.type !== 'turn_complete' || e.turn?.compaction) return
  const s = get()
  if (s.appFocused && sessionOnScreen(s, sessionId)) set({ completion: { sessionId, at: Date.now() } })
  const projectId = s.sessions[sessionId]?.projectId
  if (projectId) s.refreshProjectGit(projectId)
}
