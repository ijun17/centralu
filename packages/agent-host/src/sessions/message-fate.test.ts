import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { temporaryFolder } from '../adapters/frames/replay.test-helpers.js'
import { forAll, type Rng } from '../property.test-helpers.js'
import { acpAdapter, claudeSdk, standing, tellsTo, tools } from './message-fate.test-helpers.js'

vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({ ...(await original<object>()), ...claudeSdk() }))
vi.mock('../adapters/codex/client.js', async () => ({ CodexClient: (await import('./message-fate.test-helpers.js')).CodexServer }))

const { ClaudeAdapter } = await import('../adapters/claude/index.js')
const { CLAUDE_CLI } = await import('../adapters/claude/recorded.test-helpers.js')
const { CodexAdapter } = await import('../adapters/codex/index.js')
const { NO_GIT } = await import('../adapters/codex/no-git.test-helpers.js')
const { Store } = await import('../dev-services/store.js')
const { testHost } = await import('../test-host.js')
const { trustedProject } = await import('./trusted-project.test-helpers.js')
const { memoryUpdateFolder } = await import('../updates/updates.test-helpers.js')

const RULES = {
  once: 'a message is taken or given back, once, and never both',
  neither: 'a message the tool did not take is given back by the time its process is gone',
  order: 'the words come back in the order written',
  stop: 'a Stop gives back what the tool does not hold',
  before: 'the loss is said before the error that caused it',
  update: 'an update goes on with a turn only if the tool took its message',
  mail: 'a mail counts as delivered exactly when the tool took it',
} as const

const TOOLS = ['claude', 'codex', 'grok', 'antigravity'] as const
const STEPS = ['say', 'say', 'say', 'mail', 'take', 'take', 'take', 'end', 'end', 'pick', 'refuse', 'race', 'stop', 'crash', 'restart', 'switch', 'let go', 'let go'] as const
const LAST = ['archive', 'archive while it restarts', 'update', 'update', 'update'] as const
type Step = (typeof STEPS)[number] | (typeof LAST)[number]
type Run = { seed: number; tool: ToolName; steps: Step[] }

const SESSIONS = 240
const LENGTH = 14
const settle = async (ticks = 12) => {
  for (let i = 0; i < ticks; i++) await new Promise((r) => setImmediate(r))
  await new Promise((r) => setTimeout(r, 2))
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

type Message = { mail: boolean; taken: number; back: number; sent: boolean | null; stopped: boolean }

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
    const message: Message = { mail, taken: 0, back: 0, sent: null, stopped: false }
    this.messages.set(text, message)
    const { events, inputs } = this.w.host
    const sent = mail ? events.deliverMail(this.id, { text, quiet: false, line: '' }) : inputs.send(this.id, text, undefined, { fromPerson: true })
    this.do(sent.then(() => (message.sent = true), () => (message.sent = false)))
  }
  private closes(): void {
    if (this.going) return
    this.w.closing.set(this.id, new Promise((r) => (this.going = r)))
  }
  letGo(): void {
    this.going?.()
    this.going = null
    this.w.closing.delete(this.id)
  }
  private stop(): void {
    const { host } = this.w
    if (!host.table.handles.has(this.id)) return
    const waiting = this.open()
    for (const m of this.messages.values()) m.stopped ||= m.mail && m.taken === 0
    host.inputs.interrupt(this.id)
    if (this.going) return
    this.checks.push(() => {
      const holds = tools.get(this.id)?.held.map((h) => h.text) ?? []
      for (const [text, m] of waiting) if (m.sent && m.taken + m.back === 0 && !holds.includes(text)) this.breaks('stop', text)
    })
  }
  readonly checks: (() => void)[] = []
  private open(): [string, Message][] {
    return [...this.messages].filter(([, m]) => !m.mail && m.taken + m.back === 0)
  }

  step(step: Step): void {
    const { host } = this.w
    const tool = tools.get(this.id)
    switch (step) {
      case 'say': return this.say(false)
      case 'mail': return this.say(true)
      case 'take': return tool?.take()
      case 'end': return tool?.end()
      case 'refuse': return tool?.refuse()
      case 'race': return tool?.race()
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
      case 'let go': return this.letGo()
      case 'update': return this.closes()
    }
  }

  hears(e: NormalizedEvent): void {
    if (e.type === 'error' && e.error.code === 'adapter_crashed') {
      const lost = this.open().filter(([, m]) => m.sent)
      if (lost.length > 0) this.breaks('before', lost.map(([text]) => text).join(', '))
    }
    if (e.type !== 'notice' || !/not delivered/.test(e.text)) return
    const back = e.undelivered ?? []
    if (!e.text.startsWith(`${back.length} message(s)`)) this.breaks('once', `"${e.text}" with ${back.length}`)
    const nth = back.map((text) => Number(text.split('-').at(-1)))
    if (nth.some((n, i) => n < (nth[i - 1] ?? -1))) this.breaks('order', back.join(', '))
    for (const text of back) this.fate(text, 'back')
  }
  fate(text: string, how: 'taken' | 'back'): void {
    const m = this.messages.get(text)
    if (!m) return this.breaks('once', `${text} is nobody's`)
    m[how]++
    if (m.taken + m.back > 1) this.breaks('once', `${text}: taken ${m.taken}, given back ${m.back}`)
  }
  async done(): Promise<void> {
    await Promise.all(this.doing)
  }
  ends(continued: boolean): void {
    this.at = this.run.steps.length
    for (const [text, m] of this.messages) {
      if (m.mail && !m.stopped && m.sent !== (m.taken > 0)) this.breaks('mail', `${text}: taken ${m.taken}, delivered ${m.sent}`)
      if (!m.mail && m.sent && m.taken + m.back === 0) this.breaks('neither', text)
    }
    if (continued && ![...this.messages.values()].some((m) => m.taken > 0 || m.mail)) this.breaks('update', 'nothing was taken')
  }
}

