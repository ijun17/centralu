import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoredMessage } from '@cc/protocol'
import { MockPlatform } from '@cc/platform/mock'
import { HISTORY_PAGE } from './historyPages.js'
import { missingAt } from './historyGap.js'
import { fillKey } from './keepFilled.js'
import type { MissingPlace } from './state/conversation.js'
import { useStore } from './store.js'
import { resetStore, sessionInfo, windowOf } from './store.test-helpers.js'

const ID = 'box.far'
const CALL_LIMIT = 30_000
const LAST_STEP = 30_000
const FRAME = 16
const PAGE_SIZES = [1, 2, 6].flatMap((pages) => [-1, 0, 1].map((by) => pages * HISTORY_PAGE + by))
const SEEDS = 60
const STEPS = 40
const PLACES = ['top', 'gap'] as const
const s = () => useStore.getState()

const failure = (code: string, text: string) => Object.assign(new Error(text), { code })

function randomFrom(seed: number) {
  let state = seed
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { upTo: (n: number) => Math.floor(next() * n), pick: <T>(all: readonly T[]): T => all[Math.floor(next() * all.length)]! }
}

type Call = { older: boolean; queued: boolean; run: () => void; lose: () => void }

async function farSession() {
  const mock = new MockPlatform()
  const machine = await mock.machines.add({ name: 'Box', sshTarget: 'me@box' })
  mock.heldSessions.set(ID, sessionInfo(ID, { machine: machine.id, live: false }))
  return { mock, machine }
}

async function world(random: ReturnType<typeof randomFrom>) {
  const { mock, machine } = await farSession()
  mock.heldSessions.set('other', sessionInfo('other', { live: false }))
  const rows: StoredMessage[] = []
  const row = (seq: number): StoredMessage => ({ sessionId: ID, seq, role: 'user', kind: 'text', payload: { text: `line ${seq}` }, ts: seq })
  const store = (n: number) => {
    for (let i = 0; i < n; i++) rows.push(row(rows.length + 1))
    mock.heldMessages.set(ID, [...rows])
  }
  store(random.pick(PAGE_SIZES))

  const at = { host: 'answers' as 'answers' | 'silent' | 'refuses', connected: true, computer: true, olderMade: 0, newestMade: 0, olderOut: 0, mostOlderOut: 0, missed: 0, computerSaid: true }
  const calls = new Set<Call>()
  const real = mock.messages.load.bind(mock.messages)
  mock.messages.load = (p) => {
    if (p.sessionId !== ID || p.role) return real(p)
    if (p.beforeSeq === undefined) at.newestMade++
    else at.olderMade++
    return new Promise((resolve, reject) => {
      const over = (end: () => void) => () => {
        clearTimeout(limit)
        if (calls.delete(call)) end()
      }
      const limit = setTimeout(() => over(() => reject(failure('timeout', 'RPC timed out: messages.load')))(), CALL_LIMIT)
      const call: Call = {
        older: p.beforeSeq !== undefined,
        queued: !at.connected,
        lose: over(() => reject(failure('connection_lost', 'lost'))),
        run() {
          call.queued = false
          if (!at.computer) setTimeout(over(() => reject(new Error('Box is away'))), random.upTo(10_000))
          else if (at.host === 'refuses') over(() => reject(new Error('busy')))()
          else if (at.host === 'answers') {
            const page = real(p)
            setTimeout(over(() => resolve(page)), random.upTo(400))
          }
        },
      }
      calls.add(call)
      if (at.connected) call.run()
    })
  }

  const tellMissed = () => {
    mock.heldMessages.set(ID, rows.slice(0, rows.length - at.missed))
    for (const seq of rows.slice(rows.length - at.missed).map((r) => r.seq)) mock.emit({ type: 'user_message', sessionId: ID, seq, text: `line ${seq}` })
    at.missed = 0
  }
  const tellComputer = () => {
    if (at.computerSaid === at.computer) return
    at.computerSaid = at.computer
    mock.machinesList = [{ ...machine, status: at.computer ? 'connected' : 'unreachable', reach: { reachable: at.computer } }]
    if (!at.computer) return mock.emit({ type: 'machine_status', machine: mock.machinesList[0]! })
    const lost = at.missed > 60
    if (lost) at.missed = 1
    tellMissed()
    mock.emit({ type: 'machine_status', machine })
    mock.emit({ type: 'machine_resync', machineId: machine.id })
  }
  return {
    mock,
    at,
    calls,
    rows,
    write(n: number) {
      store(n)
      at.missed += n
      if (at.connected && at.computer) tellMissed()
    },
    drop() {
      if (!at.connected) return
      at.connected = false
      for (const call of [...calls]) if (!call.queued) call.lose()
      mock.setConnectionState('disconnected')
    },
    reconnect() {
      if (at.connected) return false
      at.connected = true
      const resync = at.computer && at.missed > 60
      if (resync) at.missed = 0
      mock.setConnectionState(resync ? 'resync_required' : 'connected')
      tellComputer()
      if (at.computer) tellMissed()
      for (const call of [...calls]) if (call.queued) call.run()
      return true
    },
    computerLeaves() {
      if (!at.computer) return
      at.computer = false
      if (at.connected) tellComputer()
    },
    computerReturns() {
      if (at.computer) return false
      at.computer = true
      if (at.connected) tellComputer()
      return at.connected
    },
  }
}

