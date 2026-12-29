import { describe, expect, it } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { quietFor } from '../../../../../tooling/test-timing.js'
import type { InputReports } from '../contract.js'
import { grokProfile } from '../grok/index.js'
import { openCodeProfile } from '../opencode/index.js'
import { antigravityProfile } from '../antigravity/index.js'
import { AcpAdapter } from './adapter.js'
import { FakeAcpPeer, INIT_RESULT } from './fake-peer.test-helpers.js'
import type { AcpProfile } from './profile.js'

class FakeAdapter extends AcpAdapter {
  readonly tool = 'fake'
}

const [ONE, TWO, THREE] = [1, 2, 3].map((n) => `00000000-0000-4000-8000-00000000000${n}`) as [string, string, string]
const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r))
}
const PICTURE = { attachments: [{ name: 'p.png', path: `${import.meta.dirname}/../../../../../apps/desktop/src-tauri/icons/32x32.png`, kind: 'image' as const }] }

async function opened(of: () => AcpProfile, holds = ['session/prompt']) {
  const peer = new FakeAcpPeer((method) => {
    if (method === 'initialize') return { result: { ...INIT_RESULT, agentCapabilities: { ...INIT_RESULT.agentCapabilities, promptCapabilities: { image: true }, sessionCapabilities: { close: {} } } } }
    if (method === 'session/new') return { result: { sessionId: 'ses' } }
    return holds.includes(method) ? { hold: true } : { result: {} }
  })
  const events: NormalizedEvent[] = []
  const reports: string[] = []
  const names = (what: string) => (ids: readonly string[], why = '') => void reports.push(...ids.map((id) => `${what} ${id.at(-1)}${why && `: ${why}`}`))
  const inputs: InputReports = { took: names('took'), lost: names('lost'), dropped: names('dropped') }
  const profile = { ...of(), launch: async () => ({ command: 'fake', args: [] }), installedVersion: async () => '0' }
  const session = await new FakeAdapter(profile, () => peer, 60_000).createSession({ sessionId: 's', cwd: '/work', projectTrusted: true, inputs }, (e) => void events.push(e))
  const tell = (method: string, params: object) => peer.write({ jsonrpc: '2.0', method, params: { sessionId: 'ses', ...params } })
  const sentPrompts = () => peer.received.filter((m) => m.method === 'session/prompt').map((m) => m.params as { prompt: { text?: string }[]; _meta?: { promptId: string } })
  const sent = () => sentPrompts().map((p) => p.prompt.find((b) => b.text)?.text?.split('\n').at(0))
  const idOf = (text: string) => sentPrompts().find((p) => JSON.stringify(p.prompt).includes(text))?._meta?.promptId
  const w = {
    peer,
    session,
    reports,
    sent,
    idOf,
    prompted: (text: string) => peer.next((m) => m.method === 'session/prompt' && JSON.stringify(m).includes(text)),
    say: async (text: string, id?: string, more: object = {}) => (session.send(text, { ...(id ? { id } : {}), ...more }), settle()),
    answers: async (text: string, answer: string | { code: number; message: string }) => (peer.release('session/prompt', typeof answer === 'string' ? { result: { stopReason: answer, usage: { inputTokens: 10, outputTokens: 2 } } } : { error: answer }, text), settle()),
    reads: async (text: string) => (tell('_x.ai/session/interjection', { interjectionId: idOf(text) }), w.answers(text, 'cancelled')),
    runs: async (id?: string) => (tell('_x.ai/queue/changed', { entries: [], ...(id ? { runningPromptId: id } : {}) }), settle()),
    ends: async (id: string) => (tell('_x.ai/session_notification', { update: { sessionUpdate: 'turn_completed', prompt_id: id, stop_reason: 'end_turn' } }), settle()),
    goal: async (status: string) => (tell('_x.ai/session_notification', { update: { sessionUpdate: 'goal_updated', objective: 'make it', status, total_worker_rounds: 0, tokens_used: 0 } }), settle()),
    stop: async () => (session.interrupt(), settle()),
    asked: () => peer.received.flatMap((m) => (m.method === '_x.ai/queue/remove' ? [`remove ${JSON.stringify(m.params)}`] : m.method === 'session/cancel' ? ['cancel'] : [])),
    turns: () => events.flatMap((e) => (e.type === 'turn_complete' ? ['end'] : e.type === 'state_change' ? [e.state === 'working' ? 'working' : (e.reason ?? e.state)] : e.type === 'error' ? ['error'] : [])),
    goals: () => events.flatMap((e) => (e.type === 'goal' ? [e.goal?.status ?? 'gone'] : [])),
    tokens: () => events.flatMap((e) => (e.type === 'usage_update' ? [e.tokens.inputTokens] : [])),
  }
  return w
}

