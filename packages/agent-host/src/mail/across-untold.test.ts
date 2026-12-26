import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { MailMoveParams, MailRowState } from '@cc/protocol'
import { CENTRALU, sessionAddress } from '../kernel/address.js'
import { DAY_MS } from '../kernel/time-constants.js'
import type { AcrossPeers } from './across-core.js'
import { HOST, NOW, at, hostWorld } from './host-mail.test-helpers.js'

const HUB = 'hub-bbbbbbbb'
const SWEEP_MS = 60_000
const M1 = at('m1.w1')
const M2 = at('m2.w2')
const ON_HUB = sessionAddress(HUB, 'h1')

const worlds: ReturnType<typeof hostWorld>[] = []
afterEach(() => {
  for (const w of worlds.splice(0)) w.stop()
})

type Call = { to: string; method: string; params: unknown }

async function world() {
  const w = hostWorld()
  worlds.push(w)
  const calls: Call[] = []
  const answers = new Map<string, () => Promise<unknown>>()
  const away = new Set<string>()
  const linked = new Set(['m1', 'm2'])
  const call = (to: string) => (method: string, params: unknown) => {
    calls.push({ to, method, params })
    return answers.get(`${to} ${method}`)?.() ?? Promise.resolve({ ok: true, messageId: 'x', to: 'x', address: 'x' })
  }
  const peer = (id: string) => ({ id, name: id, reachable: !away.has(id), call: call(id) })
  const peers: AcrossPeers = {
    selfName: () => 'Box',
    machine: (id) => (linked.has(id) ? { ...peer(id), mail: true } : undefined),
    machineIds: () => [...linked],
    hub: (id) => (id === HUB ? { ...peer(id), you: 'm7' } : undefined),
  }
  w.across.linkUp(peers)
  w.afterReady()
  const reads = vi.spyOn(w.store.mailbox.moves, 'acrossRows')
  const got = (to: string, method: string) => calls.filter((c) => c.to === to && c.method === method)
  const breaks = (to: string, method: string) => {
    answers.set(`${to} ${method}`, () => Promise.reject(new Error('the call timed out')))
    return () => answers.delete(`${to} ${method}`)
  }
  const answersWith = (to: string, method: string, answer: unknown) => void answers.set(`${to} ${method}`, () => Promise.resolve(answer))
  const holds = (to: string, method: string) => {
    let release = () => {}
    const held = new Promise<void>((r) => (release = r))
    answers.set(`${to} ${method}`, () => held)
    return () => {
      answers.delete(`${to} ${method}`)
      release()
    }
  }
  const askedFrom = (sender: string, text = 'Which branch?') => w.mailbox.send(sender, { to: at('b'), text, needsReply: true }).id
  const handled = (id: string) => w.mailbox.handled(at('b'), id)
  await w.advance(0)
  calls.length = 0
  reads.mockClear()
  const waiting = (): unknown[] => w.store.settings.list('mail.onwardRows', () => true).read()
  return { w, peers, calls, linked, away, reads, got, waiting, breaks, answersWith, holds, askedFrom, handled }
}

type World = Awaited<ReturnType<typeof world>>

const onward: MailRowState & { sender: string } = {
  messageId: `${HOST}.m_01JZZZZZZZZZZZZZZZZZZZZZZ1`, recipient: M2, sender: M1, deliveredAt: 1, readAt: null, settled: 'done', settledAt: 2, answerId: null, releasedAt: null, releasedWhy: null,
}

