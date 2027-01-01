import { describe, expect, it } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { AcpAdapter } from './adapter.js'
import { FakeAcpPeer, INIT_RESULT } from './fake-peer.test-helpers.js'
import { ACP_CAPABILITIES, type AcpProfile } from './profile.js'
import { formQuestions } from './question-form.js'

const form = (properties: object, message = 'The agent has a question.') => ({ sessionId: 'ses', toolCallId: 'call-1', mode: 'form', message, requestedSchema: { type: 'object', properties } })
const FRUIT = { type: 'string', title: 'Which fruit?', oneOf: [{ const: '1', title: 'Apple' }, { const: '2', title: 'Pear' }] }
const TOPPINGS = { type: 'array', title: 'Which toppings?', items: { anyOf: [{ const: '1', title: 'Nuts' }, { const: '2', title: 'Honey' }] } }
const OTHER = { type: 'string', title: 'Other', description: 'Type your own answer' }
const BOTH = form({ q1: FRUIT, q1_other: OTHER, q2: TOPPINGS, q2_other: OTHER })
const read = (params: unknown) => formQuestions('elicitation/create', params)
const reply = (params: unknown, ...answers: string[][]) => read(params)?.reply(answers.map((given) => ({ question: '', answers: given })))

describe("a question form of the protocol", () => {
  it('is answered by the value of each option, and own words go in the field beside it', () => {
    expect(reply(BOTH, ['Pear'], ['Nuts', 'Honey'])).toEqual({ action: 'accept', content: { q1: '2', q2: ['1', '2'] } })
    expect(reply(BOTH, ['a kiwi'], ['Honey', 'salt'])).toEqual({ action: 'accept', content: { q1_other: 'a kiwi', q2: ['2'], q2_other: 'salt' } })
    expect(read(BOTH)?.reply(null)).toEqual({ action: 'cancel' })
  })

  it('starts with the message of the form where the fields have only names, and not where they say the question', () => {
    expect(read(BOTH)?.questions.map((q) => [q.header, q.question])).toEqual([['', 'The agent has a question.\nWhich fruit?'], ['', 'Which toppings?']])
    const described = form({ q0: { ...FRUIT, title: 'Fruit', description: 'Which fruit?' }, q0_custom: OTHER })
    expect(read(described)?.questions.map((q) => [q.header, q.question])).toEqual([['Fruit', 'Which fruit?']])
  })

  it('says which questions take only its choices, and asks for words where a field has none', () => {
    const asked = read(form({ q0: FRUIT, q1: TOPPINGS, q1_other: OTHER, name: { type: 'string', title: 'Name' } }))
    expect(asked?.questions.map((q) => [q.options.length, q.choicesOnly])).toEqual([[2, true], [2, undefined], [0, undefined]])
    expect(reply(form({ name: { type: 'string', title: 'Name' } }), ['Ada'])).toEqual({ action: 'accept', content: { name: 'Ada' } })
  })

  it('asks for a field that only starts like another one, and keeps own words out of it', () => {
    const params = form({ env: FRUIT, env_name: { type: 'string', title: 'Name' }, env_custom: OTHER })
    expect(read(params)?.questions.map((q) => q.options.length)).toEqual([2, 0])
    expect(reply(params, ['a kiwi'], ['Ada'])).toEqual({ action: 'accept', content: { env_custom: 'a kiwi', env_name: 'Ada' } })
  })

  it('is not read when a field is of a kind the card cannot ask for, when it has no field, and is no other request', () => {
    for (const field of [{ type: 'integer', title: 'How many?' }, { type: 'string', title: 'Which?', enum: ['a', 'b'] }]) expect(read(form({ q0: FRUIT, q1: field }))).toBeNull()
    expect(read(form({}))).toBeNull()
    expect(formQuestions('session/request_permission', BOTH)).toBeNull()
  })
})

class FakeAdapter extends AcpAdapter {
  readonly tool = 'fake'
}

async function asked(params: unknown) {
  const peer = new FakeAcpPeer((method) => {
    if (method === 'initialize') return { result: INIT_RESULT }
    if (method === 'session/new') return { result: { sessionId: 'ses' } }
    return method === 'session/prompt' ? { hold: true } : { result: null }
  })
  const profile: AcpProfile = {
    descriptor: { name: 'fake', label: 'Fake', mark: 'F', install: '', login: '' },
    capabilities: ACP_CAPABILITIES,
    surface: undefined as never,
    launch: async () => ({ command: 'fake', args: [] }),
    detect: async () => ({ tool: 'fake', installed: true, loggedIn: true, detail: '' }),
    installedVersion: async () => '0',
  }
  const events: NormalizedEvent[] = []
  let shown = (_: string) => {}
  const card = new Promise<string>((resolve) => (shown = resolve))
  const session = await new FakeAdapter(profile, () => peer, 60_000).createSession({ sessionId: 's', cwd: '/work', projectTrusted: true }, (e) => {
    events.push(e)
    if (e.type === 'question_request') shown(e.requestId)
  })
  session.send('go')
  await peer.next((m) => m.method === 'session/prompt')
  const answered = peer.ask('elicitation/create', params)
  const requestId = await card
  return { session, peer, answered, requestId, notices: () => events.flatMap((e) => (e.type === 'notice' ? [e.text] : [])), open: () => events.filter((e) => e.type === 'question_request').length - events.filter((e) => e.type === 'question_resolved').length }
}

describe('a question form in a session of any agent', () => {
  it('is offered at the start, and its card answers the agent', async () => {
    const w = await asked(BOTH)
    expect(w.peer.received.find((m) => m.method === 'initialize')).toMatchObject({ params: { clientCapabilities: { elicitation: { form: {} } } } })
    expect(w.session.answerQuestion!(w.requestId, [{ question: 'Which fruit?', answers: ['Pear'] }, { question: 'Which toppings?', answers: ['salt'] }])).toBe(true)
    expect(await w.answered).toEqual({ action: 'accept', content: { q1: '2', q2_other: 'salt' } })
    expect([w.open(), w.notices()]).toEqual([0, []])
    await w.session.dispose()
  })

  it('is cancelled by own words it has no place for, and the person is told which', async () => {
    const w = await asked(form({ q0: FRUIT }))
    w.session.answerQuestion!(w.requestId, [{ question: 'Which fruit?', answers: ['a kiwi'] }])
    expect(await w.answered).toEqual({ action: 'cancel' })
    expect([w.open(), w.notices()]).toEqual([0, ['Fake takes only the choices it offered, so it did not get your answer: "a kiwi"']])
    await w.session.dispose()
  })

  it('is cancelled when its agent takes the request back, which does not cancel the turn; taking back another one leaves its card', async () => {
    const w = await asked(BOTH)
    const takeBack = (requestId: number) => w.peer.write({ jsonrpc: '2.0', method: '$/cancel_request', params: { requestId } })
    takeBack(1)
    await w.peer.ask('invented/ask', {})
    expect(w.open()).toBe(1)
    takeBack(0)
    expect(await w.answered).toEqual({ action: 'cancel' })
    expect([w.open(), w.session.answerQuestion!(w.requestId, []), w.peer.methods().includes('session/cancel')]).toEqual([0, false, false])
    await w.session.dispose()
  })

  it('is cancelled by a stop, and the card goes', async () => {
    const w = await asked(BOTH)
    w.session.interrupt()
    expect(await w.answered).toEqual({ action: 'cancel' })
    expect([w.open(), w.notices()]).toEqual([0, []])
    await w.session.dispose()
  })
})