const STOPPED = 'were still queued when the turn stopped'

describe('a message into the running turn', () => {
  it('is read by OpenCode in that turn, whose tokens count once and whose end is the last answer', async () => {
    const w = await opened(openCodeProfile)
    await w.say('first', ONE)
    await w.say('second', TWO)
    expect(w.sent()).toEqual(['first', 'second'])
    expect(w.reports).toEqual(['took 1', 'took 2'])
    await w.answers('first', 'end_turn')
    expect(w.turns()).toEqual(['working'])
    await w.answers('second', 'end_turn')
    expect([w.turns(), w.tokens(), w.session.turnInputs?.()]).toEqual([['working', 'end'], [10], [ONE, TWO]])
    await w.session.dispose()
  })

  it.each([
    ['the joined one first', ['second', 'first']],
    ['the first one first', ['first', 'second']],
  ])('that OpenCode answers with an error, %s, leaves one end', async (_what, order) => {
    const w = await opened(openCodeProfile)
    await w.say('first')
    await w.say('second')
    for (const text of order) await w.answers(text, text === 'second' ? { code: -32603, message: 'no' } : 'end_turn')
    expect(w.turns()).toEqual(['working', order.at(-1) === 'first' ? 'end' : 'error'])
    await w.say('third')
    expect(w.sent()).toEqual(['first', 'second', 'third'])
    await w.session.dispose()
  })

  it('is taken once Grok says it read it, and the turn goes on until its first prompt is answered', async () => {
    const w = await opened(grokProfile)
    await w.say('first', ONE)
    await w.say('second', TWO)
    expect(w.reports).toEqual(['took 1'])
    expect(w.session.queuedInputs?.()).toBe(1)
    await w.reads('second')
    expect([w.reports, w.turns(), w.session.queuedInputs?.()]).toEqual([['took 1', 'took 2'], ['working'], 0])
    await w.answers('first', 'end_turn')
    expect([w.turns(), w.session.turnInputs?.()]).toEqual([['working', 'end'], [ONE, TWO]])
    await w.session.dispose()
  })

  it('that Grok did not read before the end opens the next turn, and is not sent again', async () => {
    const w = await opened(grokProfile)
    await w.say('first', ONE)
    await w.say('second', TWO)
    expect(w.sent()).toEqual(['first', 'second'])
    await w.runs(w.idOf('second'))
    await w.answers('first', { code: -32603, message: 'no credit' })
    expect(w.turns()).toEqual(['working', 'error', 'working'])
    expect(w.session.turnInputs?.()).toEqual([ONE])
    await w.runs()
    await w.answers('second', 'end_turn')
    expect([w.turns().at(-1), w.sent(), w.reports, w.session.turnInputs?.()]).toEqual(['end', ['first', 'second'], ['took 1', 'took 2'], [TWO]])
    await w.session.dispose()
  })

  it('waits behind a turn Grok begins itself in the moment the running one ends', async () => {
    const w = await opened(grokProfile)
    await w.say('first', ONE)
    await w.say('second', TWO)
    expect(w.sent()).toEqual(['first', 'second'])
    await w.runs('task-1')
    await w.answers('first', 'end_turn')
    expect([w.turns(), w.reports]).toEqual([['working', 'end', 'working'], ['took 1']])
    await w.runs(w.idOf('second'))
    expect([w.turns(), w.reports, w.sent()]).toEqual([['working', 'end', 'working', 'end', 'working'], ['took 1', 'took 2'], ['first', 'second']])
    await w.runs()
    await w.answers('second', 'end_turn')
    expect(w.turns().at(-1)).toBe('end')
    await w.session.dispose()
  })

  it('between the end of a turn and the word of Grok that it runs next: a Stop does nothing, a new message keeps its place behind it', async () => {
    const w = await opened(grokProfile)
    await w.say('first', ONE)
    await w.say('second', TWO)
    await w.answers('first', 'end_turn')
    await w.stop()
    await w.say('third', THREE)
    expect([w.turns(), w.asked(), w.reports, w.sent()]).toEqual([['working', 'end'], [], ['took 1'], ['first', 'second']])
    await w.runs(w.idOf('second'))
    expect([w.turns(), w.reports, w.sent()]).toEqual([['working', 'end', 'working'], ['took 1', 'took 2'], ['first', 'second', 'third']])
    await w.session.dispose()
  })

  it('ends a turn Grok answers as cancelled with no Stop in the ordinary way, where one with no message behind it is interrupted', async () => {
    const turns = await Promise.all(
      [true, false].map(async (waits) => {
        const w = await opened(grokProfile)
        await w.say('first')
        if (waits) await w.say('second')
        await w.answers('first', 'cancelled')
        await w.session.dispose()
        return w.turns()
      }),
    )
    expect(turns).toEqual([['working', 'end'], ['working', 'interrupted_by_tool']])
  })

  it.each(['/compact', '/review the change'])('is neither the command %s nor what is sent behind one', async (command) => {
    const w = await opened(openCodeProfile)
    await w.say('/usr/bin/node says no')
    await w.say('/usr/bin/node says yes')
    await w.say(command)
    await w.say('behind')
    expect(w.sent()).toEqual(['/usr/bin/node says no', '/usr/bin/node says yes'])
    await w.answers('node', 'end_turn')
    expect(w.sent().slice(2)).toEqual([command])
    await w.answers(command, 'end_turn')
    expect(w.sent().at(-1)).toBe('behind')
    await w.session.dispose()
  })

  it('keeps its place behind one whose picture is still being read', async () => {
    const w = await opened(openCodeProfile)
    await w.say('first')
    w.session.send('look', PICTURE)
    w.session.send('and then')
    w.session.send('last look', PICTURE)
    await w.prompted('last look')
    expect(w.sent()).toEqual(['first', 'look', 'and then', 'last look'])
    await w.session.dispose()
  })

  it('whose picture is still being read as the turn ends opens the next turn, sent once', async () => {
    const w = await opened(openCodeProfile)
    await w.say('first', ONE)
    w.session.send('look', { id: TWO, ...PICTURE })
    w.peer.release('session/prompt', { result: { stopReason: 'end_turn' } })
    await w.prompted('look')
    w.session.send('last look', PICTURE)
    await w.prompted('last look')
    expect([w.sent(), w.turns(), w.reports]).toEqual([['first', 'look', 'last look'], ['working', 'end', 'working'], ['took 1', 'took 2']])
    await w.session.dispose()
  })

  it('whose picture is still being read at a Stop goes back and is never sent', async () => {
    const w = await opened(openCodeProfile)
    await w.say('first', ONE)
    w.session.send('look', { id: TWO, ...PICTURE })
    w.session.interrupt()
    w.peer.release('session/prompt', { result: { stopReason: 'cancelled' } })
    w.session.send('last look', PICTURE)
    await w.prompted('last look')
    expect([w.sent(), w.reports]).toEqual([['first', 'last look'], ['took 1', `dropped 2: ${STOPPED}`]])
    await w.session.dispose()
  })

  it('whose picture is still being read as the model refuses the turn runs after it', async () => {
    const refusalOf = () => ({ words: 'no money', limit: { reason: 'usage_limit' as const } })
    const w = await opened(() => ({ ...openCodeProfile(), shape: { ...openCodeProfile().shape, refusalOf } }))
    await w.say('first')
    await w.say('joined')
    w.session.send('look', PICTURE)
    w.peer.stderr.write('refused\n')
    await w.peer.next((m) => m.method === 'session/cancel')
    await quietFor(50)
    expect(w.sent()).toEqual(['first', 'joined'])
    await w.answers('', 'cancelled')
    await w.prompted('look')
    expect(w.turns()).toEqual(['working', 'error', 'working'])
    await w.session.dispose()
  })
})

