import { errorMessage, notifyPolicyOf, turnStop, unseenStop, type NormalizedEvent } from '@cc/protocol/client'
import { arrivalOf, mailNotification, needsAnswer, waitsFor, type Arrival, type InboxItem, type NotifyRequest, type SessionSummary } from '@cc/core'
import type { AlertKind } from '@cc/platform/ports'
import { firstToRaise } from '../../app/notice-claim.js'
import type { AppState, StoreGet, StoreSet } from '../state.js'
import { computeInbox } from '../inbox.js'
import { inboxLine } from '../inboxLine.js'
import { sessionOnScreen } from '../screens.js'
import { machineNameOf } from '../names.js'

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
  const machine = sessions[id]?.machine
  const line = inboxLine(it, Date.now(), machine ? `${it.name} on ${machineNameOf(machines, machine)}` : it.name)
  raiseLine(id, line, set)
  const notice = mailNotification({ from: CENTRALU, needsReply: needsAnswer(it), preview: line }, { appFocused, policy: notifyPolicyOf(prefs) })
  if (notice) alertPerson(notice, alertKind(it), event, set, get, () => row() !== undefined)
}

const arrivalKey = ({ what, sharedCause }: Arrival, s: SessionSummary, id: string | undefined): string => {
  if (sharedCause) return what
  const loss = s.interruption?.undelivered ? `at ${s.interruption.at}` : undefined
  return `${what}:${s.id}:${what.startsWith('card:') ? '' : (loss ?? id ?? s.lastSeq)}`
}

const toldLoss = new Map<string, { at: number; said: 1 | 2 }>()

function lossSaid(s: SessionSummary): 0 | 1 | 2 {
  const stop = turnStop(s)
  if (!stop || !s.interruption?.undelivered) return 0
  return stop.kind === 'stopped' && !stop.error ? 1 : 2
}

export function raiseSession(before: SessionSummary, now: SessionSummary, event: string | undefined, set: StoreSet, get: StoreGet): void {
  if (before.interruption?.undelivered && unseenStop(before) && !unseenStop(now)) toldLoss.set(before.id, { at: before.interruption.at, said: 2 })
  const arrival = arrivalOf(now)
  if (!arrival) return
  const lossToSay = lossSaid(now)
  const at = now.interruption?.at
  const told = toldLoss.get(now.id)
  if (lossToSay && told && told.at === at && lossToSay <= told.said) return
  const nothingMore = lossToSay <= lossSaid(before)
  const sameLoss = lossToSay > 0 && before.interruption?.at === at
  if (nothingMore && sameLoss) return
  const sameArrival = waitsFor(before) !== null && arrivalOf(before)?.what === arrival.what
  const silent = nothingMore && sameArrival && (!lossToSay || told?.at === before.interruption?.at)
  if (lossToSay && at !== undefined) toldLoss.set(now.id, { at, said: silent ? lossToSay : 2 })
  if (silent) return
  if (unseenStop(now) && get().appFocused && sessionOnScreen(get(), now.id)) return
  raiseRow(now.id, arrivalKey(arrival, now, event), set, get, (it) => arrivalOf(it)?.what === arrival.what)
}

export function turnEnded(e: NormalizedEvent, sessionId: string, set: StoreSet, get: () => AppState): void {
  if (e.type !== 'turn_complete' || e.turn?.compaction) return
  const s = get()
  if (s.appFocused && sessionOnScreen(s, sessionId)) set({ completion: { sessionId, at: Date.now() } })
  const projectId = s.sessions[sessionId]?.projectId
  if (projectId) s.refreshProjectGit(projectId)
}
