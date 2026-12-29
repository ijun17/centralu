import { describe, expect, it } from 'vitest'
import type { NormalizedEvent, QuestionAnswer } from '@cc/protocol'
import { AcpAdapter } from '../acp/adapter.js'
import { FakeAcpPeer, INIT_RESULT } from '../acp/fake-peer.test-helpers.js'
import { grokProfile } from './index.js'

class FakeAdapter extends AcpAdapter {
  readonly tool = 'fake'
}

const COLOR = { question: 'Which color?', options: [{ label: 'Red', description: 'Warm.' }, { label: 'Blue', description: 'Cold.' }] }
const SIZES = { question: 'Which sizes?', multiSelect: true, options: [{ label: 'S', description: '' }, { label: 'M', description: '' }] }

async function asked(questions: Record<string, unknown>[]) {
  const peer = new FakeAcpPeer((method) => {
    if (method === 'initialize') return { result: INIT_RESULT }
    if (method === 'session/new') return { result: { sessionId: 'ses' } }
    return method === 'session/prompt' ? { hold: true } : { result: null }
  })
  const events: NormalizedEvent[] = []
  const profile = { ...grokProfile(), launch: async () => ({ command: 'fake', args: [] }), installedVersion: async () => '0' }
  let shown = (_: Extract<NormalizedEvent, { type: 'question_request' }>) => {}
  const card = new Promise<Extract<NormalizedEvent, { type: 'question_request' }>>((resolve) => (shown = resolve))
  const session = await new FakeAdapter(profile, () => peer, 60_000).createSession({ sessionId: 's', cwd: '/work', projectTrusted: true }, (e) => {
    events.push(e)
    if (e.type === 'question_request') shown(e)
  })
  session.send('go')
  await peer.next((m) => m.method === 'session/prompt')
  const reply = peer.ask('_x.ai/ask_user_question', { sessionId: 'ses', toolCallId: 'call-1', mode: 'default', questions })
  const { requestId, questions: onCard } = await card
  return {
    session,
    peer,
    reply,
    onCard,
    answer: (answers: QuestionAnswer[]) => session.answerQuestion!(requestId, answers),
    resolved: () => events.filter((e) => e.type === 'question_resolved' && e.requestId === requestId).length,
    cards: () => events.filter((e) => e.type === 'question_request').length,
    prompts: () => peer.methods().filter((m) => m === 'session/prompt').length,
    stops: () => peer.methods().filter((m) => m === 'session/cancel').length,
    refused: () => events.filter((e) => e.type === 'notice').length,
    told: () => peer.received.filter((m) => m.method === undefined).length,
    withdraw: (toolCallId: string) => peer.write({ jsonrpc: '2.0', method: '_x.ai/session_notification', params: { sessionId: 'ses', update: { sessionUpdate: 'interaction_resolved', tool_call_id: toolCallId } } }),
  }
}

