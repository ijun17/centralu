import { atRest, busyWith, isInTurn, type BusyReason, type HostActivity, type SessionInfo, type SessionState } from '@cc/protocol'

export const inTurn = (state: SessionState): boolean => isInTurn(state)

export type IdleActivity = Pick<SessionInfo, 'state' | 'live'> &
  Partial<Pick<SessionInfo, 'id' | 'pendingApproval' | 'pendingQuestions' | 'backgroundTasks'>>

export type ActivitySnapshot = {
  sessions: IdleActivity[]
  terminals: number
  commandRuns: number
}

export function activityOf(parts: { sessions: { listSessions(): IdleActivity[] }; terminals: { liveCount(): number }; commandRuns: { liveCount(): number } }): () => ActivitySnapshot {
  return () => ({ sessions: parts.sessions.listSessions(), terminals: parts.terminals.liveCount(), commandRuns: parts.commandRuns.liveCount() })
}

function sessionBusy(s: IdleActivity): boolean {
  return s.live === true && !atRest(s)
}

export function hostBusy(s: ActivitySnapshot): boolean {
  return s.terminals > 0 || s.commandRuns > 0 || s.sessions.some(sessionBusy)
}

export function hostBusyBesides(s: ActivitySnapshot, sessionId: string): boolean {
  return hostBusy({ ...s, sessions: s.sessions.map((x) => (x.id === sessionId ? { ...x, state: 'waiting_input' as const } : x)) })
}

export function updateAtRest(i: { automatic: boolean; draining: boolean; activity: ActivitySnapshot; besides?: string }): boolean {
  if (!i.automatic || i.draining) return false
  return !(i.besides === undefined ? hostBusy(i.activity) : hostBusyBesides(i.activity, i.besides))
}

export function activityCounts(s: ActivitySnapshot): HostActivity {
  const c: HostActivity = { working: 0, approvals: 0, questions: 0, background: 0, terminals: s.terminals, commandRuns: s.commandRuns }
  for (const x of s.sessions) {
    if (!sessionBusy(x)) continue
    if (x.pendingApproval) c.approvals++
    else if ((x.pendingQuestions?.length ?? 0) > 0) c.questions++
    else if (x.state === 'waiting_approval') c.approvals++
    else if (inTurn(x.state)) c.working++
    else c.background++
  }
  return c
}

export function turnCut(s: IdleActivity): boolean {
  return inTurn(s.state)
}

export function cutTurns(s: ActivitySnapshot, woken: readonly string[] = []): { id: string; woken?: true }[] {
  const inTurnNow = s.sessions.flatMap((x) => (x.id !== undefined && turnCut(x) ? [{ id: x.id }] : []))
  return [...inTurnNow, ...woken.filter((id) => !inTurnNow.some((t) => t.id === id)).map((id) => ({ id, woken: true as const }))]
}

export type SessionIdle =
  | { idle: true }
  | { idle: false; reason: BusyReason | 'background_unknown' }

export function sessionIdle(
  s: Pick<SessionInfo, 'state' | 'pendingApproval' | 'pendingQuestions' | 'backgroundTasks'>,
  process: { running: boolean; reportsBackground: boolean },
): SessionIdle {
  const busy = busyWith(s)
  if (busy !== null && busy !== 'background') return { idle: false, reason: busy }
  if (!process.running) return { idle: true }
  if (busy !== null) return { idle: false, reason: busy }
  if (!process.reportsBackground) return { idle: false, reason: 'background_unknown' }
  return { idle: true }
}
