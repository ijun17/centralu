import { describe, expect, it } from 'vitest'
import type { SessionState } from '@cc/protocol'
import { needsAnswer } from '@cc/protocol'
import { appArrivalCandidates, arrivalOf, buildInbox, countWaiting, isAppArrivalId, isProposalId, noteAppArrivals, nextWaitingSession, pendingProposals, proposalCandidates, stampProposals, type InboxCandidate } from './inbox.js'

const NOW = 1_000_000

const s = (id: string, state: SessionState, opts: Partial<InboxCandidate> = {}): InboxCandidate => ({
  id, projectId: 'p1', name: id, state,
  waitingSince: NOW - 60_000, lastSeq: 2, lastReadSeq: 1, ...opts,
})

describe('inbox order', () => {
  it('newest first, whatever the state (#2213)', () => {
    const inbox = buildInbox(
      [
        s('a', 'error', { waitingSince: NOW - 1000 }),
        s('b', 'error', { waitingSince: NOW - 3000 }),
        s('c', 'waiting_approval', { waitingSince: NOW - 2000 }),
      ],
      NOW,
    )
    expect(inbox.map((i) => i.id)).toEqual(['a', 'c', 'b'])
  })

  it('a row with no start time has just arrived, so it is first', () => {
    const inbox = buildInbox(
      [s('old', 'waiting_approval', { waitingSince: NOW - 99_000 }), s('proposal', 'waiting_approval', { waitingSince: null }), s('new', 'waiting_approval', { waitingSince: NOW - 1000 })],
      NOW,
    )
    expect(inbox.map((i) => i.id)).toEqual(['proposal', 'new', 'old'])
  })

  it('approvals and errors stay listed even when read (#669)', () => {
    const inbox = buildInbox(
      [s('ap', 'waiting_approval', { lastSeq: 5, lastReadSeq: 5 }), s('er', 'error', { lastSeq: 5, lastReadSeq: 5 })],
      NOW,
    )
    expect(inbox.map((i) => i.id)).toEqual(['ap', 'er'])
  })

  it('working, idle and finished sessions are not in the inbox', () => {
    const inbox = buildInbox(
      [s('w', 'working'), s('i', 'idle'), s('done', 'waiting_input'), s('failed', 'error')],
      NOW,
    )
    expect(inbox.map((i) => i.id)).toEqual(['failed'])
  })

  it('limited is informational, so it is not put in the inbox (shown in the sidebar only)', () => {
    expect(buildInbox([s('l', 'limited')], NOW)).toHaveLength(0)
  })

  it('the order is deterministic (id breaks ties)', () => {
    const items = [s('b', 'error', { waitingSince: NOW }), s('a', 'error', { waitingSince: NOW })]
    expect(buildInbox(items, NOW).map((i) => i.id)).toEqual(['a', 'b'])
    expect(buildInbox([...items].reverse(), NOW).map((i) => i.id)).toEqual(['a', 'b'])
  })
})

describe('the count at the top (owner, 2026-12-22)', () => {
  it('counts the rows, what waits on an answer and what stopped; a finished session is no row', () => {
    const [arrival] = appArrivalCandidates([{ key: 'p1/board', projectId: 'p1', appId: 'board', title: 'Board', asks: [], at: 0 }])
    const c = countWaiting([
      s('1', 'waiting_approval'), s('2', 'waiting_approval'), s('3', 'waiting_input'), s('4', 'working'), s('5', 'error'), arrival!,
    ])
    expect(c).toEqual({ total: 4, answers: 2, stops: 1 })
  })

  it('an approval and an error are rows whether read or not (#669)', () => {
    const read = { lastSeq: 4, lastReadSeq: 4 }
    expect(countWaiting([s('3', 'waiting_approval', read), s('4', 'error', read)])).toEqual({ total: 2, answers: 1, stops: 1 })
  })
})

describe('go to the next waiting item', () => {
  const inbox = buildInbox([s('a', 'waiting_approval', { waitingSince: NOW - 1000 }), s('b', 'error', { waitingSince: NOW - 2000 }), s('c', 'error', { waitingSince: NOW - 3000 })], NOW)

  it('the first item when there is no current one', () => {
    expect(nextWaitingSession(inbox, null)).toBe('a')
  })

  it('cycles', () => {
    expect(nextWaitingSession(inbox, 'a')).toBe('b')
    expect(nextWaitingSession(inbox, 'c')).toBe('a')
  })

  it('the first item when the current one is not in the inbox (it was just handled)', () => {
    expect(nextWaitingSession(inbox, 'zzz')).toBe('a')
  })

  it('null for an empty inbox', () => {
    expect(nextWaitingSession([], 'a')).toBeNull()
  })
})