describe('a message into the running turn of Antigravity', () => {
  const REFUSED = { code: -32603, message: "Can't add this prompt to session ses: the running prompt is waiting for a permission or question answer" }

  it('takes over from the one before, whose prompt is answered then with tokens of its own, and the last answer ends the turn', async () => {
    const w = await opened(antigravityProfile)
    for (const [text, id] of [['first', ONE], ['second', TWO], ['third', THREE]] as const) await w.say(text, id)
    expect([w.sent(), w.reports]).toEqual([['first', 'second', 'third'], ['took 1']])
    await w.answers('first', 'end_turn')
    expect(w.reports).toEqual(['took 1', 'took 2'])
    await w.answers('second', 'end_turn')
    expect([w.reports, w.turns()]).toEqual([['took 1', 'took 2', 'took 3'], ['working']])
    await w.answers('third', 'end_turn')
    expect([w.turns(), w.tokens(), w.session.turnInputs?.()]).toEqual([['working', 'end'], [10, 20, 30], [ONE, TWO, THREE]])
    await w.session.dispose()
  })

  it('counts as read when its own answer comes before that of the one before it', async () => {
    const w = await opened(antigravityProfile)
    for (const [text, id] of [['first', ONE], ['second', TWO], ['third', THREE]] as const) await w.say(text, id)
    for (const text of ['first', 'third', 'second']) await w.answers(text, 'end_turn')
    expect([w.turns(), w.reports.toSorted(), w.sent()]).toEqual([['working', 'end'], ['took 1', 'took 2', 'took 3'], ['first', 'second', 'third']])
    await w.session.dispose()
  })

  it('that is refused keeps its place and goes with the next message, or after the turn', async () => {
    const w = await opened(antigravityProfile)
    await w.say('first', ONE)
    await w.say('second', TWO)
    await w.answers('second', REFUSED)
    expect([w.sent(), w.turns(), w.session.queuedInputs?.()]).toEqual([['first', 'second'], ['working'], 1])
    await w.say('third', THREE)
    expect(w.sent()).toEqual(['first', 'second', 'second', 'third'])
    w.peer.release('session/prompt', { error: REFUSED }, 'second')
    await w.answers('third', REFUSED)
    await w.answers('first', 'end_turn')
    expect([w.turns(), w.sent(), w.reports]).toEqual([['working', 'end', 'working'], ['first', 'second', 'second', 'third', 'second', 'third'], ['took 1', 'took 2']])
    await w.session.dispose()
  })

  it('that is refused goes back at a Stop, and one that took over ends with the turn', async () => {
    const w = await opened(antigravityProfile)
    await w.say('first', ONE)
    await w.say('second', TWO)
    await w.answers('first', 'end_turn')
    await w.say('third', THREE)
    await w.stop()
    await w.answers('third', REFUSED)
    await w.answers('second', 'cancelled')
    expect([w.turns(), w.reports]).toEqual([['working', 'interrupted'], ['took 1', 'took 2', `dropped 3: ${STOPPED}`]])
    await w.session.dispose()
  })

  it('waits for the next session when the program dies before it was taken', async () => {
    const w = await opened(antigravityProfile)
    await w.say('first', ONE)
    await w.say('second', TWO)
    w.peer.exit(1)
    await settle()
    expect([w.turns(), w.reports]).toEqual([['working', 'error'], ['took 1']])
    await w.session.dispose()
    expect(w.reports).toEqual(['took 1', 'dropped 2: were still queued when the session closed'])
  })

  it('is not lost when the turn fails before it was taken', async () => {
    const w = await opened(antigravityProfile)
    await w.say('first', ONE)
    await w.say('second', TWO)
    await w.answers('first', { code: -32603, message: 'no' })
    await w.answers('second', 'end_turn')
    expect([w.turns(), w.reports, w.session.queuedInputs?.()]).toEqual([['working', 'end'], ['took 1', 'took 2'], 0])
    await w.session.dispose()
  })
})

