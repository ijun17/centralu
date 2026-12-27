import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RpcMethods, type NormalizedEvent, type RpcMethodName } from '@cc/protocol'
import { parseRpcResult } from '@cc/protocol/client'
import { MockPlatform } from '@cc/platform/mock'
import { temporaryFolder } from '../packages/agent-host/src/adapters/frames/replay.test-helpers.js'
import { forAll, type Rng } from '../packages/agent-host/src/property.test-helpers.js'
import { claudeSdk, olderClaude, standing, tellsTo, tools } from '../packages/agent-host/src/sessions/message-fate.test-helpers.js'
import { SLOW } from './test-timing.js'
import { useStore } from '../packages/ui/src/store/store.js'
import { resetStore } from '../packages/ui/src/store/store.test-helpers.js'

vi.mock('../packages/agent-host/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs', async (original) => ({ ...(await original<object>()), ...claudeSdk() }))
vi.mock('../packages/agent-host/src/adapters/codex/client.js', async () => ({ CodexClient: (await import('../packages/agent-host/src/sessions/message-fate.test-helpers.js')).CodexServer }))

const { ClaudeAdapter } = await import('../packages/agent-host/src/adapters/claude/index.js')
const { CLAUDE_CLI } = await import('../packages/agent-host/src/adapters/claude/recorded.test-helpers.js')
const { CodexAdapter } = await import('../packages/agent-host/src/adapters/codex/index.js')
const { NO_GIT } = await import('../packages/agent-host/src/adapters/codex/no-git.test-helpers.js')
const { Store } = await import('../packages/agent-host/src/dev-services/store.js')
const { createRpcHandler } = await import('../packages/agent-host/src/rpc.js')
const { testHost } = await import('../packages/agent-host/src/test-host.js')
const { trustedProject } = await import('../packages/agent-host/src/sessions/trusted-project.test-helpers.js')

const RULES = {
  once: 'a message is stored once under its id',
  tool: 'an id reaches the tool at most once',
  order: 'messages are stored and taken in the order written',
  stands: 'a stored message stands once in the window',
  screen: 'the window shows a row where its stored number belongs, and what still waits in the order written',
  said: 'a message that is not stored comes back as a draft, and no other does',
} as const

const TOOLS = ['claude', 'older claude', 'codex'] as const
const OWN = ['say', 'say', 'same', 'same', 'again', 'again', 'take', 'take', 'take', 'end', 'stop', 'crash', 'restart', 'let go', 'let go', 'page', 'rest'] as const
const LINE = [...Array<'reach'>(6).fill('reach'), ...Array<'answer'>(5).fill('answer'), ...Array<'connect'>(6).fill('connect'), 'drop', 'drop', 'kill', 'leave'] as const
const SESSIONS = 24
const LENGTH = 24
const PLAYS = 8

type Play = { seed: number; line: (typeof LINE)[number][]; own: (typeof OWN)[number][][]; picks: number[] }
type Sent = { sessionId: string; id: string; after: number; text: string }

const settle = async (turns = 6) => {
  for (let i = 0; i < turns; i++) await new Promise((r) => setImmediate(r))
}

class Wire {
  private up = true
  private waiting: (() => void)[] = []
  private out: (() => void)[] = []
  private readonly back: { answer: boolean; hear: () => void }[] = []
  private readonly open = new Set<(e: Error) => void>()
  private run = 0
  constructor(private readonly host: () => (method: string, params: unknown) => Promise<unknown>) {}

