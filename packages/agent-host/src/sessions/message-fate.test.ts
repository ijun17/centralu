import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { quietFor } from '../../../../tooling/test-timing.js'
import { temporaryFolder } from '../adapters/frames/replay.test-helpers.js'
import { forAll, type Rng } from '../property.test-helpers.js'
import { acpAdapter, claudeSdk, CodexServer, standing, tellsTo, tools } from './message-fate.test-helpers.js'

vi.mock('../dev-services/path-guard.js', async (original) => ({ ...(await original<typeof import('../dev-services/path-guard.js')>()), folderMissing: async () => false }))

vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({ ...(await original<object>()), ...claudeSdk() }))
vi.mock('../adapters/codex/client.js', async () => ({ CodexClient: (await import('./message-fate.test-helpers.js')).CodexServer }))

const { ClaudeAdapter } = await import('../adapters/claude/index.js')
const { CLAUDE_CLI } = await import('../adapters/claude/recorded.test-helpers.js')
const { CodexAdapter } = await import('../adapters/codex/index.js')
const { grokProfile } = await import('../adapters/grok/index.js')
const { antigravityProfile } = await import('../adapters/antigravity/index.js')
const { openCodeProfile } = await import('../adapters/opencode/index.js')
const { Store } = await import('../dev-services/store.js')
const { testHost } = await import('../test-host.js')
const { trustedProject } = await import('./trusted-project.test-helpers.js')
const { addressOf, wireHostMail } = await import('./host-mail.test-helpers.js')
const { memoryUpdateFolder } = await import('../updates/updates.test-helpers.js')

const RULES = {
  once: 'a message is taken or given back, once, and never both',
  neither: 'a message the tool did not take is given back by the time its process is gone',
  order: 'the words come back in the order written',
  stop: 'a Stop gives back what the tool does not hold',
  line: 'messages and mails reach the tool, and are stored, in the order written',
  refused: 'a message the tool refuses is given back at once',
  early: 'a close gives back at its start what the tool was never handed',
  before: 'the loss is said before the error that caused it',
  rows: 'rows are sent in the order they are stored',
  update: 'an update goes on with a turn only if the tool took its message',
  mail: 'a mail counts as delivered exactly when the tool took it',
  marked: 'a stored message says that it was not delivered exactly when it was given back',
  card: 'a session shows a card exactly as long as one waits for its answer',
} as const

const TOOLS = ['claude', 'codex', 'grok', 'antigravity', 'opencode'] as const
const STEPS = ['say', 'say', 'say', 'mail', 'take', 'take', 'take', 'end', 'end', 'pick', 'refuse', 'race', 'stop', 'card', 'card', 'agent card', 'own card', 'answer', 'crash', 'restart', 'switch', 'sleep', 'let go', 'let go', 'begins'] as const
const LAST = ['archive', 'archive while it restarts', 'update', 'update', 'update'] as const
type Step = (typeof STEPS)[number] | (typeof LAST)[number]
type Run = { seed: number | string; tool: ToolName; steps: Step[] }