describe('a message that waits for a pick of the model as its turn is stopped', () => {
  const PICKING = ['session/prompt', 'session/set_config_option']

  it.each(['before', 'after'])('is sent once, the pick answered %s the refused turn has ended', async (when) => {
    const refusalOf = () => ({ words: 'no money', limit: { reason: 'usage_limit' as const } })
    const w = await opened(() => ({ ...openCodeProfile(), shape: { ...openCodeProfile().shape, refusalOf } }), PICKING)
    await w.say('first', ONE)
    await w.say('joined', TWO)
    w.session.updateSettings?.({ model: 'other' })
    await w.say('second', THREE)
    w.peer.stderr.write('refused\n')
    await w.peer.next((m) => m.method === 'session/cancel')
    if (when === 'after') await w.answers('', 'cancelled')
    w.peer.release('session/set_config_option', { result: {} })
    await settle()
    if (when === 'before') await w.answers('', 'cancelled')
    expect([w.sent(), w.reports, w.turns()]).toEqual([['first', 'joined', 'second'], ['took 1', 'took 2', 'took 3'], ['working', 'error', 'working']])
    await w.session.dispose()
  })

  it('is sent once, and before the message to a question that stopped it', async () => {
    const w = await opened(grokProfile, PICKING)
    await w.say('first', ONE)
    void w.peer.ask('_x.ai/ask_user_question', { sessionId: 'ses', toolCallId: 'q', questions: [{ question: 'Which?', options: [{ label: 'A', description: 'a' }] }] })
    await settle()
    w.session.updateSettings?.({ model: 'other' })
    await w.say('mail', TWO)
    await w.say('person', THREE, { byPerson: true })
    await w.answers('first', 'cancelled')
    w.peer.release('session/set_config_option', { result: {} })
    await settle()
    expect([w.sent(), w.reports]).toEqual([['first', 'mail', 'person'], ['took 1', 'took 2']])
    await w.session.dispose()
  })
})