  call<T>(method: RpcMethodName, params: unknown): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const send = () => {
        this.open.add(reject)
        const run = this.run
        const answer = (hear: () => void) => {
          if (run === this.run) this.back.push({ answer: true, hear: () => (this.open.delete(reject), hear()) })
        }
        this.out.push(() => {
          this.host()(method, structuredClone(params)).then(
            (value) => answer(() => resolve(parseRpcResult(method, JSON.parse(JSON.stringify(value))) as T)),
            (e: Error) => answer(() => reject(e)),
          )
        })
      }
      if (this.up) send()
      else this.waiting.push(send)
    })
  }
  event(e: NormalizedEvent): void {
    this.back.push({ answer: false, hear: () => useStore.getState().dispatchEvent(structuredClone(e)) })
  }
  reach(): void {
    for (const go of this.out.splice(0)) go()
  }
  answer(): void {
    if (this.up) for (const { hear } of this.back.splice(0)) hear()
  }
  drop(mock: MockPlatform): void {
    if (!this.up) return
    this.up = false
    this.run++
    this.out = []
    this.back.splice(0, this.back.length, ...this.back.filter((b) => !b.answer))
    mock.setConnectionState('disconnected')
    const lost = [...this.open]
    this.open.clear()
    for (const reject of lost) reject(Object.assign(new Error('Connection lost'), { code: 'connection_lost' }))
  }
  connect(mock: MockPlatform, otherHost: boolean): void {
    if (this.up) return
    this.up = true
    if (otherHost) this.back.length = 0
    for (const send of this.waiting.splice(0)) send()
    mock.setConnectionState(otherHost ? 'resync_required' : 'connected')
  }
  get still(): boolean {
    return this.out.length === 0 && this.back.length === 0 && this.open.size === 0
  }
}

let place: ReturnType<typeof temporaryFolder>
beforeEach(() => {
  resetStore()
  olderClaude.clear()
  place = temporaryFolder('cc-ids-')
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
  place.remove()
})

const s = () => useStore.getState()
const count = (texts: readonly string[], text: string) => texts.filter((t) => t === text).length