const FIXED: [string, ToolName, Step[]][] = [
  ['a mail Codex takes while a restart closes it', 'codex', ['mail', 'restart', 'take', 'let go', 'update']],
  ['a message Codex takes while a restart closes it', 'codex', ['say', 'restart', 'take', 'let go', 'update']],
  ['a message lost to the sign-in refresh, then an update', 'claude', ['say', 'take', 'race', 'update']],
  ['a message given back at a Stop, then the sign-in refresh of the next', 'claude', ['say', 'stop', 'say', 'take', 'race', 'take', 'update']],
  ['a message lost to the sign-in refresh with another behind it', 'claude', ['say', 'say', 'take', 'race', 'take', 'take', 'update']],
  ['an update as a restart closes a tool that waits on a pick', 'grok', ['pick', 'say', 'restart', 'update']],
  ['an archive as a restart closes Codex on an unanswered message', 'codex', ['say', 'archive while it restarts']],
  ['a Stop on a turn with one message Codex has read and two it has not', 'codex', ['say', 'take', 'say', 'say', 'say', 'take', 'stop', 'say', 'take', 'update']],
  ['a mail Codex has not read as the turn is stopped', 'codex', ['say', 'take', 'mail', 'stop', 'update']],
  ['the end of a turn with a message and a mail Codex has not read', 'codex', ['say', 'take', 'say', 'mail', 'end', 'update']],
  ['a crash and a restart with a message Codex has not read', 'codex', ['say', 'take', 'say', 'crash', 'say', 'take', 'say', 'restart', 'let go', 'update']],
  ['a Stop on a message that waits on a pick', 'grok', ['pick', 'say', 'say', 'stop', 'update']],
  ['a crash with a message behind one that waits on a pick', 'grok', ['pick', 'say', 'say', 'crash']],
  ['an update as a card stands that no turn asked for', 'claude', ['card', 'update']],
  ["a turn's card behind a background agent's", 'claude', ['say', 'take', 'agent card', 'card', 'end', 'say', 'answer', 'update']],
  ["a background agent's card behind a turn's", 'codex', ['say', 'take', 'card', 'agent card', 'end', 'answer', 'update']],
  ["two background agents' cards, one after the other", 'claude', ['card', 'agent card', 'answer', 'say', 'take', 'end', 'answer', 'update']],
  ["a tool's card before Centralu's own, then a Stop", 'codex', ['say', 'take', 'card', 'own card', 'agent card', 'stop', 'answer', 'answer', 'update']],
  ["Centralu's own card before a tool's, then a crash", 'opencode', ['own card', 'say', 'card', 'crash', 'answer', 'update']],
  ['a second message on one that waits on a pick', 'antigravity', ['pick', 'say', 'say', 'take', 'take', 'update']],
  ["a message and a mail behind a turn of Grok's own", 'grok', ['begins', 'say', 'mail', 'end', 'end', 'end', 'update']],
  ["a Stop on a turn of Grok's own with a message behind it", 'grok', ['begins', 'say', 'stop', 'say', 'end', 'update']],
  ["an update in a turn of Grok's own with a message behind it", 'grok', ['begins', 'say', 'update']],
  ["a crash in a turn of Grok's own with a message behind it", 'grok', ['begins', 'say', 'crash']],
  ['two messages and a mail OpenCode reads in one turn', 'opencode', ['say', 'say', 'mail', 'say', 'end', 'update']],
  ['a Stop on a turn that OpenCode reads a second message in', 'opencode', ['say', 'say', 'stop', 'say', 'end', 'update']],
  ['two messages and a mail Grok reads in one turn', 'grok', ['say', 'say', 'mail', 'say', 'take', 'take', 'take', 'end', 'update']],
  ['a Stop on a turn with one message Grok has read and two it has not', 'grok', ['say', 'say', 'say', 'say', 'take', 'stop', 'say', 'end', 'update']],
  ['the end of a turn with two messages Grok has not read', 'grok', ['say', 'say', 'say', 'end', 'end', 'end', 'update']],
  ['a mail Grok has not read as the turn is stopped', 'grok', ['say', 'mail', 'stop', 'update']],
  ['a crash with a message Grok has not read', 'grok', ['say', 'say', 'crash']],
  ['a restart with a message Grok has not read', 'grok', ['say', 'say', 'restart', 'let go', 'update']],
  ['a message Grok reads while a restart closes it', 'grok', ['say', 'say', 'restart', 'take', 'let go', 'update']],
  ['an update with a message Grok has not read', 'grok', ['say', 'say', 'update']],
  ['two messages and a mail written while Codex starts', 'codex', ['sleep', 'say', 'mail', 'say', 'let go', 'take', 'take', 'take', 'end', 'update']],
  ['two messages and a mail stopped while Claude Code starts, and one after', 'claude', ['sleep', 'say', 'mail', 'say', 'stop', 'say', 'let go', 'take', 'take', 'update']],
  ['two messages to a tool whose start fails', 'grok', ['sleep', 'say', 'say', 'let go', 'update']],
  ['a message on a question of a turn that holds another', 'grok', ['say', 'say', 'card', 'say', 'end', 'end', 'end', 'update']],
]
const SESSIONS = 300
const PARTS = 4
const LENGTH = 14
const settle = async (ticks = 12) => {
  for (let i = 0; i < ticks; i++) await new Promise((r) => setImmediate(r))
  await quietFor(2)
}

