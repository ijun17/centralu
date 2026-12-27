import { describe, expect, it, vi } from 'vitest'
import type { ApprovalDecision } from '@cc/protocol'
import { events, host, root, session, useRestHosts } from '../state-rests.test-helpers.js'
import type { HostAsk, HostAskAnswer } from './host-cards.js'

useRestHosts()

const OWN: HostAsk['detail'][] = [
  { kind: 'project_create', name: 'web', path: '/work/web' },
  { kind: 'project_add', name: 'web', path: '/work/web', exists: true, folder: true, git: false, origin: null, text: 'Add it?' },
  { kind: 'centralu_update', action: 'install' },
  { kind: 'other', raw: 'May I?' },
]
const COMMAND = { kind: 'command', command: 'ls', cwd: '/' }
const GONE = 'That approval request is already gone. Your answer was not used.'

async function world() {
  const a = await session()
  a.h.turn()
  const answer = (requestId: string, decision: ApprovalDecision) => a.mgr.inputs.respondApproval(a.s.id, requestId, decision)
  const resolved = () => events.flatMap((e) => (e.type === 'approval_resolved' ? [[e.requestId, e.decision]] : []))
  const own = (detail: HostAsk['detail'] = OWN[3]!, signal?: AbortSignal) => {
    const work: HostAskAnswer[] = []
    void a.mgr.cards.hostCards.askHost(a.s.id, detail, signal, { requestId: 'own' }).then((d) => work.push(d))
    return work
  }
  return { ...a, answer, resolved, own }
}

const settled = () => new Promise((r) => setImmediate(r))

