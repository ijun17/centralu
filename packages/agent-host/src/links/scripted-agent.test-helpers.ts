import type { AdapterCapabilities, ApprovalDecision, Attachment, QuestionAnswer, ToolName } from '@cc/protocol'
import { withAttachmentPaths, type AgentAdapter, type CreateSessionOpts, type EventSink, type InputReports, type SessionHandle, type SessionToolCalls } from '../adapters/contract.js'

class ScriptedHandle implements SessionHandle {
  readonly externalId: string
  private seq = 0
  private approvals = new Set<string>()
  private questions = new Set<string>()
  private open = false
  private readonly held: { text: string; id?: string }[] = []
  private taking: string[] = []
  private ending: readonly string[] | null = null
  private starting: readonly string[] | null = null
  private opening = false
  private announced = false
  private hold: boolean
  private gate: (() => void) | null = null
  private answerGate: Promise<void> | null = null

  constructor(
    readonly sessionId: string,
    private readonly emit: EventSink,
    private readonly immediate = false,
    private readonly queueBehind = false,
    holdNext = false,
    private readonly tools?: SessionToolCalls,
    private readonly inputs?: InputReports,
  ) {
    this.externalId = `scripted-${sessionId}`
    this.hold = holdNext
    if (queueBehind) {
      this.turnInputs = () => this.ending
      this.turnStartInputs = () => this.starting
    }
  }

  turnInputs?(): readonly string[] | null
  turnStartInputs?(): readonly string[] | null

  holdAnswer(): () => void {
    let go!: () => void
    this.answerGate = new Promise<void>((resolve) => (go = resolve))
    return go
  }

  release(): void {
    const begin = this.gate
    this.gate = null
    begin?.()
  }

  send(words: string, opts?: { id?: string; attachments?: readonly Attachment[] }): void {
    const text = withAttachmentPaths(words, opts?.attachments)
    if (opts?.id) this.inputs?.took([opts.id])
    if (this.queueBehind && (this.open || this.opening)) {
      this.held.push({ text, ...(opts?.id ? { id: opts.id } : {}) })
      if (!this.open && !this.announced) {
        this.announced = true
        this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
      }
      return
    }
    if (this.queueBehind) this.taking = opts?.id ? [opts.id] : []
    else this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
    if (this.immediate) return this.turn(text)
    setTimeout(() => this.turn(text), 20)
  }

  private turn(text: string): void {
    this.open = true
    const id = `${this.sessionId.slice(0, 8)}-${++this.seq}`
    const bare = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    const quoted = /^\[Centralu\] /m.test(bare) ? bare.split('\n').filter((l) => l.startsWith('> ')).join('\n') : bare
    const said = quoted.replace(/^(> )?\[.*\]$/gm, '')
    if (/approve/i.test(said)) {
      this.approvals.add(id)
      this.emit({ type: 'approval_request', sessionId: this.sessionId, requestId: id, detail: { kind: 'command', command: 'echo linked', cwd: '.' } })
      return
    }
    if (/usage limit/i.test(said)) {
      this.open = false
      this.emit({ type: 'limit_reached', sessionId: this.sessionId, resumeAt: new Date(Date.now() + 60 * 60_000).toISOString(), windowMins: 300 })
      this.emit({ type: 'error', sessionId: this.sessionId, error: { code: 'internal', message: "You've hit your session limit · resets 1:20am", retryable: true, data: { reason: 'usage_limit' } } })
      return
    }
    if (/fail the turn/i.test(said)) {
      this.open = false
      this.emit({ type: 'error', sessionId: this.sessionId, error: { code: 'internal', message: 'scripted failure', retryable: false } })
      return
    }
    if (/mail the person/i.test(said) && this.tools) {
      void this.tools.run('mail', { action: 'send', args: { to: 'person', kind: 'note', text: 'The parser is ported.' } }).then((r) => this.say(r.text))
      return
    }
    if (/\blong job\b/i.test(said) || said.includes('Continue where you stopped')) {
      this.emit({ type: 'message_delta', sessionId: this.sessionId, role: 'assistant', text: 'working on it…' })
      return
    }
    if (/question/i.test(said)) {
      this.questions.add(id)
      this.emit({
        type: 'question_request',
        sessionId: this.sessionId,
        requestId: id,
        questions: [{ question: 'Proceed?', header: 'Proceed', multiSelect: false, options: [{ label: 'Yes', description: '' }, { label: 'No', description: '' }] }],
      })
      return
    }
    this.say(`echo: ${text}`)
  }