function runs(count: number): Run[] {
  const made: Run[] = []
  let seed = Number(process.env.CC_PROPERTY_SEED ?? 1599)
  forAll(
    (r: Rng): Run => ({ seed: seed++, tool: r.pick(TOOLS), steps: [...Array.from({ length: LENGTH }, () => r.pick(STEPS)), r.pick(LAST)] }),
    (run) => void made.push(run),
    count,
  )
  return made
}

type Message = { mail: boolean; taken: number; back: number; sent: boolean | null; stopped: boolean; refreshFailed: boolean }

class Session {
  readonly messages = new Map<string, Message>()
  readonly broken: string[] = []
  id = ''
  at = 0
  private going: (() => void) | null = null
  private readonly doing: Promise<unknown>[] = []

  constructor(readonly run: Run, private readonly w: World) {}

  breaks(rule: keyof typeof RULES, what: string): void {
    this.broken.push(`seed ${this.run.seed} (${this.run.tool}), step ${this.at + 1} (${this.run.steps[this.at] ?? 'the end'}): ${RULES[rule]}: ${what}`)
  }
  private do(work: Promise<unknown>): void {
    this.doing.push(work.catch(() => undefined))
  }
  private say(mail: boolean): void {
    const text = `${mail ? 'mail' : 'words'}-${this.run.seed}-${this.messages.size}`
    const message: Message = { mail, taken: 0, back: 0, sent: null, stopped: false, refreshFailed: false }
    this.messages.set(text, message)
    const { events, inputs } = this.w.host
    const sent = mail ? events.deliverMail(this.id, { text, line: '' }) : inputs.send(this.id, text, undefined, { fromPerson: true })
    this.do(sent.then(() => (message.sent = true), () => (message.sent = false)))
  }
  closes(): void {
    if (!this.w.host.processes.processesClosing.has(this.id)) this.unbegun = tools.get(this.id)?.running.length === 0 && !tools.get(this.id)?.own && ![...this.messages.values()].some((m) => m.mail && (m.sent === null || m.refreshFailed))
    if (this.going) return
    this.w.closing.set(this.id, new Promise((r) => (this.going = r)))
    const waiting = this.open()
    if ((tools.get(this.id)?.held.length ?? 0) > 0) return
    this.checks.push(() => {
      for (const [text, m] of waiting) if (m.sent && m.taken + m.back === 0) this.breaks('early', text)
    })
  }
  letGo(): void {
    this.going?.()
    this.going = null
    this.w.closing.delete(this.id)
    this.starts()
    this.w.starting.delete(this.id)
  }
  private starts = () => {}
  private async sleep(): Promise<void> {
    if (await this.w.host.processes.sleepSession(this.id)) this.w.starting.set(this.id, new Promise((r) => (this.starts = r)))
  }
  private failsWaitingMail(): void {
    for (const m of this.messages.values()) m.stopped ||= m.mail && m.taken === 0
  }
  private stop(): void {
    const { host } = this.w
    const waiting = this.open()
    const inLine = [...this.messages].filter(([, m]) => m.sent === null && !m.mail)
    this.failsWaitingMail()
    try {
      host.inputs.interrupt(this.id)
    } catch (e) {
      const onlyCentralusCardStands = this.own > 0 && !host.table.handles.has(this.id)
      if (!onlyCentralusCardStands) throw e
    }
    this.checks.push(() => {
      for (const [text, m] of inLine) if (m.sent !== false) this.breaks('stop', text)
    })
    if (this.going) return
    this.checks.push(() => {
      const holds = tools.get(this.id)?.held.map((h) => h.text) ?? []
      for (const [text, m] of waiting) if (m.sent && m.taken + m.back === 0 && !holds.includes(text)) this.breaks('stop', text)
    })
  }
  readonly checks: (() => void)[] = []
  private lastBack = -1
  private refuse(): void {
    const tool = tools.get(this.id)
    const next = tool?.held[0]?.text
    tool?.refuse()
    const m = next === undefined || this.going || tool!.held[0]?.text === next ? undefined : this.messages.get(next)
    if (m?.mail) this.failsWaitingMail()
    if (m && !m.mail) this.checks.push(() => void (m.back === 1 || this.breaks('refused', next!)))
  }
  private open(): [string, Message][] {
    return [...this.messages].filter(([, m]) => !m.mail && m.taken + m.back === 0)
  }