describe('an approval card is answered once, whoever asked (#3343)', () => {
  it.each(OWN.flatMap((detail) => (['allow', 'deny', 'always'] as const).map((second) => ({ kind: detail.kind, detail, second }))))(
    "Centralu's own card ($kind): the first answer counts, a later $second is ignored",
    async ({ detail, second }) => {
      for (const first of ['allow', 'deny'] as const) {
        events.length = 0
        const { answer, resolved, own, h } = await world()
        h.forgets = true
        const work = own(detail)
        answer('own', first)
        answer('own', second)
        await settled()
        answer('own', second)
        expect([work, resolved()]).toEqual([[first], [['own', first]]])
      }
    },
  )

  it.each(['the event that closes it', 'the start of its work'])("a second answer that comes with %s finds the first one noted", async (when) => {
    const { mgr, s, h, answer, resolved } = await world()
    h.forgets = true
    const work: HostAskAnswer[] = []
    if (when === 'the event that closes it') {
      const push = events.push.bind(events)
      vi.spyOn(events, 'push').mockImplementation((e) => {
        const n = push(e)
        if (e.type === 'approval_resolved') answer('own', 'deny')
        return n
      })
    }
    const asked = mgr.cards.hostCards.askHost(s.id, OWN[3]!, undefined, { requestId: 'own' }).then((d) => {
      answer('own', 'deny')
      work.push(d)
    })
    answer('own', 'allow')
    await asked
    expect([work, resolved()]).toEqual([['allow'], [['own', 'allow']]])
  })

  it("a tool's card as well, also with another answer and after its process has gone", async () => {
    const { mgr, s, h, answer, resolved } = await world()
    h.ev({ type: 'approval_request', requestId: 'r1', detail: COMMAND })
    answer('r1', 'allow')
    h.forgets = true
    for (const second of ['allow', 'deny', 'always'] as const) answer('r1', second)
    await mgr.processes.closeProcess(s.id, () => mgr.processes.endTurnWithProcess(s.id))
    answer('r1', 'deny')
    expect(resolved()).toEqual([['r1', 'allow']])
    const other = await mgr.starts.createSession({ projectId: mgr.table.sessionOf(s.id).projectId, cwd: root, tool: 'claude', permissionPreset: 'ask' })
    await mgr.processes.closeProcess(other.id, () => {})
    expect(() => mgr.inputs.respondApproval(other.id, 'r1', 'deny')).toThrow(GONE)
    answer('r1', 'deny')
    expect(resolved()[0]).toEqual(['r1', 'allow'])
  })

  it('an answer reaches whoever holds a card with that id now, though one with the same id was answered before', async () => {
    const { h, info, answer, resolved, own } = await world()
    for (let i = 0; i < 2; i++) {
      h.ev({ type: 'approval_request', requestId: 'r1', detail: COMMAND })
      answer('r1', 'allow')
      expect(info().pendingApproval).toBeNull()
    }
    expect(resolved()).toHaveLength(2)
    h.forgets = true
    for (const decision of ['allow', 'deny'] as const) {
      const work = own()
      answer('own', decision)
      await settled()
      expect(work).toEqual([decision])
    }
  })

  it("an own card takes no answer that names another session", async () => {
    const { mgr, s, answer, own } = await world()
    const other = await mgr.starts.createSession({ projectId: mgr.table.sessionOf(s.id).projectId, cwd: root, tool: 'claude', permissionPreset: 'ask' })
    await mgr.processes.closeProcess(other.id, () => {})
    const work = own()
    expect(() => mgr.inputs.respondApproval(other.id, 'own', 'allow')).toThrow(GONE)
    answer('own', 'deny')
    await settled()
    expect(work).toEqual(['deny'])
  })

  it('a card that was withdrawn, not answered, refuses every answer and does nothing', async () => {
    const { h, answer, resolved, own } = await world()
    h.forgets = true
    const stop = new AbortController()
    const work = own(OWN[0], stop.signal)
    stop.abort()
    for (const late of ['allow', 'allow', 'deny'] as const) expect(() => answer('own', late)).toThrow(expect.objectContaining({ code: 'approval_gone', message: GONE }))
    await settled()
    expect([work, new Set(resolved().map(([, decision]) => decision))]).toEqual([[null], new Set(['deny'])])
  })

  it('after a restart of the host the note is gone with the card: the later answer is refused and used for nothing', async () => {
    const { s, answer, own } = await world()
    const work = own()
    answer('own', 'allow')
    await settled()
    const next = host()
    expect(() => next.mgr.inputs.respondApproval(s.id, 'own', 'allow')).toThrow(expect.objectContaining({ code: 'approval_gone', message: GONE }))
    expect(() => next.mgr.inputs.answerQuestion(s.id, 'q1', [])).toThrow(expect.objectContaining({ code: 'question_gone', message: 'That question is already gone. Your answer was not delivered.' }))
    expect(work).toEqual(['allow'])
  })

  it('an answer that failed on its way is not noted: the next one is refused and closes the card', async () => {
    const { h, info, answer } = await world()
    h.ev({ type: 'approval_request', requestId: 'r1', detail: COMMAND })
    vi.spyOn(h, 'respondApproval').mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    expect(() => answer('r1', 'allow')).toThrow('disk full')
    h.forgets = true
    expect(() => answer('r1', 'allow')).toThrow(GONE)
    expect(info().pendingApproval).toBeNull()
  })

  it("a card still shown for a session whose process is gone is closed by the answer, and a session that does not exist is not found", async () => {
    const { mgr, s, h, info, answer } = await world()
    h.ev({ type: 'question_request', requestId: 'q1', questions: [] })
    h.ev({ type: 'approval_request', requestId: 'r1', detail: COMMAND })
    vi.spyOn(h, 'dispose').mockResolvedValue()
    await mgr.processes.closeProcess(s.id, () => {})
    expect(info()).toMatchObject({ pendingApproval: { requestId: 'r1' }, pendingQuestions: [{ requestId: 'q1' }] })
    expect(() => answer('r1', 'allow')).toThrow(GONE)
    expect(() => mgr.inputs.answerQuestion(s.id, 'q1', [])).toThrow(expect.objectContaining({ code: 'question_gone' }))
    expect(info()).toMatchObject({ pendingApproval: null, pendingQuestions: [] })
    expect(() => mgr.inputs.respondApproval('nobody', 'r1', 'allow')).toThrow(expect.objectContaining({ code: 'session_not_found' }))
    expect(() => mgr.inputs.answerQuestion('nobody', 'q1', [])).toThrow(expect.objectContaining({ code: 'session_not_found' }))
  })

  it('a second answer to a question is refused, so the window gives the words back', async () => {
    const { mgr, s, h } = await world()
    h.ev({ type: 'question_request', requestId: 'q1', questions: [{ question: 'Which?', header: '', multiSelect: false, options: [] }] })
    mgr.inputs.answerQuestion(s.id, 'q1', [{ question: 'Which?', answers: ['A'] }])
    h.forgets = true
    for (const words of ['A', 'B']) {
      expect(() => mgr.inputs.answerQuestion(s.id, 'q1', [{ question: 'Which?', answers: [words] }])).toThrow('That question is already gone. Your answer was not delivered.')
    }
  })
})