const isMissing = (place: MissingPlace) => !!missingAt(s(), ID, place)

function reader(at: Awaited<ReturnType<typeof world>>['at'], random: ReturnType<typeof randomFrom>) {
  const near = new Set<MissingPlace>()
  const leave = new Map<MissingPlace, () => void>()
  let onScreen = true
  const isOwed = (place: MissingPlace) => isMissing(place) && !(place === 'gap' && fillKey(ID, 'newest') in s().filling)
  const load = (place: MissingPlace) => async () => {
    at.mostOlderOut = Math.max(at.mostOlderOut, ++at.olderOut)
    try {
      await s().loadOlder(ID, place === 'gap' ? random.pick(['before', 'after'] as const) : undefined)
    } finally {
      await new Promise(requestAnimationFrame)
      at.olderOut--
    }
  }
  const draw = () => {
    for (const place of PLACES) {
      const drawnNear = onScreen && near.has(place) && isMissing(place)
      if (drawnNear && !leave.has(place)) {
        leave.set(place, () => {})
        leave.set(place, s().keepFilled(ID, place, load(place)))
      } else if (!drawnNear && leave.has(place)) {
        const go = leave.get(place)!
        leave.delete(place)
        go()
      }
    }
  }
  const stop = useStore.subscribe(draw)
  return {
    near,
    owes: () => (!onScreen ? null : !s().history[ID] ? ('newest' as const) : [...near].some(isOwed) ? ('older' as const) : null),
    goesTo(place: MissingPlace, isNear: boolean) {
      const owedBefore = near.has(place) && isOwed(place)
      if (isNear) near.add(place)
      else near.delete(place)
      draw()
      return onScreen && isNear && !owedBefore && isOwed(place)
    },
    looksAway() {
      onScreen = false
      s().focusSession('other')
      draw()
    },
    comesBack() {
      onScreen = true
      s().focusSession(ID)
      s().setStickToBottom(ID, false)
      if (!s().history[ID]) void s().loadHistory(ID)
      draw()
    },
    stop,
  }
}

const settle = () => vi.advanceTimersByTimeAsync(0)

function expectNoUnmarkedHole(newest: number) {
  const seqs = s().chat[ID]!.flatMap((row) => (row.storedSeq === undefined ? [] : [row.storedSeq]))
  const { gap, oldestSeq } = windowOf(ID)
  const jumps = seqs.slice(1).flatMap((seq, i) => (seq === seqs[i]! + 1 ? [] : [{ after: seqs[i]!, before: seq }]))
  expect(jumps).toEqual(gap ? [gap] : [])
  expect(seqs[0]).toBe(oldestSeq)
  expect(seqs.at(-1)).toBe(newest)
}