async function play({ seed, line, own, picks }: Play): Promise<{ broken: string[]; stored: number; back: number; again: number; took: Record<string, number> }> {
  const store = new Store()
  const taken: string[] = []
  const closing = new Map<string, Promise<void>>()
  const release = new Map<string, () => void>()
  const heardBack = new Map<string, string[]>()
  tellsTo({ took: (_, id) => void taken.push(id), lost: () => {}, closing })

  const start = () => {
    const adapters = new Map([new ClaudeAdapter({ ...CLAUDE_CLI, retryDelay: () => 0 }), new CodexAdapter({ git: NO_GIT })].map(standing).map((a) => [a.tool, a] as const))
    const running = { gone: false }
    const host = testHost(store, adapters, (e) => {
      if (!running.gone) wire.event(e)
    })
    return { host, running, rpc: createRpcHandler(host, adapters) }
  }
  let now = start()
  const killed: { host: typeof now.host; waits: (() => void)[] }[] = []
  const wire = new Wire(() => async (method, params) => {
    const id = method === 'agents.send' ? RpcMethods['agents.send'].params.parse(params).id! : ''
    underWay.add(id)
    return now.rpc(method, params).finally(() => underWay.delete(id))
  })

  const sent: Sent[] = []
  const underWay = new Set<string>()
  const mock = new MockPlatform()
  mock.agents.send = async (p) => {
    sent.push({ sessionId: p.sessionId, id: p.id!, after: p.after!, text: p.text })
    await wire.call('agents.send', p)
  }
  mock.agents.sent = (p) => wire.call('agents.sent', p)
  mock.messages.load = (p) => wire.call('messages.load', RpcMethods['messages.load'].params.parse(p))
  mock.sessions.list = async () => now.host.table.listSessions()

  const project = await trustedProject(now.host, place.path)
  const ids: string[] = []
  for (let i = 0; i < SESSIONS; i++) {
    const tool = TOOLS[i % TOOLS.length]!
    const { id } = await now.host.starts.createSession({ projectId: project.id, cwd: place.path, tool: tool === 'codex' ? 'codex' : 'claude', permissionPreset: 'ask' })
    if (tool === 'older claude') olderClaude.add(id)
    ids.push(id)
  }
  await s().attach(mock)
  const { dispatchEvent } = s()
  useStore.setState({
    dispatchEvent: (e, id) => {
      if (e.type === 'notice' && e.undelivered && e.sessionId) heardBack.set(e.sessionId, [...(heardBack.get(e.sessionId) ?? []), ...e.undelivered])
      dispatchEvent(e, id)
    },
  })

  const letGo = (id: string) => {
    release.get(id)?.()
    release.delete(id)
    closing.delete(id)
  }
  const storedOf = (id: string) => store.messages.loadUserRowsFrom(id, 0).map((r) => ({ seq: r.seq, ...(r.payload as { text: string; inputId: string }) }))
  let again = 0
  let otherHost = false
  const ownStep = (id: string, step: (typeof OWN)[number], pick: number) => {
    const tool = tools.get(id)
    switch (step) {
      case 'say': return void s().send(id, `words-${sent.length}`)
      case 'same': return void s().send(id, 'the same words')
      case 'take': return tool?.take()
      case 'end': return tool?.end()
      case 'crash': return tool?.crash()
      case 'stop': return now.host.table.handles.has(id) ? now.host.inputs.interrupt(id) : undefined
      case 'let go': return letGo(id)
      case 'restart': {
        if (!release.has(id)) closing.set(id, new Promise((r) => release.set(id, r)))
        return void now.host.processes.restartSession(id).catch(() => {})
      }
      case 'page':
        for (let i = 0; i < 110; i++) now.host.events.onEvent({ type: 'notice', sessionId: id, level: 'info', text: `row ${i}` })
        return
      case 'again': {
        const had = [...sent.filter((m) => m.sessionId === id && underWay.has(m.id)).map((m) => m.id), ...storedOf(id).map((m) => m.inputId)]
        const first = sent.find((m) => m.id === had[pick % Math.max(had.length, 1)])
        if (!first) return
        again++
        return void now.rpc('agents.send', first).catch(() => {})
      }
      case 'rest': return
    }
  }
  const leaves = async (kill: boolean) => {
    underWay.clear()
    wire.drop(mock)
    now.running.gone = kill
    if (kill) killed.push({ host: now.host, waits: [...release.values()] })
    else {
      for (const id of ids) letGo(id)
      await now.host.tenure.disposeAll()
    }
    now.running.gone = true
    closing.clear()
    release.clear()
    now = start()
    otherHost = true
  }
  const lineStep = async (step: (typeof LINE)[number]) => {
    switch (step) {
      case 'reach': return wire.reach()
      case 'answer': return wire.answer()
      case 'drop': return wire.drop(mock)
      case 'connect': {
        wire.connect(mock, otherHost)
        otherHost = false
        return
      }
      case 'kill': return leaves(true)
      case 'leave': return leaves(false)
    }
  }

  const broken: string[] = []
  const shows = (when: string) => {
    for (const [i, id] of ids.entries()) {
      const chat = s().chat[id] ?? []
      const misplaced = chat.some((it, k) => chat.slice(0, k).some((o) => (o.storedSeq ?? 0) >= (it.storedSeq ?? Infinity)))
      const waiting = chat.flatMap((it) => (it.kind === 'user' && it.pending ? [it.seq] : []))
      if (misplaced || waiting.some((n, k) => n < (waiting[k - 1] ?? 0))) broken.push(`seed ${seed}, session ${i} (${TOOLS[i % TOOLS.length]}), ${when}: ${RULES.screen}: ${chat.slice(-12).map((it) => it.storedSeq ?? `waits ${it.seq}`).join(', ')}\n  ${own[i]!.map((o, at) => `${o}/${line[at]}`).join(', ')}`)
    }
  }
  for (let at = 0; at < LENGTH; at++) {
    for (const [i, id] of ids.entries()) ownStep(id, own[i]![at]!, picks[at]!)
    await settle(2)
    await lineStep(line[at]!)
    await settle()
    shows(`step ${at + 1}`)
  }
  const calm = async () => {
    for (let quiet = 0; quiet < 3; ) {
      for (const id of ids) letGo(id)
      wire.reach()
      await settle(3)
      wire.answer()
      await settle(3)
      quiet = wire.still ? quiet + 1 : 0
    }
  }
  await lineStep('connect')
  await calm()
  wire.drop(mock)
  await lineStep('connect')
  await calm()
  for (let i = 0; i < LENGTH; i++) {
    for (const id of ids) tools.get(id)?.take()
    await settle(2)
    for (const id of ids) tools.get(id)?.end()
    await settle(2)
  }
  await calm()
  const read = Promise.all(ids.map((id) => s().loadHistory(id, { rowsChanged: true })))
  await calm()
  await read
  shows('the end')

  let back = 0
  let storedCount = 0
  const tookBy: Record<string, number> = {}
  for (const [i, id] of ids.entries()) {
    const breaks = (rule: keyof typeof RULES, what: string) => broken.push(`seed ${seed}, session ${i} (${TOOLS[i % TOOLS.length]}): ${RULES[rule]}: ${what}\n  ${own[i]!.map((o, at) => `${o}/${line[at]}`).join(', ')}`)
    const written = sent.filter((m) => m.sessionId === id)
    const nth = (inputId: string) => written.findIndex((m) => m.id === inputId)
    const rows = storedOf(id)
    storedCount += rows.length
    for (const r of rows) if (rows.filter((o) => o.inputId === r.inputId).length > 1 || nth(r.inputId) < 0) breaks('once', r.text)
    const took = taken.filter((t) => nth(t) >= 0)
    tookBy[TOOLS[i % TOOLS.length]!] = (tookBy[TOOLS[i % TOOLS.length]!] ?? 0) + took.length
    for (const t of new Set(took)) if (count(took, t) > 1) breaks('tool', written[nth(t)]!.text)
    for (const list of [rows.map((r) => nth(r.inputId)), took.map(nth)]) if (list.some((n, k) => n < (list[k - 1] ?? 0))) breaks('order', list.join(', '))
    const chat = (s().chat[id] ?? []).filter((it) => it.kind === 'user')
    const { oldestSeq = 0, gap } = s().history[id] ?? {}
    const loaded = (seq: number) => seq >= oldestSeq && !(gap && seq > gap.after && seq < gap.before)
    for (const it of chat) if (it.pending || it.storedSeq === undefined) breaks('stands', `"${it.text}" is still pending`)
    for (const r of rows) {
      const shown = chat.filter((it) => it.storedSeq === r.seq).length
      if (shown > 1 || (shown === 0 && loaded(r.seq))) breaks('stands', `"${r.text}" (row ${r.seq}) ${shown} times, loaded from ${oldestSeq}`)
    }
    const drafts = (s().drafts[id]?.text ?? '').split('\n')
    for (const text of new Set(written.map((m) => m.text))) {
      const lost = written.filter((m) => m.text === text).length - rows.filter((r) => r.text === text).length
      const inDraft = count(drafts, text) - count(heardBack.get(id) ?? [], text)
      if (inDraft !== lost) breaks('said', `"${text}": ${lost} not stored, ${inDraft} came back`)
      back += inDraft
    }
  }
  now.running.gone = true
  for (const id of ids) letGo(id)
  for (const { host, waits } of [...killed, { host: now.host, waits: [] }]) {
    for (const go of waits) go()
    await host.tenure.disposeAll()
  }
  store.close()
  resetStore()
  return { broken, stored: storedCount, back, again, took: tookBy }
}