describe('stopped turns in the inbox (#698)', () => {
  const quit = { reason: 'quit' as const, at: NOW - 30_000 }

  it('an idle session a quit stopped is listed while its line is unread, as urgent as an error, and waits since it stopped', () => {
    const inbox = buildInbox([s('failed', 'error', { waitingSince: NOW - 90_000 }), s('quit', 'idle', { waitingSince: null, interruption: quit })], NOW)
    expect(inbox.map((i) => i.id)).toEqual(['quit', 'failed'])
    expect(inbox[0]).toMatchObject({ waitingSince: quit.at })
    expect(buildInbox([s('quit', 'idle', { waitingSince: null, interruption: quit, lastSeq: 4, lastReadSeq: 4 })], NOW)).toEqual([])
    expect(buildInbox([s('idle', 'idle', { waitingSince: null })], NOW)).toEqual([])
  })

  it('a usage limit that stopped the turn is listed the same way while it rests `limited` (#2360)', () => {
    const limit = { reason: 'limit' as const, at: NOW - 30_000 }
    expect(buildInbox([s('l', 'limited', { waitingSince: null, interruption: limit })], NOW).map((i) => i.id)).toEqual(['l'])
    expect(countWaiting([s('l', 'limited', { waitingSince: null, interruption: limit })])).toEqual({ total: 1, answers: 0, stops: 1 })
    expect(buildInbox([s('l', 'limited', { waitingSince: null, interruption: limit, lastSeq: 4, lastReadSeq: 4 })], NOW)).toEqual([])
  })

  it('a tool reconnecting for too long is listed though it works, read or not', () => {
    const r = { reason: 'reconnecting' as const, at: NOW - 6 * 60_000 }
    expect(buildInbox([s('r', 'working', { waitingSince: null, interruption: r, lastSeq: 3, lastReadSeq: 3 })], NOW).map((i) => i.id)).toEqual(['r'])
  })

  it('a stop leaves once read though its turn failed; an error without a known cause stays until Done (owner, 2026-12-22)', () => {
    const read = { lastSeq: 4, lastReadSeq: 4 }
    expect(buildInbox([s('net', 'error', { ...read, interruption: { reason: 'network', at: NOW } })], NOW)).toEqual([])
    expect(buildInbox([s('failed', 'error', read)], NOW)).toHaveLength(1)
  })

  it('counts them with the errors, as the list orders them, a turn its tool interrupted included', () => {
    const interrupted = s('codex', 'waiting_input', { interruption: { reason: 'interrupted', at: NOW } })
    const all = [s('quit', 'idle', { waitingSince: null, interruption: quit }), s('net', 'error', { interruption: { reason: 'network', at: NOW } }), interrupted]
    expect(countWaiting(all)).toEqual({ total: 3, answers: 0, stops: 3 })
  })
})

describe('pending proposals', () => {
  const proposals = proposalCandidates(pendingProposals({ mcpProposals: [{ name: 'playwright' }], skillProposals: [{ name: 'weekly' }] }))

  it('are listed as approvals, as the newest since they have no start time, and counted with them', () => {
    const inbox = buildInbox([...proposals, s('a', 'waiting_approval'), s('b', 'error')], NOW)
    expect(inbox.map((i) => i.id)).toEqual(['proposal:mcp:playwright', 'proposal:skill:weekly', 'a', 'b'])
    expect(countWaiting([...proposals, s('a', 'waiting_approval')])).toEqual({ total: 3, answers: 3, stops: 0 })
  })

  it('are placed by the time the window first saw them, among the sessions', () => {
    const stamped = proposalCandidates(pendingProposals({ mcpProposals: [{ name: 'playwright', at: NOW - 5000 }], skillProposals: [] }))
    const arrival = appArrivalCandidates([{ key: 'p1/board', projectId: 'p1', appId: 'board', title: 'Board', asks: [], at: NOW - 50_000 }])
    const inbox = buildInbox([...stamped, ...arrival, s('new', 'waiting_approval', { waitingSince: NOW - 1000 }), s('old', 'waiting_approval', { waitingSince: NOW - 99_000 })], NOW)
    expect(inbox.map((i) => i.id)).toEqual(['new', 'proposal:mcp:playwright', 'app-arrival:p1/board', 'old'])
  })

  it('keep the time of the read that first saw them', () => {
    const first = stampProposals([], [{ name: 'a' }, { name: 'b' }], 100)
    expect(first.map((p) => p.at)).toEqual([100, 100])
    const again = stampProposals(first, [{ name: 'b' }, { name: 'c' }], 900)
    expect(again).toEqual([{ name: 'b', at: 100 }, { name: 'c', at: 900 }])
  })

  it('carry what they are, and an id no session has', () => {
    expect(proposals.map((p) => p.proposal)).toEqual([{ kind: 'skill', name: 'weekly' }, { kind: 'mcp', name: 'playwright' }])
    expect(proposals.every((p) => isProposalId(p.id))).toBe(true)
    expect(isProposalId('abc')).toBe(false)
  })

  it('"next waiting" walks through them and on', () => {
    const inbox = buildInbox([...proposals, s('a', 'waiting_approval')], NOW)
    expect(nextWaitingSession(inbox, 'a')).toBe('proposal:mcp:playwright')
    expect(nextWaitingSession(inbox, 'proposal:skill:weekly')).toBe('a')
  })
})