const WAYS: [string, string, string, (t: World) => unknown][] = [
  ['a receipt for a linked computer', 'm1', 'host.mailRows', (t) => t.handled(t.askedFrom(M1))],
  ['a receipt for a hub', HUB, 'hub.mailRows', (t) => t.handled(t.askedFrom(ON_HUB))],
  ['a handoff', 'm1', 'host.mailMove', (t) => t.w.across.movedAcross([{ from: at('b'), to: at('a'), ids: [t.askedFrom(M1)] }])],
  ['a receipt passed on between two linked computers', 'm1', 'host.mailRows', (t) => t.w.across.rows([onward], { machine: 'm2' })],
  ["Centralu's notice to a linked computer", 'm1', 'host.mail', (t) => t.w.mailbox.notice(M1, { body: 'The branch is gone.', facts: {} })],
  ["Centralu's notice to a hub", HUB, 'hub.mail', (t) => t.w.mailbox.notice(ON_HUB, { body: 'The branch is gone.', facts: {} })],
]

async function goesOutAtTheNextSweep(t: World, to: string, method: string, mend: () => void) {
  const [failed] = t.got(to, method)
  expect(failed).toBeDefined()
  mend()
  t.calls.length = 0
  await t.w.advance(SWEEP_MS - 1)
  expect(t.got(to, method)).toEqual([])
  await t.w.advance(1)
  expect(t.got(to, method)).toEqual([failed])
}

describe('what a computer in reach could not be told goes out again at the next sweep, with no mail changing (#3275)', () => {
  it.each(WAYS)('%s', async (_what, to, method, act) => {
    const t = await world()
    const mend = t.breaks(to, method)
    await act(t)
    await t.w.advance(0)
    await goesOutAtTheNextSweep(t, to, method, mend)
    t.reads.mockClear()
    await t.w.advance(3 * SWEEP_MS)
    expect(t.got(to, method)).toHaveLength(1)
    expect(t.reads).not.toHaveBeenCalled()
  })

  it('also when the comparison itself failed', async () => {
    const t = await world()
    const id = t.askedFrom(M1)
    await t.w.advance(0)
    t.calls.length = 0
    t.reads.mockImplementationOnce(() => {
      throw new Error('the database is locked')
    })
    t.handled(id)
    await t.w.advance(0)
    expect(t.got('m1', 'host.mailRows')).toEqual([])
    await t.w.advance(SWEEP_MS)
    expect(t.got('m1', 'host.mailRows')).toMatchObject([{ params: { rows: [{ messageId: id, settled: 'done' }] } }])
  })

  it('a handoff that fails while an older one is told to another computer', async () => {
    const t = await world()
    const handoff = (sender: string) => t.w.across.movedAcross([{ from: at('b'), to: at('a'), ids: [t.askedFrom(sender, `Which one for ${sender}?`)] }])
    const mends = [t.breaks('m1', 'host.mailMove'), t.breaks('m2', 'host.mailMove')]
    handoff(M1)
    handoff(M2)
    await t.w.advance(0)
    mends[0]!()
    const release = t.holds('m1', 'host.mailMove')
    await t.w.advance(SWEEP_MS)
    handoff(M2)
    await t.w.advance(0)
    mends[1]!()
    t.calls.length = 0
    release()
    await t.w.advance(SWEEP_MS)
    expect(new Set(t.got('m2', 'host.mailMove').flatMap((c) => (c.params as { ids: string[] }).ids)).size).toBe(2)
  })

  it.each(WAYS.filter(([, to]) => to === 'm1'))('%s that fails while a comparison is under way, which does not take the failure away', async (_what, to, method, act) => {
    const t = await world()
    const release = t.holds(HUB, 'hub.mailRows')
    t.handled(t.askedFrom(ON_HUB))
    await t.w.advance(0)
    expect(t.got(HUB, 'hub.mailRows')).toHaveLength(1)
    const mend = t.breaks(to, method)
    await act(t)
    await t.w.advance(0)
    release()
    await t.w.advance(0)
    await goesOutAtTheNextSweep(t, to, method, mend)
  })
})