  step(step: Step): void {
    const { host } = this.w
    const tool = tools.get(this.id)
    const alive = host.table.handles.has(this.id)
    switch (step) {
      case 'say': return this.say(false)
      case 'mail': return this.say(true)
      case 'take': return tool?.take()
      case 'end': return tool?.end()
      case 'refuse': return this.refuse()
      case 'race': return tool?.race()
      case 'begins': return tool?.begins()
      case 'card':
      case 'agent card': return alive ? tool?.asks(step === 'agent card') : undefined
      case 'own card':
        this.own++
        return void host.cards.hostCards.askHost(this.id, { kind: 'other', raw: 'May I?' }).then(() => this.own--)
      case 'answer': {
        const { pendingApproval: card, pendingQuestions: [question] = [] } = host.table.sessionInfo(this.id) ?? {}
        if (card) return void host.inputs.respondApproval(this.id, card.requestId, 'allow')
        return question ? host.inputs.answerQuestion(this.id, question.requestId, [{ question: 'Which?', answers: ['A'] }]) : undefined
      }
      case 'crash': return tool?.crash()
      case 'pick':
        tool?.picks()
        return host.table.handles.get(this.id)?.updateSettings?.({ model: 'two' })
      case 'stop': return this.stop()
      case 'restart':
      case 'archive while it restarts':
        this.closes()
        this.do(host.processes.restartSession(this.id))
        if (step === 'restart') return
        return void setImmediate(() => this.do(host.archive.trash.trashSession(this.id)))
      case 'switch':
        this.closes()
        return this.do(host.processes.switchTool(this.id, TOOLS[(TOOLS.indexOf(host.table.sessionOf(this.id).tool as (typeof TOOLS)[number]) + 1) % TOOLS.length]!))
      case 'archive':
        this.closes()
        return this.do(host.archive.trash.trashSession(this.id))
      case 'sleep': return this.do(this.sleep())
      case 'let go': return this.letGo()
      case 'update': return
    }
  }

  private own = 0
  cards(): void {
    const m = this.w.host.table.sessionInfo(this.id)
    if (!m || this.going) return
    if ((m.pendingApproval !== null) !== (this.own > 0)) this.breaks('card', `shown ${m.pendingApproval?.requestId ?? 'none'}, ${this.own} of Centralu's waiting`)
    const asked = tools.get(this.id)?.cards.size ?? 0
    if (m.pendingQuestions.length !== asked) this.breaks('card', `${m.pendingQuestions.length} questions shown, ${asked} waiting`)
  }

