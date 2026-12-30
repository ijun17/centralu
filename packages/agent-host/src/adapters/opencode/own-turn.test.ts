import { describe, expect, it } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { eventually } from '../../../../../tooling/test-timing.js'
import type { InputReports } from '../contract.js'
import { AcpAdapter } from '../acp/adapter.js'
import { FakeAcpPeer, INIT_RESULT } from '../acp/fake-peer.test-helpers.js'
import { openCodeProfile } from './index.js'

class FakeAdapter extends AcpAdapter {
  readonly tool = 'fake'
}

async function opened() {
  const peer = new FakeAcpPeer((method) => {
    if (method === 'initialize') return { result: INIT_RESULT }
    if (method === 'session/new') return { result: { sessionId: 'ses' } }
    return ['session/prompt', 'session/list', '_session/steering'].includes(method) ? { hold: true } : { result: {} }
  })
  const events: NormalizedEvent[] = []
  const profile = { ...openCodeProfile(), launch: async () => ({ command: 'fake', args: [] }), installedVersion: async () => '0' }
  const reports: string[] = []
  const inputs: InputReports = { took: (ids) => void reports.push(...ids), lost: () => {}, dropped: (ids) => void reports.push(...ids.map((id) => `not ${id}`)) }
  const session = await new FakeAdapter(profile, () => peer, 60_000).createSession({ sessionId: 's', cwd: '/work', projectTrusted: true, inputs }, (e) => void events.push(e))
  const count = (method: string) => peer.methods().filter((m) => m === method).length
  const seen = () => events.flatMap((e) => (e.type === 'turn_complete' ? ['end'] : e.type === 'state_change' ? [e.reason ?? e.state] : e.type === 'message_delta' ? [e.text] : []))
  return {
    peer,
    session,
    reports,
    count,
    crashed: () => eventually(() => events.some((e) => e.type === 'error')),
    takes: (outcome: string) => peer.release('_session/steering', { result: { outcome } }),
    log: (how: string, run: number, conversation = 'ses') => peer.stderr.write(`centralu-turn ${conversation} ${how} ${run}\n`),
    says: (text: string) => peer.update('ses', { sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text } }),
    asked: (times: number) => eventually(() => count('session/list') === times),
    lists: () => peer.release('session/list', { result: { sessions: [] } }),
    answers: () => peer.release('session/prompt', { result: { stopReason: 'end_turn' } }),
    saw: (...what: string[]) => eventually(() => JSON.stringify(seen()) === JSON.stringify(what)),
    prompts: () => peer.received.flatMap((m) => (m.method === 'session/prompt' ? [(m.params as { prompt: { text: string }[] }).prompt.at(-1)!.text] : [])),
  }
}

describe('a turn OpenCode begins itself (#3397)', () => {
  it('ends with the last thing it said, also when its log line comes first', async () => {
    const w = await opened()
    w.log('started', 1)
    await w.saw('working')
    w.log('succeeded', 4)
    await w.asked(1)
    w.says('done')
    w.lists()
    await w.saw('working', 'done', 'end')
    await w.session.dispose()
  })

  it('that begins while the one before it ends is a turn of its own', async () => {
    const w = await opened()
    w.log('started', 1)
    await w.saw('working')
    w.log('succeeded', 4)
    await w.asked(1)
    w.log('started', 5)
    await w.saw('working', 'end', 'working')
    w.lists()
    w.log('succeeded', 8)
    await w.asked(2)
    w.lists()
    await w.saw('working', 'end', 'working', 'end')
    await w.session.dispose()
  })

  it('is stopped by a command of our plugin, and nothing else is', async () => {
    const w = await opened()
    w.log('started', 1)
    await w.saw('working')
    w.session.interrupt()
    await eventually(() => w.prompts().length === 1)
    expect(w.prompts()).toEqual(['/centralu-stop'])
    w.log('interrupted', 4)
    await w.asked(1)
    w.answers()
    w.lists()
    await w.saw('working', 'interrupted')
    expect(w.count('session/cancel')).toBe(0)
    expect(w.prompts()).toHaveLength(1)
    await w.session.dispose()
  })

  it('is over once the stop is answered, also when no line told its end', async () => {
    const w = await opened()
    w.log('started', 1)
    await w.saw('working')
    w.session.interrupt()
    await eventually(() => w.prompts().length === 1)
    w.answers()
    await w.saw('working', 'interrupted')
    await w.session.dispose()
  })

  it('is not what the log says of a person’s turn or of a sub-agent’s', async () => {
    const w = await opened()
    w.session.send('go')
    await eventually(() => w.prompts().length === 1)
    w.log('started', 1)
    w.log('started', 1, 'child')
    w.log('succeeded', 4, 'child')
    w.log('succeeded', 4)
    w.answers()
    await w.saw('working', 'end')
    w.log('started', 5)
    await w.saw('working', 'end', 'working')
    expect(w.count('session/list')).toBe(0)
    await w.session.dispose()
  })

  it('is told once, also where a second folder is open and its copy of the plugin tells it too', async () => {
    const w = await opened()
    w.log('started', 4)
    w.log('started', 4)
    await w.saw('working')
    w.log('succeeded', 9)
    await w.asked(1)
    w.lists()
    await w.saw('working', 'end')
    w.log('started', 12)
    w.log('succeeded', 9)
    w.log('succeeded', 15)
    await w.asked(2)
    w.lists()
    await w.saw('working', 'end', 'working', 'end')
    await w.session.dispose()
  })
})

describe('a message OpenCode took into the running turn (#3397)', () => {
  async function joined() {
    const w = await opened()
    w.session.send('first', { id: 'a' })
    await eventually(() => w.prompts().length === 1)
    w.log('started', 2)
    w.log('delivered', 3)
    await new Promise((r) => setImmediate(r))
    w.session.send('second', { id: 'b' })
    await eventually(() => w.count('_session/steering') === 1)
    w.takes('injected')
    return w
  }

  it('is read once the model has it, and not before', async () => {
    const w = await joined()
    w.log('delivered', 5)
    await w.asked(1)
    expect(w.reports).toEqual(['a'])
    w.lists()
    await eventually(() => w.reports.length === 2)
    w.answers()
    await w.saw('working', 'end')
    expect(w.prompts()).toEqual(['first'])
    await w.session.dispose()
  })

  it('and did not give to the model before it ended opens the next turn, without its text a second time', async () => {
    const w = await joined()
    w.answers()
    await w.saw('working', 'end', 'working')
    expect([w.prompts(), w.reports]).toEqual([['first', ''], ['a', 'b']])
    await w.session.dispose()
  })

  it('goes with that turn when it is stopped', async () => {
    const w = await joined()
    w.session.interrupt()
    w.peer.release('session/prompt', { result: { stopReason: 'cancelled' } })
    await w.saw('working', 'interrupted')
    expect([w.prompts(), w.reports]).toEqual([['first'], ['a', 'b']])
    await w.session.dispose()
  })

  it('stays with OpenCode when its process ends, and is not given back to be sent again', async () => {
    const w = await joined()
    w.peer.exit(1)
    await w.crashed()
    await w.session.dispose()
    expect(w.reports).toEqual(['a', 'b'])
  })
})