describe('a message Grok has not read', () => {
  it('goes back at a Stop, each asked for before the cancel, and one it has read does not', async () => {
    const w = await opened(grokProfile)
    await w.say('first', ONE)
    await w.say('second', TWO)
    await w.say('third', THREE)
    await w.reads('second')
    await w.stop()
    expect(w.asked()).toEqual([`remove {"sessionId":"ses","id":"${w.idOf('third')}","expectedVersion":0}`, 'cancel'])
    expect(w.reports).toEqual(['took 1', 'took 2'])
    await w.answers('third', 'cancelled')
    await w.answers('first', 'cancelled')
    expect([w.reports, w.turns()]).toEqual([['took 1', 'took 2', `dropped 3: ${STOPPED}`], ['working', 'interrupted']])
    await w.session.dispose()
  })

  it('that it keeps through a Stop runs, and is told as a turn with its message', async () => {
    const w = await opened(grokProfile)
    await w.say('first', ONE)
    await w.say('second', TWO)
    await w.stop()
    const asked = w.asked().length
    await w.runs(w.idOf('second'))
    await w.answers('first', 'cancelled')
    expect([w.reports, w.turns(), w.asked().length]).toEqual([['took 1', 'took 2'], ['working', 'interrupted', 'working'], asked])
    await w.session.dispose()
  })

  it('runs next when a message to an open question stops the turn, and is not stopped with it', async () => {
    const w = await opened(grokProfile)
    await w.say('first', ONE)
    await w.say('mail', TWO)
    void w.peer.ask('_x.ai/ask_user_question', { sessionId: 'ses', toolCallId: 'q', questions: [{ question: 'Which?', options: [{ label: 'A', description: 'a' }] }] })
    await settle()
    await w.say('neither', THREE, { byPerson: true })
    await w.runs(w.idOf('mail'))
    expect(w.asked()).toEqual(['cancel'])
    await w.answers('first', 'cancelled')
    expect([w.turns(), w.reports, w.sent()]).toEqual([['working', 'interrupted', 'working'], ['took 1', 'took 2'], ['first', 'mail', 'neither']])
    await w.session.dispose()
  })

  it('that Grok reads in a turn it began itself does not end that turn', async () => {
    const w = await opened(grokProfile)
    await w.say('first', ONE)
    await w.say('second', TWO)
    await w.runs('task-1')
    await w.answers('first', 'end_turn')
    await w.reads('second')
    expect([w.reports, w.turns()]).toEqual([['took 1', 'took 2'], ['working', 'end', 'working']])
    await w.ends('task-1')
    expect(w.turns().at(-1)).toBe('end')
    await w.session.dispose()
  })

  it('goes back at once when it refuses it', async () => {
    const w = await opened(grokProfile)
    await w.say('first', ONE)
    await w.say('second', TWO)
    await w.answers('second', { code: -32602, message: 'no' })
    expect([w.reports, w.turns()]).toEqual([['took 1', 'dropped 2: got no turn from Grok Build'], ['working']])
    await w.session.dispose()
  })

  it('that it gives back between two turns lets the one behind it run', async () => {
    const w = await opened(grokProfile)
    await w.say('first', ONE)
    await w.say('second', TWO)
    await w.answers('first', 'end_turn')
    await w.say('third', THREE)
    await w.answers('second', 'cancelled')
    expect([w.sent(), w.reports, w.turns()]).toEqual([['first', 'second', 'third'], ['took 1', 'dropped 2: got no turn from Grok Build', 'took 3'], ['working', 'end', 'working']])
    await w.session.dispose()
  })

  it('is one the host can tell from a read one, as it cannot for OpenCode', async () => {
    const [grok, openCode] = [await opened(grokProfile), await opened(openCodeProfile)]
    expect([grok, openCode].map((w) => w.session.tellsReads?.())).toEqual([true, false])
    await Promise.all([grok.session.dispose(), openCode.session.dispose()])
  })

  it('is asked for at a close, and is taken after all when it reads it first', async () => {
    const w = await opened(grokProfile, ['session/prompt', 'session/close'])
    await w.say('first', ONE)
    await w.say('second', TWO)
    await w.say('third', THREE)
    const closed = w.session.dispose()
    await settle()
    expect(w.asked().map((a) => a.split(' ')[0])).toEqual(['remove', 'remove', 'cancel'])
    await w.reads('second')
    await w.answers('third', 'cancelled')
    expect(w.reports).toEqual(['took 1', 'took 2'])
    w.peer.release('session/close', { result: {} })
    await closed
  })

  it('stops counting as held when its process dies, and nothing is sent again', async () => {
    const w = await opened(grokProfile)
    await w.say('first', ONE)
    await w.say('second', TWO)
    w.session.send('look', { id: THREE, ...PICTURE })
    w.peer.exit(1)
    await settle()
    expect([w.turns(), w.sent(), w.reports]).toEqual([['working', 'error'], ['first', 'second'], ['took 1']])
    await w.session.dispose()
    expect(w.reports).toEqual(['took 1', ...[2, 3].map((n) => `dropped ${n}: were still queued when the session closed`)])
  })
})