  private lastRow = 0
  private lastStored = -1
  private lastTaken = -1
  private inOrder(text: string, last: number): number {
    const nth = Number(text.split('-').at(-1))
    if (nth < last) this.breaks('line', `${text} after number ${last}`)
    return Math.max(nth, last)
  }
  hears(e: NormalizedEvent): void {
    const row = 'seq' in e ? (e.seq ?? this.lastRow) : this.lastRow
    if (row < this.lastRow) this.breaks('rows', `${e.type} ${row} after ${this.lastRow}`)
    this.lastRow = row
    if (e.type === 'user_message') this.lastStored = this.inOrder(e.text, this.lastStored)
    if (e.type === 'error' && e.error.code === 'adapter_crashed') {
      const lost = this.open().filter(([, m]) => m.sent)
      if (lost.length > 0) this.breaks('before', lost.map(([text]) => text).join(', '))
    }
    if (e.type !== 'notice' || !/not delivered/.test(e.text)) return
    const back = e.undelivered ?? []
    if (!e.text.startsWith(`${back.length} message(s)`)) this.breaks('once', `"${e.text}" with ${back.length}`)
    const nth = back.map((text) => Number(text.split('-').at(-1)))
    if (nth.some((n, i) => n < (nth[i - 1] ?? (e.closed ? this.lastBack : -1)))) this.breaks('order', back.join(', '))
    if (e.closed) this.lastBack = nth.at(-1) ?? this.lastBack
    for (const text of back) this.fate(text, 'back')
  }
  fate(text: string, how: 'taken' | 'back'): void {
    const m = this.messages.get(text)
    if (!m) return this.breaks('once', `${text} is nobody's`)
    m[how]++
    if (how === 'taken' && !m.refreshFailed) this.lastTaken = this.inOrder(text, this.lastTaken)
    if (how === 'taken' && this.going) this.unbegun = false
    if (m.taken + m.back > 1) this.breaks('once', `${text}: taken ${m.taken}, given back ${m.back}`)
  }
  async done(): Promise<void> {
    await Promise.all(this.doing)
  }
  private unbegun = false
  ends(continued: boolean): void {
    this.at = this.run.steps.length
    for (const [text, m] of this.messages) {
      const takenThenRefreshFailedThenItsProcessGone = m.refreshFailed && m.taken === 0
      const wrong = m.stopped ? m.sent && m.taken === 0 : m.sent !== (m.taken > 0)
      if (m.mail && !takenThenRefreshFailedThenItsProcessGone && wrong) this.breaks('mail', `${text}: taken ${m.taken}, delivered ${m.sent}`)
      if (!m.mail && m.sent && m.taken + m.back === 0) this.breaks('neither', text)
    }
    for (const { payload } of this.w.store.messages.loadUserRowsFrom(this.id, 0)) {
      const { text, undelivered } = payload as { text: string; undelivered?: true }
      if ((undelivered === true) !== ((this.messages.get(text)?.back ?? 0) > 0)) this.breaks('marked', text)
    }
    if (continued && this.unbegun) this.breaks('update', `the tool ran nothing`)
  }
}

type World = { store: InstanceType<typeof Store>; host: ReturnType<typeof testHost>; closing: Map<string, Promise<void>>; starting: Map<string, Promise<void>> }
let place: ReturnType<typeof temporaryFolder>
beforeEach(() => {
  place = temporaryFolder('cc-fate-')
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
  place.remove()
})

async function play(all: Run[]): Promise<{ broken: string[]; taken: number; back: number }> {
  const store = new Store()
  const folder = memoryUpdateFolder()
  const sessions = new Map<string, Session>()
  const adapters: AgentAdapter[] = [new ClaudeAdapter({ ...CLAUDE_CLI, retryDelay: () => 0 }), new CodexAdapter(), ...[grokProfile(), antigravityProfile(), openCodeProfile()].map(acpAdapter)].map(standing)
  const host = testHost(store, new Map(adapters.map((a) => [a.tool, a])), (e) => sessions.get(e.sessionId ?? '')?.hears(e), undefined, { updateResume: folder })
  const closing = new Map<string, Promise<void>>()
  const starting = new Map<string, Promise<void>>()
  const bySeed = new Map<string, Session>()
  const of = (text: string) => bySeed.get(text.split('-')[1]!)
  tellsTo({ took: (text) => of(text)?.fate(text, 'taken'), lost: (text) => {
      const m = of(text)!.messages.get(text)!
      m.taken--
      m.refreshFailed = true
    }, closing, starting })
  const project = await trustedProject(host, place.path)
  for (const run of all) {
    const s = new Session(run, { store, host, closing, starting })
    s.id = (await host.starts.createSession({ projectId: project.id, cwd: place.path, tool: run.tool })).id
    sessions.set(s.id, s)
    bySeed.set(String(run.seed), s)
  }
  const each = async (work: (s: Session) => void) => {
    for (const s of sessions.values()) work(s)
    await settle()
    for (const s of sessions.values()) for (const check of [() => s.cards(), ...s.checks.splice(0)]) check()
  }
  for (let at = 0; at <= LENGTH; at++) await each((s) => {
    const step = s.run.steps[at]
    if (step === undefined) return
    s.at = at
    s.step(step)
  })
  for (const s of sessions.values()) if (s.run.steps.at(-1) === 'update') s.closes()
  host.tenure.stopForUpdate()
  const leaving = host.tenure.disposeAll()
  await each(() => {})
  await each((s) => s.step('take'))
  for (const s of sessions.values()) s.letGo()
  await leaving
  await Promise.all([...sessions.values()].map((s) => s.done()))
  const continued = new Set(folder.turns()?.map((t) => t.id))
  for (const s of sessions.values()) s.ends(continued.has(s.id))
  store.close()
  const messages = [...sessions.values()].flatMap((s) => [...s.messages.values()])
  const count = (how: 'taken' | 'back') => messages.reduce((n, m) => n + m[how], 0)
  return { broken: [...sessions.values()].flatMap((s) => (s.broken.length > 0 ? [`${s.broken[0]}\n  ${s.run.steps.join(', ')}`] : [])), taken: count('taken'), back: count('back') }
}

