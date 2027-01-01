import { isInTurn, STOP_NOT_CONFIRMED_LABEL, type NormalizedEvent, type SessionState } from '@cc/protocol/client'
import {
  applyEvent,
  bumpSeq,
  nextStateFor,
  type SessionSummary,
} from '@cc/core'
import type { StoreGet, StoreSet } from '../state.js'
import { OFFSCREEN_ROWS, putSubagentSteps, shownRows, trimWindow, trimmedWindow } from '../historyPages.js'
import { inHole, withHeard } from '../heldRows.js'
import { sessionOnScreen } from '../screens.js'
import { liveEventWatchers, penEvent, trackWorkingSince } from '../sessionList.js'
import { omitKey } from '../patch.js'
import { notedAside } from '../heardAside.js'
import { keepRowImages } from '../images.js'
import { foldFacts } from '../mailPeeks.js'
import { appendChat, inPlace, stampSaid, subagentRow, type ChatItem } from '../transcript.js'
import { raiseSession } from './notices.js'

const proposalCalls = new Set<string>()
const PROPOSAL_CALLS_MAX = 50

export function subagentStepEvent(e: NormalizedEvent, set: StoreSet, get: StoreGet): boolean {
  if (e.type === 'subagent_event') {
    if (e.stepSeq === undefined) return true
    const cur = get().subagentSteps[e.sessionId]?.[e.parentCallId]
    if (!cur || cur.more || cur.rows.some((r) => r.seq === e.stepSeq)) return true
    const row = subagentRow(e.sessionId, e.stepSeq, e.step)
    set((s) =>
      putSubagentSteps(s.subagentSteps, e.sessionId, e.parentCallId, { ...cur, rows: [...cur.rows, row] }),
    )
    return true
  }
  return false
}

export function conversationEvent(
  e: NormalizedEvent,
  sessionId: string,
  set: StoreSet,
  get: StoreGet,
  id?: string,
): void {
  const cur = get().sessions[sessionId]
  if (!cur) {
    penEvent(sessionId, e, id, Date.now())
    return
  }

  const next = applyEvent(cur, e, Date.now())
  for (const touched of liveEventWatchers) {
    const fields = touched.get(sessionId)!
    for (const k of Object.keys(next) as (keyof SessionSummary)[]) if (next[k] !== cur[k]) fields.add(k)
    if (nextStateFor(e) === next.state) {
      fields.add('state')
      fields.add('waitingSince')
    }
    if (e.type === 'session_live') fields.add('live')
  }
  if (e.type === 'message_image' && e.seq !== undefined) keepRowImages(sessionId, [{ kind: 'image', seq: e.seq, payload: e }])
  const had = get().chat[sessionId]
  const hostSeq = 'seq' in e && typeof e.seq === 'number' ? e.seq : null
  const late = hostSeq !== null && inHole(get().held[sessionId] ?? [], hostSeq)
  const lost = late && (e.type === 'message_delta' || e.type === 'reasoning_delta') && e.storedTextLength !== e.text?.length
  const heard = lost ? had : stampNew(had ?? [], appendChat(had ?? [], e), Date.now())
  const appended = heard && late ? inPlace(heard, hostSeq) : heard
  const chat = had === undefined && !appended?.length ? undefined : appended
  if (e.type === 'tool_call' && /(propose_mcp_server|propose_skill|centralu_run|__centralu)$/.test(e.summary.tool)) {
    if (proposalCalls.size >= PROPOSAL_CALLS_MAX) proposalCalls.delete(proposalCalls.values().next().value!)
    proposalCalls.add(`${sessionId}:${e.callId}`)
  }
  if (e.type === 'tool_result' && proposalCalls.delete(`${sessionId}:${e.callId}`)) {
    void get().refreshMcpProposals()
    void get().refreshSkillProposals()
  }
  if (e.type === 'tool_call' && /propose_worktree_session$/.test(e.summary.tool) && cur.projectId) {
    const branch = /propose_worktree_session$/.test(e.summary.title) ? '' : e.summary.title
    set((st) => ({
      worktreeProposals: st.worktreeProposals.some(
        (p) => p.projectId === cur.projectId && p.branch === branch,
      )
        ? st.worktreeProposals
        : [...st.worktreeProposals, { projectId: cur.projectId as string, branch }],
    }))
  }
  let withSeq = hostSeq != null ? bumpSeq(next, hostSeq) : next
  const lockedLate = e.type === 'error' && e.error.code === 'conversation_locked' ? e.error.message : null
  if (lockedLate !== null) withSeq = { ...withSeq, live: false }

  set((st) => {
    const sessions = withSeq === cur ? st.sessions : { ...st.sessions, [sessionId]: withSeq }
    const workingSince = trackWorkingSince(st.workingSince, sessions, Date.now())
    const stop = stopAfter(st.stopping[sessionId], cur.state, withSeq.state, workingSince[sessionId])
    const shown = sessionId === st.focusedSessionId || sessionOnScreen(st, sessionId)
    const trimmed =
      chat !== undefined &&
      !st.history[sessionId]?.loading &&
      (!shown || ((st.stickToBottom[sessionId] ?? true) && !st.searchTargets[sessionId]))
        ? trimWindow(chat, shown ? shownRows(foldFacts(st.inlineViews[sessionId], st.mailPeeks, st.mail)) : OFFSCREEN_ROWS)
        : null
    const held = hostSeq === null || lost ? st.held : withHeard(st.held, sessionId, hostSeq)
    return {
      sessions,
      held,
      ...(lockedLate !== null
        ? {
            wakeError: { ...st.wakeError, [sessionId]: { reason: lockedLate, saidByLine: true } },
            wakeLocked: { ...st.wakeLocked, [sessionId]: true },
          }
        : {}),
      ...(trimmed ? trimmedWindow({ ...st, held }, sessionId, trimmed) : {}),
      chat: chat === undefined ? st.chat : { ...st.chat, [sessionId]: trimmed ? trimmed.items : chat },
      ...(appended === had ? notedAside(st, sessionId, e) : {}),
      workingSince,
      ...(stop !== st.stopping[sessionId]
        ? { stopping: stop ? { ...st.stopping, [sessionId]: stop } : omitKey(st.stopping, sessionId) }
        : {}),
    }
  })

  if (e.type === 'notice' && e.label === STOP_NOT_CONFIRMED_LABEL && get().stopping[sessionId]) {
    set((st) => ({
      stopping: { ...st.stopping, [sessionId]: { ...st.stopping[sessionId]!, failed: e.text } },
    }))
  }

  raiseSession(cur, withSeq, id, set, get)
}

type Stop = { turn: number | undefined; failed?: string }

function stopAfter(
  stop: Stop | undefined,
  from: SessionState,
  to: SessionState,
  since: number | undefined,
): Stop | undefined {
  if (!stop) return stop
  if (!isInTurn(to)) return undefined
  if (from === 'waiting_approval' && to === 'working') return { ...stop, turn: since }
  return stop
}

function stampNew(had: ChatItem[], next: ChatItem[], at: number): ChatItem[] {
  if (next === had) return next
  const from = had.length > 0 && next[had.length - 1] !== had[had.length - 1] ? had.length - 1 : had.length
  if (from >= next.length) return next
  const out = next.slice()
  for (let k = from; k < out.length; k++) out[k] = stampSaid(out[k]!, at)
  return out
}
