import { AsyncLocalStorage } from 'node:async_hooks'
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk'
import type { AgentAdapter, CreateSessionOpts, EventSink } from '../adapters/contract.js'
import { AcpAdapter } from '../adapters/acp/adapter.js'
import { FakeAcpPeer, INIT_RESULT, type Answer } from '../adapters/acp/fake-peer.test-helpers.js'
import type { AcpProfile, AcpToolShape } from '../adapters/acp/profile.js'

type Frame = Record<string, unknown>

export type Truth = { took(text: string, id: string): void; lost(text: string): void; closing: Map<string, Promise<void>>; starting?: Map<string, Promise<void>> }

export abstract class StandInTool {
  readonly held: { id: string; text: string }[] = []
  running: string[] = []
  own: string | null = null
  readonly cards = new Set<string>()
  constructor(protected readonly truth: Truth) {}
  abstract take(): void
  abstract end(): void
  abstract crash(): void
  refuse(_begun = false): void {}
  race(): void {}
  picks(): void {}
  asks(_agent = false): void {}
  fails(_unread = false): void {}
  limits(): void {}
  starts(): void {}
  begins(): void {}
  replies(_tokens: number): void {}
  calls(_callId: string, _command = true): void {}

  protected dies(): void {
    this.own = null
    this.held.length = 0
    this.running = []
    this.cards.clear()
  }

  protected opens(card: string, answered: Promise<unknown> | undefined): void {
    this.cards.add(card)
    void answered?.then(() => this.cards.delete(card))
  }

  protected takes(): { id: string; text: string } | undefined {
    const next = this.held.shift()
    if (next) {
      this.running.push(next.text)
      this.truth.took(next.text, next.id)
    }
    return next
  }
}

export const opening = new AsyncLocalStorage<string>()
export const tools = new Map<string, StandInTool>()
let truth: Truth
export const tellsTo = (t: Truth) => void (truth = t)
const opened = <T extends StandInTool>(sessionId: string, tool: T): T => (tools.set(sessionId, tool), tool)
const RACE = 'another Claude Code process is refreshing the sign-in'