it.each(Array.from({ length: PARTS }, (_, i) => i + 1))('what became of a message, in any order of what can happen to its session (part %i) (#3305)', async (part) => {
  const fixed = FIXED.map(([, tool, steps], i): Run => ({ seed: `fixed${i}`, tool, steps }))
  const { broken, taken, back } = await play([...fixed, ...runs(SESSIONS)].filter((_, i) => i % PARTS === part - 1))
  expect(broken.map((b) => b.replace(/^seed fixed(\d+)/, (_, i) => FIXED[Number(i)]![0]))).toEqual([])
  expect(taken).toBeGreaterThan(80 / PARTS)
  expect(back).toBeGreaterThan(80 / PARTS)
})

it.each([[false, 1], [true, 0]])('a mail on its way as the host is killed while a restart closes its tool goes to the next host only if the tool had not taken it (taken: %s) (#3305)', async (taken, again) => {
  const store = new Store()
  const closing = new Map<string, Promise<void>>()
  tellsTo({ took: () => {}, lost: () => {}, closing })
  const start = () => {
    const adapter = standing(new CodexAdapter())
    const host = testHost(store, new Map([[adapter.tool, adapter]]), () => {})
    return { host, mail: wireHostMail(host, store) }
  }
  const killed = start()
  const project = await trustedProject(killed.host, place.path)
  const session = async () => (await killed.host.starts.createSession({ projectId: project.id, cwd: place.path, tool: 'codex' })).id
  const [asker, id] = [await session(), await session()]
  killed.mail.mailbox.send(addressOf(asker), { to: addressOf(id), text: 'fix it', needsReply: true })
  void killed.mail.delivery.process(addressOf(id))
  await settle()
  expect(tools.get(id)!.held).toHaveLength(1)
  let letGo = () => {}
  closing.set(id, new Promise((r) => (letGo = r)))
  const restarting = killed.host.processes.restartSession(id).catch(() => {})
  await settle()
  if (taken) tools.get(id)!.take()
  await settle()
  killed.mail.delivery.stop()
  const before = tools.get(id)

  const next = start()
  await next.mail.delivery.process(addressOf(id)).catch(() => {})
  await settle()
  const now = tools.get(id)
  expect(now === before ? 0 : now!.held.filter((h) => h.text.includes('fix it')).length).toBe(again)
  next.mail.delivery.stop()
  letGo()
  await restarting
  await Promise.all([killed.host.tenure.disposeAll(), next.host.tenure.disposeAll()])
  store.close()
})

it("a turn that a hook of Codex ends before it reads its input gives a person's words back, and starts no second turn for a mail (#3603)", async () => {
  const store = new Store()
  tellsTo({ took: () => {}, lost: () => {}, closing: new Map() })
  const adapter = standing(new CodexAdapter())
  const back: unknown[] = []
  const host = testHost(store, new Map([[adapter.tool, adapter]]), (e) => e.type === 'notice' && e.undelivered && back.push(e.undelivered))
  const mail = wireHostMail(host, store)
  const project = await trustedProject(host, place.path)
  const session = async () => (await host.starts.createSession({ projectId: project.id, cwd: place.path, tool: 'codex' })).id
  const [asker, id] = [await session(), await session()]
  const codex = tools.get(id) as CodexServer
  const blocked = async () => {
    await settle()
    codex.hookBlocks()
    await settle()
  }
  await host.inputs.send(id, 'words', undefined, { fromPerson: true })
  await blocked()
  expect(back).toEqual([['words']])
  mail.mailbox.send(addressOf(asker), { to: addressOf(id), text: 'fix it', needsReply: true })
  void mail.delivery.process(addressOf(id))
  await blocked()
  await mail.delivery.process(addressOf(id))
  await settle()
  expect(codex.held).toEqual([])
  expect(back).toHaveLength(1)
  mail.delivery.stop()
  await host.tenure.disposeAll()
  store.close()
})