it("a notice that waits for a computer is dropped at the next sweep once that is no longer linked, and never sent to one linked later under its id (#3275)", async () => {
  const t = await world()
  t.away.add('m1')
  t.w.mailbox.notice(M1, { body: 'The branch is gone.', facts: {} })
  await t.w.advance(SWEEP_MS)
  expect(t.w.store.mailbox.delivery.dueRecipients()).toEqual([M1])
  t.linked.delete('m1')
  await t.w.advance(SWEEP_MS)
  expect(t.w.store.mailbox.delivery.dueRecipients()).toEqual([])
  t.away.delete('m1')
  t.linked.add('m1')
  t.w.across.changed()
  await t.w.advance(0)
  expect(t.got('m1', 'host.mail')).toEqual([])
})

it('a sweep before this host knows its links leaves a waiting notice as it is', async () => {
  const t = await world()
  t.away.add('m1')
  t.w.mailbox.notice(M1, { body: 'The branch is gone.', facts: {} })
  await t.w.advance(0)
  t.w.stop()
  const again = hostWorld({ store: t.w.store })
  worlds.push(again)
  again.afterReady()
  await again.advance(SWEEP_MS)
  expect(again.store.mailbox.delivery.dueRecipients()).toEqual([M1])
})

it('what waits for a computer that is no longer linked is dropped, and never told to one linked later under its id (#3306)', async () => {
  const t = await world()
  t.away.add('m1')
  t.w.across.movedAcross([{ from: at('b'), to: at('a'), ids: [t.askedFrom(M1)] }])
  await t.w.across.rows([onward], { machine: 'm2' })
  await t.w.advance(0)
  expect(t.waiting()).toHaveLength(2)
  t.linked.delete('m1')
  await t.w.advance(SWEEP_MS)
  expect(t.waiting()).toEqual([])
  t.away.delete('m1')
  t.linked.add('m1')
  t.w.across.changed()
  await t.w.advance(SWEEP_MS)
  expect(t.got('m1', 'host.mailMove')).toEqual([])
})

it('a host that starts keeps the handoffs that wait, and one made before it knows its links, and tells them in order once it does (#3306)', async () => {
  const t = await world()
  const id = t.askedFrom(M1)
  t.away.add('m1')
  t.w.hooks.handOver?.('b', 'a', 'all', [])
  await t.w.advance(0)
  t.w.stop()
  const again = hostWorld({ store: t.w.store, clock: t.w.clock })
  worlds.push(again)
  again.afterReady()
  again.hooks.handOver?.('a', 'c', 'all', [])
  await again.advance(3 * SWEEP_MS)
  const moves = [{ from: at('b'), to: at('a'), ids: [id] }, { from: at('a'), to: at('c'), ids: [id] }]
  expect(t.waiting()).toEqual(moves.map((move) => ({ computer: 'm1', move })))
  t.away.delete('m1')
  again.across.linkUp(t.peers)
  await again.advance(0)
  expect(t.got('m1', 'host.mailMove').map((c) => c.params)).toEqual(moves)
  expect(t.waiting()).toEqual([])
})

describe('two comparisons never overlap (#3275)', () => {
  it('a change in the middle of one is told by a second one after it, with no sweep between', async () => {
    const t = await world()
    const [first, second] = [t.askedFrom(ON_HUB), t.askedFrom(M1, 'Which port?')]
    await t.w.advance(0)
    t.calls.length = 0
    const release = t.holds(HUB, 'hub.mailRows')
    t.handled(first)
    await t.w.advance(0)
    t.reads.mockClear()
    t.handled(second)
    void t.w.across.sync()
    await t.w.advance(0)
    expect(t.reads).not.toHaveBeenCalled()
    release()
    await t.w.advance(0)
    expect(t.reads).toHaveBeenCalledTimes(1)
    expect(t.got('m1', 'host.mailRows')).toMatchObject([{ params: { rows: [{ messageId: second, settled: 'done' }] } }])
  })
})