  finish(text: string): void {
    this.say(text)
  }

  private say(text: string): void {
    this.emit({ type: 'message_delta', sessionId: this.sessionId, role: 'assistant', text })
    this.ending = this.taking
    this.emit({ type: 'turn_complete', sessionId: this.sessionId })
    this.ending = null
    this.open = false
    const next = this.held.shift()
    if (next !== undefined) {
      this.opening = true
      const begin = () => {
        this.opening = false
        this.taking = next.id ? [next.id] : []
        if (!this.announced) {
          this.starting = this.taking
          this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'working' })
          this.starting = null
        }
        this.announced = false
        this.turn(next.text)
      }
      if (this.hold) {
        this.hold = false
        this.gate = begin
      } else {
        setTimeout(begin, 20)
      }
    }
  }

  respondApproval(requestId: string, decision: ApprovalDecision): boolean {
    if (!this.approvals.delete(requestId)) return false
    this.emit({ type: 'approval_resolved', sessionId: this.sessionId, requestId, decision })
    setTimeout(() => this.say(decision === 'deny' ? 'denied' : 'approved'), 20)
    return true
  }

  answerQuestion(requestId: string, answers: QuestionAnswer[]): boolean {
    if (!this.questions.delete(requestId)) return false
    this.emit({ type: 'question_resolved', sessionId: this.sessionId, requestId })
    const say = () => this.say(`answered: ${answers.flatMap((a) => a.answers).join(', ')}`)
    if (this.answerGate) void this.answerGate.then(say)
    else setTimeout(say, 20)
    this.answerGate = null
    return true
  }

  interrupt(): void {
    this.open = false
    this.emit({ type: 'state_change', sessionId: this.sessionId, state: 'waiting_input', reason: 'interrupted' })
  }

  async listCommands() {
    return [{ name: 'scripted', description: 'A scripted command' }]
  }

  async dispose(): Promise<void> {}
}

export class ScriptedAdapter implements AgentAdapter {
  readonly capabilities: AdapterCapabilities
  readonly descriptor: AgentAdapter['descriptor']
  readonly created: string[] = []
  private readonly handles = new Map<string, ScriptedHandle>()

  constructor(
    readonly tool: ToolName = 'claude',
    private readonly immediate = false,
    private readonly queueBehind = false,
    private readonly holdNext = false,
  ) {
    this.capabilities = {
      approvals: true,
      contextUsage: 'none',
      resume: true,
      autoTitle: false,
      ...(queueBehind ? { midTurnInput: true } : {}),
      attachments: ['image'],
      verbosities: [],
      exclusiveWriter: false,
      backgroundTasks: false,
    }
    this.descriptor = { name: tool, label: `Scripted ${tool}`, mark: tool.slice(0, 1).toUpperCase(), install: 'none', login: 'none' }
  }

  async detect() {
    return { tool: this.tool, installed: true, loggedIn: true, detail: 'scripted' }
  }

  async createSession(opts: CreateSessionOpts, emit: EventSink): Promise<SessionHandle> {
    this.created.push(opts.sessionId)
    const handle = new ScriptedHandle(opts.sessionId, emit, this.immediate, this.queueBehind, this.holdNext, opts.centraluTools, opts.inputs)
    this.handles.set(opts.sessionId, handle)
    return handle
  }

  holdAnswer(sessionId: string): () => void {
    const handle = this.handles.get(sessionId)
    if (!handle) throw new Error(`no scripted session ${sessionId}`)
    return handle.holdAnswer()
  }

  finish(sessionId: string, text: string): void {
    const handle = this.handles.get(sessionId)
    if (!handle) throw new Error(`no scripted session ${sessionId}`)
    handle.finish(text)
  }

  release(sessionId: string): void {
    this.handles.get(sessionId)?.release()
  }

  async deleteExternalConversation(): Promise<void> {}

  async listModels() {
    return [{ id: 'scripted-1', label: 'Scripted 1', efforts: [], defaultEffort: null, tiers: [] }]
  }
}

export function scriptedAdapters(o: { immediate?: boolean; queueBehind?: boolean; holdNext?: boolean } = {}): Map<ToolName, AgentAdapter> {
  return new Map<ToolName, AgentAdapter>([
    ['claude', new ScriptedAdapter('claude', o.immediate, o.queueBehind, o.holdNext)],
    ['codex', new ScriptedAdapter('codex', o.immediate, o.queueBehind, o.holdNext)],
  ])
}