describe("Grok's question, as its source of 2026-09-29 sends and reads it (none recorded)", () => {
  it('is a card with the questions, their options and what each means, and the answers go back by question', async () => {
    const w = await asked([COLOR, SIZES])
    expect(w.onCard).toEqual([{ ...COLOR, header: '', multiSelect: false }, { ...SIZES, header: '' }])
    expect(w.answer([{ question: 'Which color?', answers: ['Blue'] }, { question: 'Which sizes?', answers: ['S', 'M'] }])).toBe(true)
    expect(await w.reply).toEqual({ outcome: 'accepted', answers: { 'Which color?': ['Blue'], 'Which sizes?': ['S', 'M'] }, annotations: {} })
    expect([w.resolved(), w.refused()]).toEqual([1, 0])
    await w.session.dispose()
  })

  it.each([
    ['a null for multiple choice, an id and a preview', { ...COLOR, multiSelect: null, id: 'q', options: [{ label: 'Red', description: 'Warm.', id: 'o', preview: 'red()' }] }, [{ label: 'Red', description: 'Warm.' }]],
    ['an option without a description', { question: 'Which color?', options: [{ label: 'Red' }] }, [{ label: 'Red', description: '' }]],
    ['no option to pick', { question: 'Which color?', options: [] }, []],
  ])('is a card with %s', async (_what, question, options) => {
    const w = await asked([question])
    expect(w.onCard).toEqual([{ question: 'Which color?', header: '', multiSelect: false, options }])
    await w.session.dispose()
  })

  it.each([
    ['own text alone', ['Green'], ['Other'], 'Green'],
    ['own text beside a choice', ['M', 'and one XL'], ['M'], 'and one XL'],
  ])('reads %s as Grok\'s own window does', async (_what, given, labels, notes) => {
    const w = await asked([SIZES])
    w.answer([{ question: 'Which sizes?', answers: given }])
    expect(await w.reply).toEqual({ outcome: 'accepted', answers: { 'Which sizes?': labels }, annotations: { 'Which sizes?': { notes } } })
    await w.session.dispose()
  })

  it.each([
    ['Stop', 'cancelled', async (w: Awaited<ReturnType<typeof asked>>) => w.session.interrupt()],
    ['Grok, once it no longer waits', 'cancelled', async (w: Awaited<ReturnType<typeof asked>>) => w.withdraw('call-1')],
    ['the close of the session', 'nothing', (w: Awaited<ReturnType<typeof asked>>) => w.session.dispose()],
  ])('is closed once by %s, and Grok is told %s', async (_what, told, close) => {
    const w = await asked([COLOR])
    await close(w)
    if (told === 'cancelled') expect(await w.reply).toEqual({ outcome: 'cancelled' })
    w.withdraw('call-1')
    expect(w.answer([{ question: 'Which color?', answers: ['Red'] }])).toBe(false)
    await w.session.dispose()
    expect([w.resolved(), w.told()]).toEqual([1, told === 'cancelled' ? 1 : 0])
  })

  it('is answered cancelled, with no card and no line, when it comes after Stop', async () => {
    const w = await asked([COLOR])
    w.session.interrupt()
    await w.reply
    expect(await w.peer.ask('_x.ai/ask_user_question', { sessionId: 'ses', toolCallId: 'call-2', mode: 'default', questions: [SIZES] })).toEqual({ outcome: 'cancelled' })
    expect([w.cards(), w.refused()]).toEqual([1, 0])
    await w.session.dispose()
  })

  it('gives way to a message of the person: Grok is told cancelled, the turn stops, and the message starts the next one', async () => {
    const w = await asked([COLOR, SIZES])
    w.session.send('do it in green', { byPerson: true })
    expect(await w.reply).toEqual({ outcome: 'cancelled' })
    await w.peer.next((m) => m.method === 'session/cancel')
    expect([w.resolved(), w.prompts()]).toEqual([1, 1])
    w.peer.release('session/prompt', { result: { stopReason: 'cancelled' } })
    await w.peer.next((m) => m.method === 'session/prompt' && JSON.stringify(m).includes('do it in green'))
    await w.session.dispose()
  })

  it('stays, and so does its turn, when what comes is the mail of an agent, which Grok is given', async () => {
    const w = await asked([COLOR, SIZES])
    w.session.send('mail', { origin: { kind: 'channel', server: 'centralu' } })
    await w.peer.ask('invented/ask', {})
    expect([w.resolved(), w.prompts(), w.stops()]).toEqual([0, 2, 0])
    expect(w.answer([{ question: 'Which color?', answers: ['Red'] }, { question: 'Which sizes?', answers: ['S'] }])).toBe(true)
    await w.session.dispose()
  })

  it('once answered, no longer lets a message of the person stop the turn: it joins it', async () => {
    const w = await asked([COLOR])
    w.answer([{ question: 'Which color?', answers: ['Red'] }])
    await w.reply
    w.session.send('and the docs', { byPerson: true })
    await w.peer.ask('invented/ask', {})
    expect([w.prompts(), w.stops()]).toEqual([2, 0])
    await w.session.dispose()
  })

  it('stays open when Grok closes another of its requests', async () => {
    const w = await asked([COLOR])
    w.withdraw('call-2')
    await w.peer.ask('invented/ask', {})
    expect(w.resolved()).toBe(0)
    expect(w.answer([{ question: 'Which color?', answers: ['Red'] }])).toBe(true)
    expect(await w.reply).toMatchObject({ answers: { 'Which color?': ['Red'] } })
    await w.session.dispose()
  })
})