describe('a quiet minute reads no receipts (#3275)', () => {
  it('when the sweep removes nothing, and when it removes old mail', async () => {
    const t = await world()
    t.w.mailbox.notice(at('a'), { body: 'Old news.', facts: {}, delivered: true })
    const [old] = t.w.store.mailbox.messages.feedOf(CENTRALU, { limit: 1 })
    t.w.store.mailbox.delivery.markRead(at('a'), [old!.id], NOW)
    await t.w.advance(0)
    t.reads.mockClear()
    await t.w.advance(3 * SWEEP_MS)
    expect(t.w.store.mailbox.messages.message(old!.id)).toBeDefined()
    t.w.clock.t += 60 * DAY_MS
    await t.w.advance(SWEEP_MS)
    expect(t.w.store.mailbox.messages.message(old!.id)).toBeUndefined()
    await t.w.advance(SWEEP_MS)
    expect(t.reads).not.toHaveBeenCalled()
  })

  it('while a computer is away that has receipts waiting; it is told when it is back', async () => {
    const t = await world()
    t.away.add('m1')
    const id = t.askedFrom(M1)
    t.handled(id)
    await t.w.across.rows([onward], { machine: 'm2' })
    t.w.across.movedAcross([{ from: at('b'), to: at('a'), ids: [id] }])
    t.w.mailbox.notice(M1, { body: 'The branch is gone.', facts: {} })
    await t.w.advance(0)
    t.reads.mockClear()
    await t.w.advance(5 * SWEEP_MS)
    expect(t.reads).not.toHaveBeenCalled()
    expect(t.calls.filter((c) => c.to === 'm1')).toEqual([])
    t.away.delete('m1')
    t.w.across.changed()
    await t.w.advance(0)
    expect(new Set(t.calls.filter((c) => c.to === 'm1').map((c) => c.method))).toEqual(new Set(['host.mailRows', 'host.mailMove', 'host.mail']))
  })
})