async function runs(seed: number) {
  const random = randomFrom(seed)
  const w = await world(random)
  if (random.upTo(4) === 0) w.computerLeaves()
  await s().attach(w.mock)
  const person = reader(w.at, random)
  person.comesBack()
  await vi.advanceTimersByTimeAsync(1_000)

  const isOut = (rows: 'older' | 'newest') => [...w.calls].some((call) => call.older === (rows === 'older'))
  const asked = (rows: 'older' | 'newest', since: { olderMade: number; newestMade: number }) => isOut(rows) || w.at[`${rows}Made`] > since[`${rows}Made`]
  const asksAtOnce = async (happens: () => boolean) => {
    const before = { ...w.at }
    if (!happens()) return
    await vi.advanceTimersByTimeAsync(FRAME + 1)
    const owed = person.owes()
    if (w.at.connected && w.at.computer && owed) expect(asked(owed, before), `the ${owed} rows are asked for at once`).toBe(true)
  }
  const passes = async (ms: number) => {
    const before = { ...w.at }
    const owed = person.owes()
    const waits = owed && !isOut(owed)
    await vi.advanceTimersByTimeAsync(ms)
    if (ms >= LAST_STEP && waits && person.owes() === owed) expect(asked(owed, before), `the ${owed} rows are asked for within 30 s`).toBe(true)
  }
  const steps: Record<string, () => Promise<void> | void> = {
    drop: w.drop,
    reconnect: () => asksAtOnce(w.reconnect),
    'computer leaves': w.computerLeaves,
    'computer returns': () => asksAtOnce(w.computerReturns),
    'host answers': () => void (w.at.host = 'answers'),
    'host is silent': () => void (w.at.host = 'silent'),
    'host refuses': () => void (w.at.host = 'refuses'),
    'near the top': () => asksAtOnce(() => person.goesTo('top', true)),
    'far from the top': () => void person.goesTo('top', false),
    'near the gap': () => asksAtOnce(() => person.goesTo('gap', true)),
    'far from the gap': () => void person.goesTo('gap', false),
    jump: () => s().goToRow(ID, 1 + random.upTo(w.rows.length)),
    'live row': () => w.write(1),
    'many rows': () => w.write(150 + random.upTo(150)),
    'a second drop before the first loss is read': () => {
      for (const live of [1, 101 + random.upTo(50)]) {
        w.drop()
        w.write(150)
        w.reconnect()
        w.write(live)
      }
    },
    'looks away': person.looksAway,
    'comes back': person.comesBack,
    'a moment': () => passes(random.upTo(500)),
    'some seconds': () => passes(random.upTo(10_000)),
    'half a minute': () => passes(LAST_STEP + 2 * FRAME),
  }
  const done = w.at.computer ? [] : ['opened with the computer away']
  try {
    for (let i = 0; i < STEPS; i++) {
      const step = random.pick(Object.keys(steps))
      done.push(step)
      await steps[step]!()
      expect(w.at.mostOlderOut, 'loads of older rows out at once').toBeLessThan(2)
    }

    done.push('host answers again, unannounced')
    w.at.host = 'answers'
    w.reconnect()
    w.computerReturns()
    person.comesBack()
    await vi.advanceTimersByTimeAsync(CALL_LIMIT + LAST_STEP + 60_000)
    expect([...person.near].filter(isMissing), 'near places still missing').toEqual([])
    expectNoUnmarkedHole(w.rows.length)

    done.push('both near')
    for (const place of PLACES) person.goesTo(place, true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(s().chat[ID]!.map((row) => row.storedSeq)).toEqual(w.rows.map((row) => row.seq))
    expect(s().filling).toEqual({})
  } catch (e) {
    throw new Error(`seed ${seed}: ${done.join(', ')}`, { cause: e })
  } finally {
    person.stop()
    person.looksAway()
  }
}

beforeEach(() => {
  resetStore()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal('requestAnimationFrame', (draw: () => void) => setTimeout(draw, FRAME))
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a place with missing messages that is near the view (#3170)', () => {
  it('is filled once the host answers again, without a press, whatever happened before', async () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      resetStore()
      await runs(seed)
    }
  })

  async function nearTop(load: () => Promise<void>) {
    const { mock } = await farSession()
    await s().attach(mock)
    useStore.setState({ held: { [ID]: [{ from: 101, to: 200 }] }, history: { [ID]: { loading: false } } })
    return { mock, leave: s().keepFilled(ID, 'top', load) }
  }
  const said = () => s().filling[fillKey(ID, 'top')]

  it('is asked for after 1 s, 5 s and then every 30 s, and the reason is said from the third failure in a row', async () => {
    const load = vi.fn().mockRejectedValue(failure('timeout', 'RPC timed out: messages.load'))
    const { leave } = await nearTop(load)
    const reason = { reason: 'no answer yet', raw: 'RPC timed out: messages.load' }
    for (const [wait, words] of [[0, null], [1_000, null], [5_000, reason], [30_000, reason], [30_000, reason], [30_000, reason]] as const) {
      const before = load.mock.calls.length
      if (wait) await vi.advanceTimersByTimeAsync(wait - 1)
      expect(load).toHaveBeenCalledTimes(before)
      await vi.advanceTimersByTimeAsync(wait ? 1 : 0)
      expect(load).toHaveBeenCalledTimes(wait ? before + 1 : 1)
      expect(said()).toEqual(words)
    }
    leave()
    await settle()
    expect(s().filling).toEqual({})
    await vi.advanceTimersByTimeAsync(60_000)
    expect(load).toHaveBeenCalledTimes(6)
  })

  it.each([
    ['the connection', (mock: MockPlatform) => { mock.setConnectionState('disconnected'); mock.setConnectionState('connected') }],
    ['the computer', (mock: MockPlatform) => {
      const machine = mock.machinesList[0]!
      mock.emit({ type: 'machine_status', machine: { ...machine, status: 'unreachable', reach: { reachable: false } } })
      mock.emit({ type: 'machine_status', machine })
    }],
  ])('is asked for at once when %s is back, and from 1 s on again', async (_what, back) => {
    const load = vi.fn().mockRejectedValue(new Error('down'))
    const { mock, leave } = await nearTop(load)
    await vi.advanceTimersByTimeAsync(36_000)
    const before = load.mock.calls.length
    expect(said()).toEqual({ reason: null, raw: 'down' })
    let fail!: (e: Error) => void
    load.mockReturnValueOnce(new Promise((_, no) => (fail = no)))
    back(mock)
    await settle()
    expect(load).toHaveBeenCalledTimes(before + 1)
    expect(said()).toBeNull()
    fail(new Error('down'))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(load).toHaveBeenCalledTimes(before + 2)
    expect(said()).toBeNull()
    leave()
  })

  it('is asked for at once when the connection is back while a failed load is still ending', async () => {
    let fail!: (e: Error) => void
    const load = vi.fn(() => new Promise<void>((_, no) => (fail = no)))
    const { mock, leave } = await nearTop(load)
    mock.setConnectionState('disconnected')
    mock.setConnectionState('connected')
    fail(failure('connection_lost', 'lost'))
    await settle()
    expect(load).toHaveBeenCalledTimes(2)
    fail(new Error('down'))
    await vi.advanceTimersByTimeAsync(999)
    expect(load).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(load).toHaveBeenCalledTimes(3)
    leave()
    fail(new Error('down'))
    await settle()
  })

  it('waits while a jump loads, and is asked for as soon as that has failed', async () => {
    const { mock } = await farSession()
    await s().attach(mock)
    useStore.setState({ held: { [ID]: [{ from: 101, to: 200 }] }, history: { [ID]: { loading: false } } })
    const fails: ((e: Error) => void)[] = []
    mock.messages.load = () => new Promise((_, no) => fails.push(no))
    void s().loadHistoryAt(ID, 40)
    const load = vi.fn(async () => useStore.setState({ history: {} }))
    const leave = s().keepFilled(ID, 'top', load)
    await settle()
    expect(load).not.toHaveBeenCalled()
    for (const fail of fails) fail(new Error('down'))
    await settle()
    expect(load).toHaveBeenCalledTimes(1)
    leave()
  })

  it('has one load out, also when the person leaves and comes back while it is', async () => {
    let land!: () => void
    const load = vi.fn(() => new Promise<void>((r) => (land = r)))
    const { leave } = await nearTop(load)
    leave()
    const again = s().keepFilled(ID, 'top', load)
    await settle()
    expect(load).toHaveBeenCalledTimes(1)
    land()
    await settle()
    expect(load).toHaveBeenCalledTimes(2)
    again()
  })
})
