/**
 * The host's copy of a session's state around a card (#428): a card raised while no turn ran must leave the session at
 * rest, where the keeper, an update and sleep read it as idle and the next start does not take it for a turn a quit
 * stopped. What arrives after a turn ended is sessions/turn-end-rests.test.ts's.
 */
import { describe, expect, it, vi } from 'vitest'
import type { Question } from '@cc/protocol'
import { ASK_WINDOW_MS, CARD_RESTS_KEY } from './card-rest.js'
import { events, host, root, session, store, useRestHosts } from '../state-rests.test-helpers.js'

const QUESTION: Question[] = [{ question: 'Which?', header: 'Pick', multiSelect: false, options: [{ label: 'A', description: '' }] }]

useRestHosts()

describe('a session at rest stays at rest (#428)', () => {
  it('a question answered while no turn ran goes back to the rest it was raised in, not to working', async () => {
    const { mgr, s, h, info, busy } = await session()
    h.turn()
    h.ev({ type: 'question_request', requestId: 'q1', questions: QUESTION })
    expect(info()).toMatchObject({ state: 'waiting_approval', pendingQuestions: [{ requestId: 'q1' }] })
    mgr.inputs.answerQuestion(s.id, 'q1', [{ question: 'Which?', answers: ['A'] }])
    expect(info()).toMatchObject({ state: 'waiting_input', pendingQuestions: [] })
    expect(events.at(-1)).toMatchObject({ type: 'state_change', sessionId: s.id, state: 'waiting_input' })
    expect(busy()).toBe(false)
  })

  it('so does an adapter approval raised between turns', async () => {
    const { mgr, s, h, info } = await session()
    h.turn()
    h.ev({ type: 'approval_request', requestId: 'r1', detail: { kind: 'command', command: 'ls', cwd: '/' } })
    mgr.inputs.respondApproval(s.id, 'r1', 'allow')
    expect(info()).toMatchObject({ state: 'waiting_input', pendingApproval: null })
  })

  it('inside a turn, an answered card goes back to work as before', async () => {
    const { mgr, s, h, info } = await session()
    h.send()
    h.ev({ type: 'question_request', requestId: 'q1', questions: QUESTION })
    mgr.inputs.answerQuestion(s.id, 'q1', [{ question: 'Which?', answers: ['A'] }])
    expect(info().state).toBe('working')
    // A turn that started while the card was open owns the session too: no rest is restored under it
    h.turn()
    h.ev({ type: 'question_request', requestId: 'q2', questions: QUESTION })
    h.ev({ type: 'state_change', state: 'working' })
    h.ev({ type: 'question_request', requestId: 'q3', questions: QUESTION })
    mgr.inputs.answerQuestion(s.id, 'q2', [{ question: 'Which?', answers: ['A'] }])
    mgr.inputs.answerQuestion(s.id, 'q3', [{ question: 'Which?', answers: ['A'] }])
    expect(info().state).toBe('working')
  })

  it('a card that comes first after input belongs to that turn, though the tool never said it began', async () => {
    const { mgr, s, h, info } = await session()
    h.turn()
    h.quiet = true
    await mgr.inputs.send(s.id, 'please approve')
    h.ev({ type: 'approval_request', requestId: 'r1', detail: { kind: 'command', command: 'ls', cwd: '/' } })
    mgr.inputs.respondApproval(s.id, 'r1', 'allow')
    // Its answer comes next: the session is still in that turn, not back at rest
    expect(info().state).toBe('working')
  })

  it('input the tool never took stops standing for a turn after a while', async () => {
    const { mgr, s, h, info } = await session()
    h.turn()
    h.quiet = true
    await mgr.inputs.send(s.id, 'a message the tool never acts on')
    // Long after, still no word from the tool: a card now is one between turns
    const later = Date.now() + ASK_WINDOW_MS + 1
    vi.spyOn(Date, 'now').mockReturnValue(later)
    h.ev({ type: 'question_request', requestId: 'q1', questions: QUESTION })
    mgr.inputs.answerQuestion(s.id, 'q1', [{ question: 'Which?', answers: ['A'] }])
    expect(info().state).toBe('waiting_input')
  })

  it('a state the host sets itself ends an asked-for turn the tool never spoke for', async () => {
    const { mgr, claude, s, h, info } = await session()
    h.turn()
    h.quiet = true
    await mgr.inputs.send(s.id, 'a message the tool never acts on')
    // A restart resumes the session at rest (`settleState`): the input before it is not a turn any more
    await mgr.processes.restartSession(s.id)
    expect(info().state).toBe('idle')
    const fresh = claude.handles.get(s.id)!
    expect(fresh).not.toBe(h)
    fresh.ev({ type: 'question_request', requestId: 'q1', questions: QUESTION })
    mgr.inputs.answerQuestion(s.id, 'q1', [{ question: 'Which?', answers: ['A'] }])
    expect(info().state).toBe('idle')
  })

  it('a rest left by the host before is dropped at the next start, and so is a deleted session\'s', async () => {
    const a = await session()
    a.h.turn()
    a.h.ev({ type: 'approval_request', requestId: 'r1', detail: { kind: 'command', command: 'ls', cwd: '/' } })
    expect(JSON.parse(store.settings.appSetting(CARD_RESTS_KEY)!)).toEqual({ [a.s.id]: 'waiting_input' })
    await a.mgr.archive.trash.trashSession(a.s.id)
    expect(store.settings.appSetting(CARD_RESTS_KEY)).toBeNull()

    const c = await session()
    c.h.turn()
    c.h.ev({ type: 'approval_request', requestId: 'r2', detail: { kind: 'command', command: 'ls', cwd: '/' } })
    await c.mgr.tenure.disposeAll()
    // The process is gone with its card, and the next start forgets the rest
    host()
    expect(store.settings.appSetting(CARD_RESTS_KEY)).toBeNull()
  })

  it('a limit report does not take a session off the card it waits on', async () => {
    const { h, info } = await session()
    h.send()
    h.ev({ type: 'question_request', requestId: 'q1', questions: QUESTION })
    const since = info().waitingSince
    h.ev({ type: 'limit_reached', usedPercent: 100 })
    expect(info()).toMatchObject({ state: 'waiting_approval', waitingSince: since, limit: { usedPercent: 100 } })
    expect(since).not.toBeNull()
  })

  it("the list of sessions the Assistant's tools read marks the card as a question, not an approval", async () => {
    const { mgr, h } = await session()
    const orch = await mgr.starts.createSession({ projectId: null, cwd: root, tool: 'claude', permissionPreset: 'ask', kind: 'orchestrator' })
    const tools = mgr.sessionReads(orch.id)
    h.send()
    h.ev({ type: 'question_request', requestId: 'q1', questions: QUESTION })
    expect((await tools.listSessions()).find((r) => r.sessionId === h.sessionId)).toMatchObject({ state: 'waiting_approval', waitingOn: 'question' })
    h.ev({ type: 'approval_request', requestId: 'r1', detail: { kind: 'command', command: 'ls', cwd: '/' } })
    expect((await tools.listSessions()).find((r) => r.sessionId === h.sessionId)?.waitingOn).toBeUndefined()
  })

  it('logs a transition it ignores, as the window does', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { h, info } = await session()
    h.ev({ type: 'turn_complete' })
    expect(info().state).toBe('idle')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ignored turn_complete'))
  })
})