it('a message has one fate under its id, whatever the line, the host and the tool do (#3309)', { timeout: 60_000 * SLOW }, async () => {
  const steps = <T,>(first: T[], then: T): T[] => [...first, ...Array<T>(LENGTH - first.length).fill(then)]
  const askedWhileTheHostStillSends: Play = {
    seed: 0,
    line: steps(['connect', 'connect', 'reach', 'drop', 'connect', 'reach', 'answer', 'reach', 'answer', 'reach', 'answer'], 'answer'),
    own: Array.from({ length: SESSIONS }, () => steps(['rest', 'restart', 'say', 'rest', 'again', 'rest', 'rest', 'rest', 'rest', 'rest', 'rest', 'rest', 'let go'], 'rest')),
    picks: Array<number>(LENGTH).fill(0),
  }
  const plays: Play[] = [askedWhileTheHostStillSends]
  let seed = Number(process.env.CC_PROPERTY_SEED ?? 1599)
  forAll(
    (r: Rng): Play => ({
      seed: seed++,
      line: Array.from({ length: LENGTH }, () => r.pick(LINE)),
      own: Array.from({ length: SESSIONS }, () => Array.from({ length: LENGTH }, () => r.pick(OWN))),
      picks: Array.from({ length: LENGTH }, () => r.int(0, 20)),
    }),
    (p) => void plays.push(p),
    PLAYS,
  )
  const seen = { stored: 0, back: 0, again: 0 }
  const took = new Map<string, number>()
  const broken: string[] = []
  for (const p of plays) {
    const r = await play(p)
    broken.push(...r.broken)
    seen.stored += r.stored
    seen.back += r.back
    seen.again += r.again
    for (const [tool, n] of Object.entries(r.took)) took.set(tool, (took.get(tool) ?? 0) + n)
  }
  expect(broken).toEqual([])
  expect(seen.stored).toBeGreaterThan(80)
  expect(seen.back).toBeGreaterThan(80)
  expect(seen.again).toBeGreaterThan(80)
  for (const tool of TOOLS) expect(took.get(tool), tool).toBeGreaterThan(20)
})