type World = { host: ReturnType<typeof testHost>; closing: Map<string, Promise<void>> }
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

async function play(all: Run[]): Promise<string[]> {
  const store = new Store()
  const folder = memoryUpdateFolder()
  const sessions = new Map<string, Session>()
  const adapters: AgentAdapter[] = [new ClaudeAdapter({ ...CLAUDE_CLI, retryDelay: () => 0 }), new CodexAdapter({ git: NO_GIT }), acpAdapter('grok', false), acpAdapter('antigravity', true)].map(standing)
  const host = testHost(store, new Map(adapters.map((a) => [a.tool, a])), (e) => sessions.get(e.sessionId ?? '')?.hears(e), undefined, { updateResume: folder })
  const closing = new Map<string, Promise<void>>()
  const bySeed = new Map<string, Session>()
  const of = (text: string) => bySeed.get(text.split('-')[1]!)
  tellsTo({ took: (text) => of(text)?.fate(text, 'taken'), lost: (text) => void of(text)!.messages.get(text)!.taken--, closing })
  const project = await trustedProject(host, place.path)
  for (const run of all) {
    const s = new Session(run, { host, closing })
    s.id = (await host.starts.createSession({ projectId: project.id, cwd: place.path, tool: run.tool, permissionPreset: 'ask' })).id
    sessions.set(s.id, s)
    bySeed.set(String(run.seed), s)
  }
  const each = async (work: (s: Session) => void) => {
    for (const s of sessions.values()) work(s)
    await settle()
    for (const s of sessions.values()) for (const check of s.checks.splice(0)) check()
  }
  for (let at = 0; at <= LENGTH; at++) await each((s) => ((s.at = at), s.step(s.run.steps[at]!)))
  host.tenure.stopForUpdate()
  const leaving = host.tenure.disposeAll()
  await settle()
  await each((s) => s.step('take'))
  for (const s of sessions.values()) s.letGo()
  await leaving
  await Promise.all([...sessions.values()].map((s) => s.done()))
  const continued = new Set(folder.turns()?.map((t) => t.id))
  for (const s of sessions.values()) s.ends(continued.has(s.id))
  store.close()
  return [...sessions.values()].flatMap((s) => (s.broken.length > 0 ? [`${s.broken[0]}\n  ${s.run.steps.join(', ')}`] : []))
}

it('what became of a message, in any order of what can happen to its session (#3305)', async () => {
  expect((await play(runs(SESSIONS))).slice(0, 40)).toEqual([])
})