class ClaudeCli extends StandInTool {
  private readonly ids: string[] = []
  private readonly inbox: Frame[] = []
  private wake = () => {}
  private gone = false
  private said = 0
  private asked = 0
  constructor(truth: Truth, private readonly older: boolean, private readonly canUseTool: CanUseTool | undefined) {
    super(truth)
  }
  override asks(agent = false): void {
    const card = `card-${++this.asked}`
    this.opens(card, this.canUseTool?.('AskUserQuestion', { questions: [{ question: 'Which?', header: 'Pick', multiSelect: false, options: [{ label: 'A', description: '' }] }] }, { signal: new AbortController().signal, toolUseID: card, requestId: card, ...(agent ? { agentID: 'agent' } : {}) }))
  }
  override fails(unread = false): void {
    if (unread) this.ids.push(...this.held.splice(0).map((h) => h.id))
    this.result({ subtype: 'error_during_execution', is_error: true })
  }
  override limits(): void {
    this.say({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour' } })
    this.result({ subtype: 'success', is_error: true, result: 'limit reached' })
  }

  say(...frames: Frame[]): void {
    this.inbox.push(...frames)
    this.wake()
  }
  async read(prompt: AsyncIterable<{ uuid: string; message: { content: { text: string }[] } }>): Promise<void> {
    for await (const u of prompt) this.held.push({ id: u.uuid, text: u.message.content.map((c) => c.text).join('') })
  }
  async *messages() {
    while (!this.gone || this.inbox.length > 0) {
      while (this.inbox.length > 0) yield this.inbox.shift()
      if (!this.gone) await new Promise<void>((r) => (this.wake = r))
    }
  }
  override starts(): void {
    this.say(this.speaks())
  }
  override calls(callId: string): void {
    this.say({ type: 'assistant', parent_tool_use_id: null, message: { id: `m${++this.said}`, role: 'assistant', content: [{ type: 'tool_use', id: callId, name: 'Bash', input: { command: 'sleep 60' } }] } })
  }
  private speaks(id?: string): Frame {
    return { type: 'assistant', parent_tool_use_id: null, ...(this.older || !id ? {} : { user_message_uuid: id }), message: { id: `m${++this.said}`, role: 'assistant', content: [{ type: 'text', text: 'on it' }] } }
  }
  take(): void {
    const next = this.takes()
    if (!next) return
    this.ids.push(next.id)
    this.say(...(this.older ? [] : [{ type: 'command_lifecycle', command_uuid: next.id, state: 'started' }]), this.speaks(next.id))
  }
  private result(how: Frame): void {
    this.running = []
    const ids = this.ids.splice(0)
    this.say({ type: 'result', ...(this.older ? {} : { user_message_uuids: ids }), modelUsage: {}, total_cost_usd: 0, ...how })
  }
  end(): void {
    if (this.ids.length > 0) this.result({ subtype: 'success', is_error: false, result: '' })
  }
  private raced = false
  override race(): void {
    if (this.ids.length !== 1 || this.raced) return
    this.raced = true
    for (const text of this.running) this.truth.lost(text)
    this.result({ subtype: 'success', is_error: true, result: RACE })
  }
  crash(): void {
    this.gone = true
    this.dies()
    this.wake()
  }
  query() {
    return {
      [Symbol.asyncIterator]: () => this.messages(),
      interrupt: async () => {
        const cancelled = this.older ? [] : this.held.splice(0).map((h) => h.id)
        if (this.ids.length > 0) this.result({ subtype: 'error_during_execution', is_error: true })
        return this.older ? undefined : { cancelled, still_queued: [] }
      },
      close: () => this.crash(),
      supportedCommands: async () => [],
      getContextUsage: async () => undefined,
    }
  }
}

export const olderClaude = new Set<string>()

export const claudeSdk = () => ({
  query: ({ prompt, options }: { prompt: Parameters<ClaudeCli['read']>[0]; options?: { canUseTool?: CanUseTool; resume?: string } }) => {
    const id = opening.getStore()!
    const older = olderClaude.has(id)
    const cli = opened(id, new ClaudeCli(truth, older, options?.canUseTool))
    cli.say({ type: 'system', subtype: 'init', session_id: options?.resume ?? `conversation-${id}`, claude_code_version: older ? '2.1.200' : '2.1.296', capabilities: older ? [] : ['interrupt_receipt_v1', 'interrupt_cancel_queued_v1'], slash_commands: [] })
    void cli.read(prompt)
    return cli.query()
  },
})

type CodexHandlers = { onNotification(n: { method: string; params: unknown }): void; onServerRequest(r: { id: number; method: string; params: unknown }): void; onExit(code: number | null, expected: boolean): void }
type Asked = { id: string; resolve(v: unknown): void; reject(e: Error): void }

export class CodexServer extends StandInTool {
  private readonly asked = new Map<string, Asked>()
  private turn: string | null = null
  private turns = 0
  private closed = false
  private readonly sessionId: string
  private thread: string

  constructor(private readonly handlers: CodexHandlers, opts: { sessionId: string }) {
    super(truth)
    this.sessionId = opts.sessionId
    this.thread = `thread-${opts.sessionId}`
    opened(opts.sessionId, this)
  }
  noteTree(): void {}

  private tell(method: string, params: Frame): void {
    this.handlers.onNotification({ method, params: { threadId: this.thread, ...params } })
  }
  request(method: string, params: { clientUserMessageId: string; input: { text: string }[]; threadId?: string }): Promise<unknown> {
    if (method === 'thread/start' || method === 'thread/resume') return Promise.resolve({ thread: { id: (this.thread = params.threadId ?? this.thread) } })
    if (method === 'turn/interrupt') {
      setImmediate(() => this.completes('interrupted'))
      return Promise.resolve({})
    }
    if (method !== 'turn/start') return Promise.resolve({})
    const id = params.clientUserMessageId
    this.held.push({ id, text: params.input.map((i) => i.text).join('\n') })
    if (this.turn !== null) return Promise.resolve({ turn: { id: this.turn } })
    return new Promise((resolve, reject) => this.asked.set(id, { id, resolve, reject }))
  }
  take(): void {
    const next = this.takes()
    if (!next) return
    const turn = (this.turn ??= `turn-${++this.turns}`)
    if (this.running.length === 1) this.tell('turn/started', { turn: { id: turn } })
    this.tell('item/started', { turnId: turn, item: { type: 'userMessage', clientId: next.id } })
    this.asked.get(next.id)?.resolve({ turn: { id: turn } })
    this.asked.delete(next.id)
  }
  hookBlocks(status = 'completed'): void {
    const ask = this.asked.get(this.held.shift()!.id)!
    const turn = { id: `turn-${++this.turns}` }
    this.asked.delete(ask.id)
    ask.resolve({ turn })
    this.tell('turn/started', { turn })
    this.tell('turn/completed', { turn: { ...turn, status } })
  }
  override refuse(begun = false): void {
    const ask = this.asked.get(this.held[0]?.id ?? '')
    if (!ask) return
    if (begun) this.tell('turn/started', { turn: { id: (this.turn = `turn-${++this.turns}`) } })
    this.held.shift()
    this.asked.delete(ask.id)
    ask.reject(new Error('busy'))
  }
  override calls(callId: string, command = true): void {
    this.tell('item/started', { turnId: this.turn, item: command ? { type: 'commandExecution', id: callId, command: 'sleep 60', status: 'inProgress' } : { type: 'mcpToolCall', id: callId, server: 'docs', tool: 'read', arguments: {}, status: 'inProgress' } })
  }
  private completes(status: string): void {
    const turn = this.turn
    if (turn === null || this.closed) return
    const joined = () => this.held.findIndex((h) => !this.asked.has(h.id))
    for (let at = joined(); at >= 0; at = joined()) {
      if (status === 'interrupted') this.held.splice(at, 1)
      else this.take()
    }
    this.turn = null
    this.running = []
    for (const card of this.cards) if (card.startsWith('own')) this.cards.delete(card)
    this.tell('turn/completed', { turn: { id: turn, status } })
  }
  end(): void {
    this.completes('completed')
  }
  override fails(): void {
    this.completes('failed')
  }
  override limits(): void {
    this.tell('account/rateLimits/updated', { rateLimits: { rateLimitReachedType: 'primary', primary: { usedPercent: 100 } } })
    this.completes('failed')
  }
  crash(): void {
    if (this.closed) return
    this.closed = true
    this.dies()
    this.handlers.onExit(1, false)
  }
  notify(): void {}
  respond(): void {}
  stderrTail(): string {
    return ''
  }
  async dispose(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await truth.closing.get(this.sessionId)
    this.dies()
  }
}

class AcpAgent extends StandInTool {
  private picking = false
  readonly peer = new FakeAcpPeer((method, params) => this.answer(method, params))

  constructor(private readonly sessionId: string, private readonly isGrok: boolean, private readonly takesOver: boolean) {
    super(truth)
  }
  private async answer(method: string, params: Frame): Promise<Answer> {
    if (method === 'initialize') return { result: { ...INIT_RESULT, agentCapabilities: { ...INIT_RESULT.agentCapabilities, sessionCapabilities: { close: {} } } } }
    if (method === 'session/new') return { result: { sessionId: `ses-${this.sessionId}`, models: { availableModels: [{ modelId: 'one', _meta: { totalContextTokens: 200_000 } }] }, configOptions: [{ id: 'model', category: 'model', type: 'select', currentValue: 'one', options: [{ value: 'one' }, { value: 'two' }] }] } }
    if (method === 'session/set_config_option') return this.picking ? { hold: true } : { result: {} }
    if (method === 'session/close') await truth.closing.get(this.sessionId)
    if (method === 'session/cancel') setImmediate(() => this.answers('cancelled'))
    if (method === '_x.ai/queue/remove') this.removes(params.id)
    if (method !== 'session/prompt') return { result: {} }
    this.held.push({ id: String((params._meta as Frame | undefined)?.promptId), text: (params.prompt as { text: string }[]).at(-1)!.text })
    if (this.running.length === 0 ? !this.own : !this.isGrok && !this.takesOver) this.takes()
    if (this.takesOver) this.tell('session/update', { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'on it' } } })
    return { hold: true }
  }
  take(): void {
    this.picking = false
    this.peer.release('session/set_config_option', { result: {} })
    if (this.own || this.running.length === 0) return
    const read = this.takes()
    if (!read) return
    if (this.takesOver) return this.replied(this.running.shift()!, { result: { stopReason: 'end_turn' } })
    this.running.pop()
    this.tell('_x.ai/session/interjection', { interjectionId: read.id })
    this.replied(read.text, { result: { stopReason: 'cancelled' } })
  }
  private removes(id: unknown): void {
    const at = this.held.findIndex((h) => h.id === id)
    if (at >= 0) this.replied(this.held.splice(at, 1)[0]!.text, { result: { stopReason: 'cancelled' } })
  }
  private replied(text: string, answer: Answer): void {
    this.peer.release('session/prompt', answer, JSON.stringify(text))
  }
  private runsHeld(): void {
    if (this.isGrok) this.tell('_x.ai/queue/changed', { runningPromptId: this.takes()?.id })
  }
  private owns = 0
  private tell(method: string, params: Frame): void {
    this.peer.write({ jsonrpc: '2.0', method, params: { sessionId: `ses-${this.sessionId}`, ...params } })
  }
  override begins(): void {
    if (!this.isGrok || this.own || this.running.length > 0) return
    this.own = `task-completed-${++this.owns}`
    this.tell('_x.ai/queue/changed', { runningPromptId: this.own })
  }
  override replies(input_tokens: number): void {
    this.tell('session/update', { update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact' }] } })
    this.tell('_x.ai/session_notification', { update: { sessionUpdate: 'response_completed', usage: { input_tokens } } })
  }
  private answers(stop_reason: string, error?: Frame): void {
    if (this.own) {
      this.tell('_x.ai/session_notification', { update: { sessionUpdate: 'turn_completed', prompt_id: this.own, stop_reason, error } })
      this.own = null
      return this.runsHeld()
    }
    while (this.takesOver && this.takes());
    const over = this.running.splice(0)
    this.runsHeld()
    for (const text of over) this.replied(text, error ? { error: error as { code: number; message: string } } : { result: { stopReason: stop_reason } })
  }
  end(): void {
    this.answers('end_turn')
  }
  override fails(): void {
    this.answers('refusal')
  }
  override limits(): void {
    this.answers('rate_limit', { code: -32003, message: 'limit reached' })
  }
  override calls(toolCallId: string): void {
    this.tell('session/update', { update: { sessionUpdate: 'tool_call', toolCallId, kind: 'execute', title: 'sleep 60', status: 'in_progress', rawInput: { command: 'sleep 60' } } })
  }
  private asked = 0
  override asks(): void {
    const card = `ask-${++this.asked}`
    this.opens(card, this.peer.ask('elicitation/create', {
      sessionId: `ses-${this.sessionId}`,
      toolCallId: card,
      message: 'Questions',
      requestedSchema: { properties: { q1: { type: 'string', title: 'Which?', oneOf: [{ const: '1', title: 'A' }] } } },
    }))
  }
  crash(): void {
    this.dies()
    this.peer.exit(1)
  }
  override picks(): void {
    this.picking = true
  }
}

const profile = (name: string, shape: AcpToolShape | undefined): AcpProfile => ({
  descriptor: { name, label: name, mark: 'F', install: 'install it', login: 'log in' },
  capabilities: { verbosities: [], exclusiveWriter: false },
  surface: undefined as never,
  launch: async () => ({ command: name, args: ['acp'] }),
  detect: async () => ({ tool: name, installed: true, loggedIn: true, detail: '' }),
  installedVersion: async () => '0.0.1',
  shape: { ...shape, onConfigOptions: () => {} },
})

export function acpAdapter({ descriptor: { name }, shape }: Pick<AcpProfile, 'descriptor' | 'shape'>): AgentAdapter {
  class Acp extends AcpAdapter {
    readonly tool = name
  }
  return new Acp(profile(name, shape), () => {
    const id = opening.getStore()!
    return opened(id, new AcpAgent(id, shape?.agentTurn !== undefined, shape?.joinedPromptTakesOver === true)).peer
  }, 60_000)
}

export function standing(adapter: AgentAdapter): AgentAdapter {
  const create = adapter.createSession.bind(adapter)
  return Object.assign(adapter, {
    detect: async () => ({ tool: adapter.tool, installed: true, loggedIn: true, detail: '' }),
    listExternalSessions: undefined,
    readExternalHistory: undefined,
    createSession: async (opts: CreateSessionOpts, emit: EventSink) => {
      await truth.starting?.get(opts.sessionId)
      return opening.run(opts.sessionId, () => create(opts, emit))
    },
  })
}