it('a turn says it is being stopped from the Stop to its end, so that no mail joins it', async () => {
  const w = await opened(openCodeProfile)
  await w.say('first')
  expect(w.session.stopping?.()).toBe(false)
  await w.stop()
  expect(w.session.stopping?.()).toBe(true)
  await w.say('second')
  expect(w.sent()).toEqual(['first'])
  await w.answers('first', 'cancelled')
  expect([w.session.stopping?.(), w.sent()]).toEqual([false, ['first', 'second']])
  await w.session.dispose()
})

describe("a message into the turn of Grok's goal", () => {
  it('waits while Grok sets the goal, is sent once when the goal begins, and is read in that turn', async () => {
    const w = await opened(grokProfile)
    await w.say('/goal make it', ONE)
    await w.say('second', TWO)
    expect(w.sent()).toEqual(['/goal make it'])
    await w.goal('active')
    await w.goal('active')
    expect(w.sent()).toEqual(['/goal make it', 'second'])
    await w.reads('second')
    await w.say('third', THREE)
    expect([w.sent(), w.reports, w.turns()]).toEqual([['/goal make it', 'second', 'third'], ['took 1', 'took 2'], ['working']])
    await w.session.dispose()
  })

  it('is sent once when the turn ends in the moment the goal begins', async () => {
    for (const endsFirst of [true, false]) {
      const w = await opened(grokProfile)
      await w.say('/goal make it', ONE)
      await w.say('second', TWO)
      const both = [() => w.answers('/goal make it', 'end_turn'), () => w.goal('active')]
      await Promise.all((endsFirst ? both : both.toReversed()).map((step) => step()))
      await w.goal('active')
      expect([w.goals(), w.sent()], `ends first: ${endsFirst}`).toEqual([['active', 'active'], ['/goal make it', 'second']])
      await w.session.dispose()
    }
  })

  it('comes back when a Stop is before the goal, which then sends nothing', async () => {
    const w = await opened(grokProfile)
    await w.say('/goal make it', ONE)
    await w.say('second', TWO)
    await w.stop()
    await w.goal('active')
    await w.say('third', THREE)
    expect([w.sent(), w.reports]).toEqual([['/goal make it'], ['took 1', `dropped 2: ${STOPPED}`]])
    await w.goal('user_paused')
    await w.answers('/goal make it', 'cancelled')
    expect([w.goals(), w.sent()]).toEqual([['active', 'paused'], ['/goal make it', 'third']])
    await w.session.dispose()
  })

  it.each([
    ['is a command', '/goal pause', 'active'],
    ['comes when the goal is paused', 'third', 'user_paused'],
    ['comes when the goal is done', 'third', 'complete'],
  ])('waits for the end of the turn, unlike the one before it, when it %s', async (_what, text, status) => {
    const w = await opened(grokProfile)
    await w.say('/goal make it', ONE)
    await w.goal('active')
    await w.say('second', TWO)
    await w.reads('second')
    await w.goal(status)
    await w.say(text, THREE)
    expect(w.sent()).toEqual(['/goal make it', 'second'])
    await w.answers('/goal make it', 'end_turn')
    expect(w.sent()).toEqual(['/goal make it', 'second', text])
    await w.session.dispose()
  })
})