describe('apps a trusted project gains (#1141)', () => {
  const app = (projectId: string, appId: string) => ({ key: `${projectId}/${appId}`, projectId, appId, title: appId, asks: [] })
  it('a project seen for the first time gives no notice; an app it gains after does, once', () => {
    const first = noteAppArrivals([app('p1', 'notes')], new Set(['p1']), {}, NOW)
    expect(first).toEqual({ seen: { p1: ['p1/notes'] }, arrived: [] })
    const later = noteAppArrivals([app('p1', 'notes'), app('p1', 'board')], new Set(['p1']), first.seen, NOW + 5)
    expect(later.arrived.map((a) => a.key)).toEqual(['p1/board'])
    expect(later.arrived[0]?.at).toBe(NOW + 5)
    expect(noteAppArrivals([app('p1', 'notes'), app('p1', 'board')], new Set(['p1']), later.seen, NOW).arrived).toEqual([])
  })

  it('an untrusted project is not watched, and trusting it again starts afresh', () => {
    const seen = noteAppArrivals([app('p1', 'notes')], new Set(['p1']), {}, NOW).seen
    const untrusted = noteAppArrivals([app('p1', 'notes'), app('p1', 'board')], new Set(), seen, NOW)
    expect(untrusted).toEqual({ seen: {}, arrived: [] })
    expect(noteAppArrivals([app('p1', 'notes'), app('p1', 'board')], new Set(['p1']), untrusted.seen, NOW).arrived).toEqual([])
  })

  it('stands in the inbox as unread and waiting, under its own id', () => {
    const [row] = buildInbox(appArrivalCandidates([{ key: 'p1/board', projectId: 'p1', appId: 'board', title: 'Board', asks: [], at: 0 }]), 0)
    expect(row).toMatchObject({ id: 'app-arrival:p1/board', name: 'Board', unread: true })
    expect(isAppArrivalId(row!.id)).toBe(true)
  })
})

describe('the two groups (owner, 2026-12-22)', () => {
  it('an approval, a question and a proposal wait on the answer; a stop, an error and a new app are to check', () => {
    const [proposal] = proposalCandidates([{ kind: 'mcp', name: 'x' }])
    const [arrival] = appArrivalCandidates([{ key: 'p1/board', projectId: 'p1', appId: 'board', title: 'Board', asks: [], at: 0 }])
    expect(needsAnswer(s('a', 'waiting_approval'))).toBe(true)
    expect(needsAnswer(proposal!)).toBe(true)
    expect(needsAnswer(arrival!)).toBe(false)
    for (const state of ['idle', 'working', 'waiting_input', 'limited', 'error'] as const) expect(needsAnswer(s(state, state)), state).toBe(false)
  })

})

describe('what raises a notification (owner, 2026-12-22)', () => {
  const at = NOW
  it('each card by its own id, an error, and a stop by its cause, shared but for one its tool made', () => {
    const detail = { kind: 'command' as const, command: 'make', cwd: '/' }
    expect(arrivalOf({ state: 'waiting_approval', pendingApproval: { requestId: 'r1', detail } })).toEqual({ what: 'card:r1', sharedCause: false })
    expect(arrivalOf({ state: 'waiting_approval', pendingQuestions: [{ requestId: 'q1', questions: [] }] })).toEqual({ what: 'card:q1', sharedCause: false })
    expect(arrivalOf({ state: 'error' })).toEqual({ what: 'error', sharedCause: false })
    for (const reason of ['network', 'limit', 'quit', 'shutdown'] as const) expect(arrivalOf({ state: 'idle', interruption: { reason, at } })).toEqual({ what: `stop:${reason}`, sharedCause: true })
    expect(arrivalOf({ state: 'waiting_input', interruption: { reason: 'interrupted', at } })).toEqual({ what: 'stop:interrupted', sharedCause: false })
  })

  it('nothing while the session goes on by itself, works or has finished', () => {
    expect(arrivalOf({ state: 'error', interruption: { reason: 'network', at, autoContinue: { tries: 0 } } })).toBeNull()
    expect(arrivalOf({ state: 'error', interruption: { reason: 'limit', at, autoContinue: { at, tries: 0 } } })).toBeNull()
    expect(arrivalOf({ state: 'working', interruption: { reason: 'reconnecting', at } })).toBeNull()
    expect(arrivalOf({ state: 'working' })).toBeNull()
    expect(arrivalOf({ state: 'waiting_input' })).toBeNull()
  })
})
