import { describe, expect, it, vi } from 'vitest'
import type { Question } from '@cc/protocol'
import { ASK_WINDOW_MS } from '../session-events.js'
import { events, root, session, store, useRestHosts } from '../state-rests.test-helpers.js'

const QUESTION: Question[] = [{ question: 'Which?', header: 'Pick', multiSelect: false, options: [{ label: 'A', description: '' }] }]

useRestHosts()

describe('a session at rest stays at rest (#428)', () => {
  it('a question raised while no turn runs opens none, and its answer says the rest to every window', async () => {
    const { mgr, s, h, info, busy } = await session()
    h.turn()
    h.ev({ type: 'question_request', requestId: 'q1', questions: QUESTION })
    expect(info()).toMatchObject({ state: 'waiting_input', pendingQuestions: [{ requestId: 'q1' }] })
    expect(busy()).toBe(true)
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
    expect(info().state).toBe('working')
  })

  it('input the tool never took stops standing for a turn after a while', async () => {
    const { mgr, s, h, info } = await session()
    h.turn()
    h.quiet = true
    await mgr.inputs.send(s.id, 'a message the tool never acts on')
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
    await mgr.processes.restartSession(s.id)
    expect(info().state).toBe('idle')
    const fresh = claude.handles.get(s.id)!
    expect(fresh).not.toBe(h)
    fresh.ev({ type: 'question_request', requestId: 'q1', questions: QUESTION })
    mgr.inputs.answerQuestion(s.id, 'q1', [{ question: 'Which?', answers: ['A'] }])
    expect(info().state).toBe('idle')
  })

  it('a card raised at rest is gone with the process that asked, and the session rests on', async () => {
    const { mgr, s, h, info } = await session()
    h.turn()
    h.ev({ type: 'approval_request', requestId: 'r1', detail: { kind: 'command', command: 'ls', cwd: '/' } })
    expect(info()).toMatchObject({ state: 'waiting_input', pendingApproval: { requestId: 'r1' } })
    await mgr.processes.closeProcess(s.id, () => mgr.processes.endTurnWithProcess(s.id))
    expect(info()).toMatchObject({ state: 'waiting_input', pendingApproval: null, interruption: null })
  })

  it("a background agent's card stays through the person's message and the turns after it, and is answered then (#3340)", async () => {
    const { mgr, s, h, info } = await session()
    h.turn()
    h.ev({ type: 'approval_request', requestId: 'r1', detail: { kind: 'command', command: 'ls', cwd: '/' } })
    await mgr.inputs.send(s.id, 'a word meanwhile')
    expect(info()).toMatchObject({ state: 'working', pendingApproval: { requestId: 'r1' } })
    h.ev({ type: 'turn_complete' })
    h.turn()
    h.ev({ type: 'error', error: { code: 'internal', message: 'overloaded', retryable: true } })
    expect(info()).toMatchObject({ state: 'error', pendingApproval: { requestId: 'r1' } })
    mgr.sessionSettings.clearError(s.id, { seq: info().lastSeq })
    expect(info()).toMatchObject({ state: 'idle', pendingApproval: { requestId: 'r1' } })
    mgr.inputs.respondApproval(s.id, 'r1', 'allow')
    expect(info()).toMatchObject({ state: 'idle', pendingApproval: null, waitingSince: null })
  })

  const command = (requestId: string) => ({ type: 'approval_request' as const, requestId, detail: { kind: 'command', command: 'ls', cwd: '/' } })
  const own = (mgr: Awaited<ReturnType<typeof session>>['mgr'], id: string, requestId: string) => void mgr.cards.hostCards.askHost(id, { kind: 'other', raw: 'May I?' }, undefined, { requestId })
  const shown = () => events.flatMap((e) => (e.type === 'approval_request' ? [e.requestId] : []))

  it.each(['at rest', 'in a turn'])('requests that come while a card is open wait in one line, of the tool and of Centralu alike, and the session waits until the last is answered: %s (#3340)', async (when) => {
    const { mgr, s, h, info, busy } = await session()
    h.turn()
    if (when === 'in a turn') h.send()
    h.ev(command('r1'))
    own(mgr, s.id, 'own')
    h.ev(command('r2'))
    expect([info().pendingApproval?.requestId, shown()]).toEqual(['r1', ['r1']])
    const from = events.length
    mgr.inputs.respondApproval(s.id, 'r1', 'allow')
    mgr.inputs.respondApproval(s.id, 'own', 'allow')
    expect([info().pendingApproval?.requestId, shown(), busy()]).toEqual(['r2', ['r1', 'own', 'r2'], true])
    expect(events.slice(from).filter((e) => e.type === 'state_change')).toEqual([])
    mgr.inputs.respondApproval(s.id, 'r2', 'allow')
    expect(info()).toMatchObject({ state: when === 'at rest' ? 'waiting_input' : 'working', pendingApproval: null })
  })

  it('a request withdrawn while it waits is never shown, and a process that ends leaves none behind (#3340)', async () => {
    const { mgr, s, h, info } = await session()
    h.turn()
    for (const id of ['r1', 'r2', 'r3']) h.ev(command(id))
    h.ev({ type: 'approval_resolved', requestId: 'r2', decision: 'deny' })
    await mgr.processes.closeProcess(s.id, () => mgr.processes.endTurnWithProcess(s.id))
    expect([info().pendingApproval, shown()]).toEqual([null, ['r1']])
    expect(events.filter((e) => e.type === 'approval_resolved').map((e) => e.requestId)).toEqual(['r1'])
    own(mgr, s.id, 'own')
    expect(info().pendingApproval).toMatchObject({ requestId: 'own' })
  })

  it('an answer to a card its tool no longer holds is refused and takes the card away, and the next one comes up (#3340)', async () => {
    const { mgr, s, h, info } = await session()
    h.turn()
    h.ev({ type: 'question_request', requestId: 'q1', questions: QUESTION })
    for (const requestId of ['r1', 'r2']) h.ev({ type: 'approval_request', requestId, detail: { kind: 'command', command: 'ls', cwd: '/' } })
    h.forgets = true
    expect(() => mgr.inputs.answerQuestion(s.id, 'q1', [{ question: 'Which?', answers: ['A'] }])).toThrow(/already gone/)
    expect(() => mgr.inputs.respondApproval(s.id, 'r1', 'allow')).toThrow(/already gone/)
    expect(info()).toMatchObject({ pendingQuestions: [], pendingApproval: { requestId: 'r2' } })
  })

  it('a card raised at rest holds back what would close its process, until it is answered', async () => {
    const { mgr, claude, s, h, info } = await session()
    h.turn()
    h.ev({ type: 'approval_request', requestId: 'r1', detail: { kind: 'command', command: 'ls', cwd: '/' } })
    expect(info().state).toBe('waiting_input')
    mgr.table.writeSession(mgr.table.sessionOf(s.id), { askedBy: 'asker' })
    expect(mgr.processes.waitsOn('asker')).toEqual([s.id])
    expect((await mgr.sessionSettings.updateSettings(s.id, { model: 'new' })).applied).toBe('after_turn')
    store.projects.setProjectTrusted(mgr.table.sessionOf(s.id).projectId!, false)
    await mgr.launches.refreshLaunchSettings(mgr.table.sessionOf(s.id).projectId!)
    await new Promise((r) => setImmediate(r))
    expect([claude.handles.get(s.id), h.disposed]).toEqual([h, false])
    mgr.inputs.respondApproval(s.id, 'r1', 'allow')
    await vi.waitFor(() => expect(h.disposed).toBe(true))
  })

  it('a card raised at rest is still a wait for whoever asks what the session does', async () => {
    const { mgr, s, h, info } = await session()
    const orch = await mgr.starts.createSession({ projectId: null, cwd: root, tool: 'claude', permissionPreset: 'ask', kind: 'orchestrator' })
    h.turn()
    h.ev({ type: 'question_request', requestId: 'q1', questions: QUESTION })
    expect(info().state).toBe('waiting_input')
    expect((await mgr.sessionReads(orch.id).listSessions()).find((r) => r.sessionId === s.id)).toMatchObject({ state: 'waiting_approval', waitingOn: 'question' })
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
