import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NormalizedEvent, StoredMessage } from '@cc/protocol'
import { MockPlatform } from '@cc/platform/mock'
import { holdsRow } from './heldRows.js'
import { GAP_ROW, missingAt, withGapRow } from './historyGap.js'
import { useStore } from './store.js'
import { resetStore, sessionInfo } from './store.test-helpers.js'

const ID = 'box.read'
const STEPS = ['live', 'live', 'many', 'late piece', 'told the other way round', 'write', 'arrives', 'synced', 'drop', 'back', 'computer', 'open', 'open', 'leave', 'read again', 'older', 'above the gap', 'below the gap', 'jump', 'jump', 'jump ends', 'scroll up', 'to the end', 'answer', 'answer', 'answer', 'newest answer'] as const
type Step = readonly [(typeof STEPS)[number], number]
type Order = { stored: number; steps: Step[] }
const SEED = Number(process.env.CC_PROPERTY_SEED ?? 1)
const ORDERS = Number(process.env.CC_PROPERTY_RUNS ?? 300)
const LENGTH = 16
const UNDRAWN = new Set<string>(['tool_result', 'app_view'])

const s = () => useStore.getState()
const settle = async (turns = 3) => {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r))
}

function random(seed: number) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

beforeEach(() => {
  resetStore()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

type Call = { answer: () => void; lose: () => void }

async function world(stored: number) {
  const mock = new MockPlatform()
  const machine = await mock.machines.add({ name: 'Box', sshTarget: 'me@box' })
  mock.heldSessions.set(ID, sessionInfo(ID, { machine: machine.id, live: false, lastSeq: stored }))
  mock.heldSessions.set('other', sessionInfo('other', { live: false }))
  const rows: StoredMessage[] = []
  let connected = true
  let missed = false
  const calls: Call[] = []
  const queued: (() => void)[] = []
  const answersAtOnce = { on: false }
  mock.messages.load = ({ sessionId, beforeSeq = Infinity, role, limit = 200 }) =>
    new Promise((resolve, reject) => {
      const send = () => {
        const page = sessionId === ID ? rows.filter((r) => r.seq < beforeSeq && (!role || r.role === role)).slice(-limit) : []
        const call: Call = { answer: () => resolve(page), lose: () => reject(lost()) }
        if (answersAtOnce.on) call.answer()
        else calls.push(call)
      }
      if (connected) send()
      else queued.push(send)
    })
  const unsent: { inputId: string; lose: () => void }[] = []
  const lost = () => Object.assign(new Error('lost'), { code: 'connection_lost' })
  mock.agents.send = ({ id }) => new Promise((_, reject) => void unsent.push({ inputId: id!, lose: () => reject(lost()) }))
  mock.agents.sent = async ({ id }) => ({ seq: rows.find((r) => (r.payload as { inputId?: string }).inputId === id)?.seq ?? null })

  const openCalls: { callId: string; seq: number }[] = []
  const replies: { seq: number; text: string }[] = []
  let toldLast: (() => void)[] | null = null
  const emit = (e: object, heard: boolean) => {
    if (toldLast) return void toldLast.push(() => tell(e, heard))
    tell(e, heard)
  }
  const tell = (e: object, heard: boolean) => {
    if (connected && heard) s().dispatchEvent({ sessionId: ID, ...e } as NormalizedEvent)
    else missed = true
  }
  const store = (role: StoredMessage['role'], kind: StoredMessage['kind'], payload: object) => {
    const seq = rows.length + 1
    rows.push({ sessionId: ID, seq, role, kind, payload, ts: seq })
    return seq
  }
  const row = (pick: number, heard = true) => {
    if (pick < 0.25 && openCalls.length) {
      const { callId } = openCalls.shift()!
      return emit({ type: 'tool_result', callId, ok: true, summary: 'done', seq: store('system', 'tool_result', { callId, ok: true, summary: 'done' }) }, heard)
    }
    if (pick < 0.3) {
      const view = { callId: 'view', appId: 'a', projectId: null, tool: 't', phase: 'rejected' }
      return emit({ type: 'miniapp_view', ...view, seq: store('system', 'app_view', view) }, heard)
    }
    if (pick < 0.5) {
      const callId = `c${rows.length + 1}`
      const summary = { tool: 'Read', title: callId, paths: [] }
      const seq = store('system', 'tool_call', { callId, summary })
      openCalls.push({ callId, seq })
      return emit({ type: 'tool_call', callId, summary, seq }, heard)
    }
    if (pick < 0.7) {
      const text = `reply ${rows.length + 1} `
      const seq = store('assistant', 'text', { text })
      replies.push({ seq, text })
      return emit({ type: 'message_delta', role: 'assistant', text, seq, storedTextLength: text.length }, heard)
    }
    const text = `line ${rows.length + 1}`
    emit({ type: 'user_message', text, seq: store('user', 'text', { text }) }, heard)
  }
  const many = (n: number, x: number, heard = true) => {
    for (let i = 0; i < n; i++) row((x * 97 + i * 0.37) % 1, heard)
  }
  const arrives = () => {
    const sent = unsent.shift()
    if (!sent) return
    const said = { text: 'written', inputId: sent.inputId }
    emit({ type: 'user_message', ...said, seq: store('user', 'text', said) }, true)
  }
  const back = () => {
    if (connected) return
    connected = true
    mock.setConnectionState(missed ? 'resync_required' : 'connected')
    missed = false
    for (const send of queued.splice(0)) send()
  }
  const take = (i: number) => calls.splice(i, 1)[0]?.answer()
  const load = (edge?: 'before' | 'after') => s().loadOlder(ID, edge).catch(() => {})
  const steps: Record<Step[0], (x: number) => unknown> = {
    live: (x) => many(1 + Math.floor(x * 5), x),
    many: (x) => many(101 + Math.floor(x * 80), x),
    'late piece': (x) => {
      const reply = replies[Math.floor(x * replies.length)]
      if (!reply) return
      reply.text += 'more '
      rows[reply.seq - 1] = { ...rows[reply.seq - 1]!, payload: { text: reply.text } }
      if (connected) emit({ type: 'message_delta', role: 'assistant', text: 'more ', seq: reply.seq, storedTextLength: reply.text.length }, true)
    },
    'told the other way round': (x) => {
      const events: (() => void)[] = (toldLast = [])
      many(2, x)
      toldLast = null
      for (const event of events.reverse()) event()
    },
    write: () => connected && void s().send(ID, 'written'),
    arrives,
    synced: (x) => {
      many(1 + Math.floor(x * 150), x, false)
      if (connected) {
        missed = false
        emit({ type: 'history_synced', added: 1 }, true)
      }
    },
    drop: (x) => {
      if (!connected) return
      connected = false
      const waiting = [...calls.splice(0), ...unsent]
      if (x < 0.5) arrives()
      unsent.length = 0
      for (const { lose } of waiting) lose()
      mock.setConnectionState('disconnected')
    },
    back,
    computer: (x) => {
      if (!connected) return
      emit({ type: 'machine_status', machine: { ...machine, status: 'unreachable', reach: { reachable: false } } }, true)
      for (const call of calls.splice(0)) call.lose()
      many(1 + Math.floor(x * 220), x, false)
      missed = false
      if (x < 0.5) row(x)
      emit({ type: 'machine_status', machine }, true)
      emit({ type: 'machine_resync', machineId: machine.id }, true)
    },
    open: () => s().focusSession(ID),
    leave: () => s().focusSession('other'),
    'read again': () => void s().loadHistory(ID, { rowsChanged: true }),
    older: () => void load(),
    'above the gap': () => void load('after'),
    'below the gap': () => void load('before'),
    jump: (x) => rows.length && s().goToRow(ID, 1 + Math.floor(x * rows.length)),
    'jump ends': () => s().searchTargets[ID] && s().clearSearchTarget(ID, s().searchTargets[ID]!.at),
    'scroll up': () => s().setStickToBottom(ID, false),
    'to the end': () => s().setStickToBottom(ID, true),
    answer: (x) => take(Math.floor(x * calls.length)),
    'newest answer': () => take(calls.length - 1),
  }

  many(stored, 0.3, false)
  missed = false
  await s().attach(mock)
  await settle()
  return {
    rows,
    steps,
    async comesToRest() {
      back()
      while (unsent.length) arrives()
      answersAtOnce.on = true
      s().focusSession(ID)
      s().setStickToBottom(ID, false)
      for (let i = 0; i < 6; i++) {
        for (const call of calls.splice(0)) call.answer()
        await settle()
        if (!s().history[ID]) void s().loadHistory(ID)
        await vi.advanceTimersByTimeAsync(1_000)
      }
    },
    async scrollsThroughAll() {
      const lineDrawn = () => withGapRow(s().chat[ID] ?? [], missingAt(s(), ID, 'gap')).includes(GAP_ROW)
      for (let i = 0; i < 50 && (missingAt(s(), ID, 'top') || lineDrawn()); i++) await load(lineDrawn() ? (['before', 'after'] as const)[i % 2] : undefined)
    },
  }
}

const drawn = () => (s().chat[ID] ?? []).flatMap((it) => (it.storedSeq === undefined ? [] : [it.storedSeq]))

async function lacks({ stored, steps }: Order): Promise<string | null> {
  resetStore()
  const w = await world(stored)
  for (const [i, [step, x]] of steps.entries()) {
    w.steps[step](x)
    await settle()
    const seqs = drawn()
    if (seqs.some((seq, at) => at > 0 && seq <= seqs[at - 1]!)) return `step ${i} (${step}): rows out of order`
    const held = s().held[ID] ?? []
    const wrong = s().history[ID] && w.rows.find(({ seq, kind }) => !UNDRAWN.has(kind) && seqs.includes(seq) !== holdsRow(held, seq))
    if (wrong) return `step ${i} (${step}): row ${wrong.seq} is ${seqs.includes(wrong.seq) ? 'drawn and not held' : 'held and not drawn'}`
  }
  await w.comesToRest()
  await w.scrollsThroughAll()
  const chat = s().chat[ID] ?? []
  const own = w.rows.filter((r) => !UNDRAWN.has(r.kind)).map((r) => r.seq)
  const seqs = drawn()
  const missing = own.filter((seq) => !seqs.includes(seq))
  if (missing.length) return `${missing.length} of ${own.length} rows cannot be reached: ${missing[0]} to ${missing.at(-1)}`
  if (seqs.length !== own.length) return `${seqs.length} rows drawn for ${own.length}`
  if (chat.some((it) => it.kind === 'user' && it.pending)) return 'a message that arrived still waits'
  return null
}

async function shortest(order: Order): Promise<{ steps: Step[]; what: string } | null> {
  let what = await lacks(order)
  if (what === null) return null
  let steps = order.steps
  for (let i = 0; i < steps.length; ) {
    const fewer = steps.filter((_, at) => at !== i)
    const still = await lacks({ ...order, steps: fewer })
    if (still === null) i++
    else [steps, what] = [fewer, still]
  }
  return { steps, what }
}

it('every row can be reached by scrolling, whatever order pages, live rows, cuts and losses come in (#3329)', async () => {
  const broken: string[] = []
  for (let seed = SEED; seed < SEED + ORDERS; seed++) {
    const next = random(seed)
    const order = { stored: [0, 60, 100, 350][Math.floor(next() * 4)]!, steps: Array.from({ length: LENGTH }, (): Step => [STEPS[Math.floor(next() * STEPS.length)]!, next()]) }
    const found = await shortest(order)
    if (found) broken.push(`seed ${seed}, ${order.stored} rows stored, ${found.steps.map(([step]) => step).join(', ')}: ${found.what}`)
  }
  expect(broken).toEqual([])
})
