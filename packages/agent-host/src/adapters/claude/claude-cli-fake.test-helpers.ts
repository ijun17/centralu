import type { AgentAdapter } from '../contract.js'

type Frame = Record<string, unknown>
type Input = { uuid: string; text: string }
type Prompt = AsyncIterable<{ uuid?: unknown; shouldQuery?: unknown; message?: { content?: unknown } }>

const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((c: { text?: unknown }) => (typeof c?.text === 'string' ? c.text : '')).join('') : ''
const wordsOf = (text: string) => text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
const longTurn = (words: string) => words.includes('long job') || words.includes('Continue where you stopped')

const result = (uuids: readonly string[]): Frame => ({
  type: 'result', subtype: 'success', is_error: false, result: '', user_message_uuids: uuids,
  modelUsage: { claude: { inputTokens: 10, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } }, total_cost_usd: 0,
})

class FakeClaudeProcess {
  readonly ran: string[] = []
  long: Input[] | null = null
  private readonly read: Input[] = []
  private busy = false
  private readonly inbox: Frame[] = []
  private wake: (() => void) | null = null
  private closed = false
  private n = 0

  constructor(
    private readonly cli: FakeClaudeCli,
    private readonly conversation: string,
  ) {}

  start(prompt: Prompt) {
    void (async () => {
      for await (const u of prompt) this.input(String(u.uuid), wordsOf(textOf(u.message?.content)), u.shouldQuery === false)
    })().catch(() => {})
    return {
      [Symbol.asyncIterator]: () => ({
        next: async (): Promise<IteratorResult<Frame>> => {
          while (this.inbox.length === 0 && !this.closed) await new Promise<void>((r) => (this.wake = r))
          const value = this.inbox.shift()
          return value ? { value, done: false } : { value: undefined, done: true }
        },
      }),
      interrupt: async () => {
        if (this.long) this.end(this.long, null)
      },
      close: () => this.stop(),
      supportedCommands: async () => [],
      getContextUsage: async () => undefined,
    }
  }

  finish(words: string): void {
    if (this.long) this.end(this.long, words)
  }

  stop(): void {
    this.closed = true
    this.long = null
    this.wake?.()
  }

  private say(...frames: Frame[]): void {
    if (this.closed) return
    this.inbox.push(...frames)
    const wake = this.wake
    this.wake = null
    wake?.()
  }

  private init(): Frame {
    return { type: 'system', subtype: 'init', session_id: this.conversation, claude_code_version: '2.1.296', capabilities: ['interrupt_receipt_v1', 'interrupt_cancel_queued_v1'], slash_commands: [] }
  }

  private assistant(words: string, uuid?: string): Frame {
    return { type: 'assistant', ...(uuid ? { user_message_uuid: uuid } : {}), message: { id: `${this.conversation}-m${++this.n}`, role: 'assistant', content: [{ type: 'text', text: words }] } }
  }

  private input(uuid: string, text: string, quiet: boolean): void {
    setTimeout(() => {
      if (quiet) return this.say(result([uuid]))
      this.say({ type: 'command_lifecycle', command_uuid: uuid, state: 'queued' })
      this.read.push({ uuid, text })
      this.next()
    }, 5)
  }

  private next(): void {
    if (this.busy || this.read.length === 0) return
    this.busy = true
    const notified = this.cli.takeNotify()
    if (!notified) return this.turn(this.read.shift()!)
    void notified.until.then(() => {
      this.say(this.init(), this.assistant('The background command finished.'), result([]))
      if (notified.how === 'drop') {
        this.ran.push(this.read.shift()!.text)
        this.busy = false
        return
      }
      setTimeout(() => this.turn(this.read.shift()!), 20)
    })
  }

  private turn(input: Input): void {
    this.say(this.init(), this.assistant('working on it', input.uuid))
    this.ran.push(input.text)
    if (longTurn(input.text)) {
      this.long = [input]
      return
    }
    this.end([input], `echo: ${input.text.trim()}`)
  }

  private end(inputs: Input[], words: string | null): void {
    this.long = null
    if (words !== null) this.say(this.assistant(words))
    this.say(words === null ? { ...result(inputs.map((i) => i.uuid)), subtype: 'error_during_execution', is_error: true } : result(inputs.map((i) => i.uuid)))
    this.busy = false
    setTimeout(() => this.next(), 5)
  }
}

export class FakeClaudeCli {
  readonly processes: FakeClaudeProcess[] = []
  private notify: { how: true | 'drop'; until: Promise<void> } | null = null
  private conversations = 0

  sdk() {
    return {
      query: ({ prompt, options }: { prompt: Prompt; options?: { resume?: unknown } }) => {
        const p = new FakeClaudeProcess(this, typeof options?.resume === 'string' ? options.resume : `conversation-${++this.conversations}`)
        this.processes.push(p)
        return p.start(prompt)
      },
    }
  }

  notifyNext(how: true | 'drop' = true, until: Promise<void> = Promise.resolve()): void {
    this.notify = { how, until }
  }

  takeNotify(): { how: true | 'drop'; until: Promise<void> } | null {
    const notified = this.notify
    this.notify = null
    return notified
  }

  ran(words: string): boolean {
    return this.processes.some((p) => p.ran.some((t) => t.includes(words)))
  }

  crash(): void {
    this.processes.at(-1)?.stop()
  }

  finish(words: string): void {
    const open = this.processes.filter((p) => p.long)
    if (open.length !== 1) throw new Error(`${open.length} turns wait for their end`)
    open[0]!.finish(words)
  }

  reset(): void {
    this.processes.length = 0
    this.notify = null
  }
}

export const claudeCli = new FakeClaudeCli()

export function offlineClaude(a: AgentAdapter): AgentAdapter {
  a.listExternalSessions = undefined
  a.readExternalHistory = undefined
  a.detect = async () => ({ tool: 'claude', installed: true, loggedIn: true, detail: 'fake CLI' })
  return a
}