describe('handoffs reach a computer in the order they happened (#3295)', () => {
  const FIRST = [at('b'), at('a')]
  const SECOND = [at('a'), at('c')]
  const THIRD = [at('c'), at('b')]
  const handoffs = async () => {
    const t = await world()
    const lines = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => lines.mockRestore())
    const id = t.askedFrom(M1)
    await t.w.advance(0)
    t.calls.length = 0
    const handOver = async (from: string, to: string) => {
      t.w.hooks.handOver?.(from, to, 'all', [])
      await t.w.advance(0)
    }
    const told = (to = 'm1') => t.got(to, 'host.mailMove').map((c) => (c.params as MailMoveParams)).map((p) => [p.from, p.to])
    const untoldLines = () => lines.mock.calls.map(String).filter((l) => l.includes('could not be told of a handoff'))
    return { ...t, id, handOver, told, untoldLines, receipts: () => t.got('m1', 'host.mailRows').flatMap((c) => (c.params as { rows: MailRowState[] }).rows) }
  }

  it('one that a computer refuses each minute drops none behind it, and the log says so each time', async () => {
    const t = await handoffs()
    const mend = t.breaks('m1', 'host.mailMove')
    await t.handOver('b', 'a')
    await t.handOver('a', 'c')
    await t.handOver('c', 'b')
    const before = t.untoldLines().length
    await t.w.advance(2 * SWEEP_MS)
    expect(t.untoldLines().slice(before)).toEqual([expect.stringContaining('told again later'), expect.stringContaining('told again later')])
    mend()
    t.calls.length = 0
    await t.w.advance(SWEEP_MS)
    expect(t.told()).toEqual([FIRST, SECOND, THIRD])
  })

  it('one that a computer answers with a refusal holds none back', async () => {
    const t = await handoffs()
    t.answersWith('m1', 'host.mailMove', { ok: false, why: 'not_allowed', text: 'No.' })
    await t.handOver('b', 'a')
    await t.handOver('a', 'c')
    expect(t.told()).toEqual([FIRST, SECOND])
  })

  it('a computer that does not answer holds back nothing for another one', async () => {
    const t = await handoffs()
    const other = t.askedFrom(M2, 'Which port?')
    await t.w.advance(0)
    t.breaks('m1', 'host.mailMove')
    await t.handOver('b', 'a')
    t.holds('m1', 'host.mailMove')
    await t.w.advance(SWEEP_MS)
    await t.handOver('a', 'c')
    t.w.mailbox.handled(at('c'), other)
    await t.w.advance(0)
    expect(t.told('m2')).toEqual([FIRST, SECOND])
    expect(t.got('m2', 'host.mailRows').at(-1)).toMatchObject({ params: { rows: [{ messageId: other, recipient: at('c'), settled: 'done' }] } })
  })

  it('a computer that does not answer a receipt holds back no handoff for another one, nor its retry (#3306)', async () => {
    const t = await handoffs()
    const other = t.askedFrom(M2, 'Which port?')
    await t.w.advance(0)
    t.holds('m2', 'host.mailRows')
    t.handled(other)
    await t.w.advance(0)
    const mend = t.breaks('m1', 'host.mailMove')
    await t.handOver('b', 'a')
    expect(t.told()).toEqual([FIRST])
    mend()
    await t.w.advance(SWEEP_MS)
    expect(t.told()).toEqual([FIRST, FIRST])
  })

  it('a receipt for mail whose handoff waits goes out after it, however long that takes', async () => {
    const t = await handoffs()
    const mend = t.breaks('m1', 'host.mailMove')
    await t.handOver('b', 'a')
    t.w.mailbox.handled(at('a'), t.id)
    const other = t.w.mailbox.send(M1, { to: at('a'), text: 'Which tag?', needsReply: true }).id
    t.w.mailbox.handled(at('a'), other)
    await t.w.advance(0)
    expect(t.receipts().map((r) => r.messageId)).toEqual([other])
    await t.w.advance(30 * SWEEP_MS)
    t.w.mailbox.notice(at('b'), { body: 'The branch is gone.', facts: {} })
    await t.w.advance(0)
    mend()
    t.calls.length = 0
    await t.w.advance(SWEEP_MS)
    expect(t.calls.map((c) => c.method)).toEqual(['host.mailMove', 'host.mailRows'])
    expect(t.receipts()).toMatchObject([{ messageId: t.id, recipient: at('a'), settled: 'done' }])
  })

  it('a computer that names no sender at all is told nothing, as it could only refuse that', async () => {
    const t = await handoffs()
    const sent = t.w.mailbox.sentAcross(at('b'), { id: `${HOST}.m_01JZZZZZZZZZZZZZZZZZZZZZZ2`, to: M1, text: 'Review this?', needsReply: true })
    t.w.store.mailbox.messages.repoint(sent.id, at('a'), null, { handedOver: true })
    await t.w.across.rows([{ ...onward, messageId: sent.id, recipient: M1, sender: '' }], { machine: 'm1' })
    await t.w.advance(0)
    expect(t.told()).toEqual([])
  })

  it('a computer that names an old sender is told once, and before a later handoff', async () => {
    const t = await handoffs()
    const sent = t.w.mailbox.sentAcross(at('b'), { id: `${HOST}.m_01JZZZZZZZZZZZZZZZZZZZZZZ2`, to: M1, text: 'Review this?', needsReply: true })
    const names = (sender: string) => t.w.across.rows([{ ...onward, messageId: sent.id, recipient: M1, sender, settled: null, settledAt: null }], { machine: 'm1' })
    t.w.store.mailbox.messages.repoint(sent.id, at('a'), null, { handedOver: true })
    const mend = t.breaks('m1', 'host.mailMove')
    await names(at('b'))
    await names(at('b'))
    await t.w.advance(0)
    t.w.store.mailbox.messages.repoint(sent.id, at('c'), null, { handedOver: true })
    t.w.across.movedAcross([{ from: at('a'), to: at('c'), ids: [sent.id] }])
    await t.w.advance(0)
    await names(at('b'))
    await names(at('made-up'))
    mend()
    t.calls.length = 0
    await t.w.advance(SWEEP_MS)
    expect(t.told()).toEqual([FIRST, SECOND])
  })
})