it.each([['codex', 'restart'], ['claude', 'restart'], ['codex', 'crash'], ['claude', 'crash']] as const)('a note %s has not read stays there as the model changes, and after a %s goes again at the sweep only (#3612)', async (name, ends) => {
  const store = new Store()
  tellsTo({ took: () => {}, lost: () => {}, closing: new Map() })
  const adapter = standing(name === 'codex' ? new CodexAdapter() : new ClaudeAdapter({ ...CLAUDE_CLI, retryDelay: () => 0 }))
  const host = testHost(store, new Map([[adapter.tool, adapter]]), () => {})
  const { mailbox, delivery } = wireHostMail(host, store)
  const project = await trustedProject(host, place.path)
  const session = async () => (await host.starts.createSession({ projectId: project.id, cwd: place.path, tool: name })).id
  const [asker, id] = [await session(), await session()]
  const given = async (swept: boolean) => {
    void delivery.process(addressOf(id), swept)
    await settle()
    return tools.get(id)!.held.map((h) => h.text.includes('fix it'))
  }
  mailbox.send(addressOf(asker), { to: addressOf(id), text: 'fix it', needsReply: false })
  expect(await given(false)).toEqual([true])
  const first = tools.get(id)
  await host.sessionSettings.updateSettings(id, { model: 'two', effort: 'high' })
  await settle()
  expect(tools.get(id)).toBe(first)
  expect(first!.held).toHaveLength(1)
  if (ends === 'restart') await host.processes.restartSession(id)
  else first!.crash()
  await settle()
  if (ends === 'crash') expect(tools.get(id)).toBe(first)
  const after = tools.get(id)
  await given(false)
  expect(tools.get(id)).toBe(after)
  if (ends === 'restart') expect(after!.held).toEqual([])
  expect(await given(true)).toEqual([true])
  expect(tools.get(id)).not.toBe(first)
  delivery.stop()
  await host.tenure.disposeAll()
  store.close()
})

it.each([['codex', 'before its turn begins'], ['codex', 'in the turn it began'], ['claude', 'in the turn it began']] as const)('a note that fails in %s %s, while a card is open, goes again at the sweep only (#3612)', async (name, when) => {
  const store = new Store()
  tellsTo({ took: () => {}, lost: () => {}, closing: new Map() })
  const adapter = standing(name === 'codex' ? new CodexAdapter() : new ClaudeAdapter({ ...CLAUDE_CLI, retryDelay: () => 0 }))
  const host = testHost(store, new Map([[adapter.tool, adapter]]), () => {})
  const { mailbox, delivery } = wireHostMail(host, store)
  const project = await trustedProject(host, place.path)
  const session = async () => (await host.starts.createSession({ projectId: project.id, cwd: place.path, tool: name })).id
  const [asker, id] = [await session(), await session()]
  void host.cards.hostCards.askHost(id, { kind: 'other', raw: 'May I?' })
  mailbox.send(addressOf(asker), { to: addressOf(id), text: 'fix it', needsReply: false })
  void delivery.process(addressOf(id))
  await settle()
  const first = tools.get(id)!
  expect(first.held).toHaveLength(1)
  if (name === 'codex') first.refuse(when === 'in the turn it began')
  else first.fails(true)
  await settle()
  void delivery.process(addressOf(id))
  await settle()
  expect(tools.get(id)).toBe(first)
  expect(first.held).toEqual([])
  void delivery.process(addressOf(id), true)
  await settle()
  expect(tools.get(id)!.held).toHaveLength(1)
  delivery.stop()
  await host.tenure.disposeAll()
  store.close()
})
