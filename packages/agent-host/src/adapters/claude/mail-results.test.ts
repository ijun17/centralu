import { describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import type { SessionHandle } from '../contract.js'
import { CLAUDE_CLI } from './recorded.test-helpers.js'

const wire = vi.hoisted(() => ({
  written: [] as Record<string, unknown>[],
  say: (_m: Record<string, unknown>) => {},
  ended: {},
  hold: null as Promise<void> | null,
}))

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ prompt }: { prompt: AsyncIterable<Record<string, unknown>> }) => {
    void (async () => {
      for await (const u of prompt) {
        wire.written.push(u)
        await wire.hold
      }
    })()
    const inbox: Record<string, unknown>[] = []
    let wake: (() => void) | null = null
    wire.say = (m) => {
      inbox.push(m)
      wake?.()
    }
    return {
      [Symbol.asyncIterator]: () => ({
        next: async (): Promise<IteratorResult<unknown>> => {
          while (inbox.length === 0) await new Promise<void>((r) => (wake = r))
          const value = inbox.shift()
          return { value, done: value === wire.ended }
        },
      }),
      interrupt: async () => {},
      close: () => {},
      supportedCommands: async () => [{ name: 'goal' }],
      getContextUsage: async () => undefined,
    }
  },
}))

const { ClaudeAdapter } = await import('./index.js')
const tick = () => new Promise((r) => setTimeout(r, 20))

const init = { type: 'system', subtype: 'init', session_id: 'x', claude_code_version: '2.1.296', capabilities: ['interrupt_receipt_v1', 'interrupt_cancel_queued_v1'], slash_commands: ['goal'] }
const result = (uuids: string[]) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: '',
  user_message_uuids: uuids,
  modelUsage: { claude: { inputTokens: 10, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } },
  total_cost_usd: 0.01,
})
const uuidOfLast = () => String(wire.written.at(-1)?.uuid)

async function session(events: NormalizedEvent[], said: Record<string, unknown> = init) {
  wire.written.length = 0
  const handle = await new ClaudeAdapter(CLAUDE_CLI).createSession({ sessionId: 'm1', cwd: '/tmp', permissionPreset: 'ask' }, (e) => events.push(e))
  handle.send('start', {})
  await tick()
  wire.say(said)
  await tick()
  return handle
}

describe('the answer to a quiet input', () => {
  it('is no finished turn and no second reading of the usage, and a result that also answers a real input still is one', async () => {
    const events: NormalizedEvent[] = []
    const handle = await session(events)
    wire.say(result([uuidOfLast()]))
    await tick()
    expect(events.filter((e) => e.type === 'turn_complete')).toHaveLength(1)
    events.length = 0

    handle.send('<centralu-mail/>', { origin: { kind: 'channel', server: 'centralu' }, quiet: true })
    await tick()
    const quiet = uuidOfLast()
    wire.say(result([quiet]))
    await tick()
    expect(events.filter((e) => e.type === 'turn_complete' || e.type === 'usage_update')).toEqual([])

    handle.send('quiet again', { quiet: true })
    handle.send('a real message', {})
    await tick()
    const ids = wire.written.slice(-2).map((m) => String(m.uuid))
    wire.say(result(ids))
    await tick()
    expect(events.filter((e) => e.type === 'turn_complete')).toHaveLength(1)
    await handle.dispose()
  })
})

describe('a quiet input written just before a message of the person', () => {
  it.each([
    ['named by its result', (quiet: string) => result([quiet])],
    ['unnamed, as Claude Code 2.1.263 answers it', () => ({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, result: '', modelUsage: {} })],
  ])('leaves the turn of that message running until its own result: %s', async (_how, quietResult) => {
    const events: NormalizedEvent[] = []
    const handle = await session(events)
    wire.say(result([uuidOfLast()]))
    await tick()
    events.length = 0
    const turnEvents = () => events.filter((e) => e.type === 'turn_complete' || (e.type === 'state_change' && e.state === 'working')).map((e) => e.type)

    handle.send('what a mini app added', { origin: { kind: 'channel', server: 'centralu' }, quiet: true })
    handle.send('hello', { origin: { kind: 'human' } })
    await tick()
    const [quiet, person] = wire.written.slice(-2).map((m) => String(m.uuid))
    wire.say(quietResult(quiet!))
    await tick()
    handle.send('and more', { origin: { kind: 'human' } })
    await tick()
    expect(turnEvents()).toEqual(['state_change'])

    wire.say(result([person!, uuidOfLast()]))
    await tick()
    expect(turnEvents()).toEqual(['state_change', 'turn_complete'])
    await handle.dispose()
  })
})

describe('a quiet input the CLI ran a turn for', () => {
  it('is a turn: the session went to working and its result, naming only the quiet input, ends it (#1827)', async () => {
    const events: NormalizedEvent[] = []
    const handle = await session(events)
    wire.say(result([uuidOfLast()]))
    await tick()
    events.length = 0

    handle.send('<centralu-nudge/>', { origin: { kind: 'channel', server: 'centralu' }, quiet: true })
    await tick()
    const quiet = uuidOfLast()
    wire.say({ type: 'assistant', user_message_uuid: quiet, message: { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'carrying on' }] } })
    await tick()
    expect(events.filter((e) => e.type === 'state_change' && e.state === 'working')).toHaveLength(1)
    wire.say(result([quiet]))
    await tick()
    expect(events.filter((e) => e.type === 'turn_complete')).toHaveLength(1)

    events.length = 0
    handle.send('<centralu-nudge/>', { origin: { kind: 'channel', server: 'centralu' }, quiet: true })
    await tick()
    wire.say(result([uuidOfLast()]))
    await tick()
    expect(events.filter((e) => e.type === 'turn_complete' || e.type === 'usage_update')).toEqual([])
    await handle.dispose()
  })
})

describe('a turn the CLI runs on its own', () => {
  it('names no input, yet is a turn: working when its first output comes, ended by its result (#1830)', async () => {
    const events: NormalizedEvent[] = []
    const handle = await session(events)
    wire.say(result([uuidOfLast()]))
    await tick()
    events.length = 0

    wire.say({ type: 'assistant', message: { id: 'a9', role: 'assistant', content: [{ type: 'text', text: 'the task finished' }] } })
    await tick()
    expect(events.filter((e) => e.type === 'state_change' && e.state === 'working')).toHaveLength(1)
    wire.say(result([]))
    await tick()
    expect(events.filter((e) => e.type === 'turn_complete')).toHaveLength(1)
    await handle.dispose()
  })
})

describe('a wake that is tracked', () => {
  it('is taken when a turn runs for it, before that turn ends, and failed when the process closes with it still queued', async () => {
    const events: NormalizedEvent[] = []
    const handle = await session(events)
    wire.say(result([uuidOfLast()]))
    await tick()

    const seen: string[] = []
    const wakeIt = handle.sendTracked
    expect(wakeIt).toBeTypeOf('function')
    void handle.sendTracked!('wake', { accepted: () => seen.push('accepted'), complete: () => seen.push('complete'), fail: (e) => seen.push(`fail:${e.message}`) }, { origin: { kind: 'channel', server: 'centralu' } })
    await tick()
    expect(wire.written.at(-1)).toMatchObject({ origin: { kind: 'channel', server: 'centralu' } })
    expect(seen).toEqual([])
    const wakeUuid = uuidOfLast()
    wire.say({ type: 'assistant', user_message_uuid: wakeUuid, message: { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'on it' }] } })
    await tick()
    expect(seen).toEqual(['accepted'])
    wire.say(result([wakeUuid]))
    await tick()
    expect(seen).toEqual(['accepted', 'complete'])

    void handle.sendTracked!('lost', { accepted: () => seen.push('accepted'), complete: () => seen.push('complete'), fail: () => seen.push('fail') })
    await tick()
    await handle.dispose()
    expect(seen.at(-1)).toBe('fail')
  })
})

describe('the inputs the CLI holds (`queuedInputs`, #2036)', () => {
  it('counts a message written and not yet named by a result, never a quiet note, so the host can send its own after them', async () => {
    const events: NormalizedEvent[] = []
    const handle = await session(events)
    expect(handle.queuedInputs?.()).toBe(1)
    wire.say(result([uuidOfLast()]))
    await tick()
    expect(handle.queuedInputs?.()).toBe(0)
    handle.send('<centralu-nudge/>', { origin: { kind: 'channel', server: 'centralu' }, quiet: true })
    await tick()
    expect(handle.queuedInputs?.()).toBe(0)
    handle.send('a message of the person', { origin: { kind: 'human' } })
    await tick()
    expect(handle.queuedInputs?.()).toBe(1)
    wire.say(result([uuidOfLast()]))
    await tick()
    expect(handle.queuedInputs?.()).toBe(0)
    await handle.dispose()
  })

  it('counts the messages in the adapter’s queue and a tracked input not yet taken, never a quiet note, while the CLI is not reading (#2318 review)', async () => {
    const events: NormalizedEvent[] = []
    const handle = await session(events)
    wire.say(result([uuidOfLast()]))
    await tick()
    let release!: () => void
    wire.hold = new Promise<void>((r) => (release = r))
    handle.send('being read', { origin: { kind: 'human' } })
    await tick()
    handle.send('<centralu-nudge/>', { origin: { kind: 'channel', server: 'centralu' }, quiet: true })
    void handle.sendTracked?.('a parent note', undefined)
    handle.send('waiting for a turn', { origin: { kind: 'human' } })
    await tick()
    expect(handle.queuedInputs?.()).toBe(3)
    wire.hold = null
    release()
    await handle.dispose()
  })

  it("counts a tracked input at the end of a turn the CLI ran on its own before it, and not once that input's turn named it (#2318 review)", async () => {
    const seen: { inputs: readonly string[] | null | undefined; queued: number | undefined }[] = []
    wire.written.length = 0
    const handle: SessionHandle = await new ClaudeAdapter(CLAUDE_CLI).createSession({ sessionId: 'm1', cwd: '/tmp', permissionPreset: 'ask' }, (e) => {
      if (e.type === 'turn_complete') seen.push({ inputs: handle.turnInputs?.(), queued: handle.queuedInputs?.() })
    })
    handle.send('start', {})
    await tick()
    wire.say(init)
    wire.say(result([uuidOfLast()]))
    await tick()
    seen.length = 0
    void handle.sendTracked!('a task', undefined, { origin: { kind: 'channel', server: 'centralu' } })
    await tick()
    const task = uuidOfLast()
    wire.say(init)
    wire.say({ type: 'assistant', message: { id: 'n1', role: 'assistant', content: [{ type: 'text', text: 'The background command finished.' }] } })
    wire.say(result([]))
    await tick()
    expect(seen).toEqual([{ inputs: [], queued: 1 }])
    wire.say({ type: 'assistant', user_message_uuid: task, message: { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'on it' }] } })
    await tick()
    expect(handle.queuedInputs?.()).toBe(0)
    wire.say(result([task]))
    await tick()
    expect(seen.at(-1)).toEqual({ inputs: [task], queued: 0 })
    await handle.dispose()
  })

  it('does not count for ever an input a result that named nothing answered: the next result that names a later input clears it', async () => {
    const events: NormalizedEvent[] = []
    const handle = await session(events)
    wire.say(result([uuidOfLast()]))
    await tick()
    handle.send('stopped before it was answered', { origin: { kind: 'human' } })
    await tick()
    const stale = uuidOfLast()
    expect(handle.queuedInputs?.()).toBe(1)
    wire.say(result([]))
    await tick()
    expect(handle.queuedInputs?.()).toBe(1)
    handle.send('the next message', { origin: { kind: 'human' } })
    await tick()
    expect(handle.queuedInputs?.()).toBe(2)
    wire.say(result([uuidOfLast()]))
    await tick()
    expect(handle.queuedInputs?.()).toBe(0)
    expect(stale).not.toBe(uuidOfLast())
    await handle.dispose()
  })

  it('holds nothing after a result of a CLI too old to name the inputs it answered', async () => {
    const handle = await session([], { ...init, claude_code_version: '2.1.200', capabilities: [] })
    expect(handle.queuedInputs?.()).toBe(1)
    wire.say(result([]))
    await tick()
    expect(handle.queuedInputs?.()).toBe(0)
    await handle.dispose()
  })
})

describe('a mail handed over while a turn runs (#3044)', () => {
  const said = (text: string, uuid?: string) => ({ type: 'assistant', ...(uuid ? { user_message_uuid: uuid } : {}), message: { id: `a-${text}`, role: 'assistant', content: [{ type: 'text', text }] } })
  const lifecycle = (uuid: string, state: string) => ({ type: 'command_lifecycle', command_uuid: uuid, state })
  const mailed = async (handle: SessionHandle, text: string, log: string[]) => {
    const note = (what: string) => () => void log.push(`${text} ${what}`)
    handle.sendTracked!(text, { read: note('read'), accepted: note('given'), complete: note('done'), fail: note('failed') }).catch(() => {})
    await tick()
    return uuidOfLast()
  }
  const running = async () => {
    const log: string[] = []
    const handle = await session([])
    wire.say(said('working', uuidOfLast()))
    await tick()
    return { log, handle }
  }
  const say = async (...frames: Record<string, unknown>[]) => {
    for (const f of frames) wire.say(f)
    await tick()
  }

  it('is read when the CLI says so, and given at the end of the turn', async () => {
    const { log, handle } = await running()
    const uuid = await mailed(handle, 'mail', log)
    await say(lifecycle(uuid, 'queued'))
    expect(log).toEqual([])
    await say(lifecycle(uuid, 'started'))
    expect(log).toEqual(['mail read'])
    expect(handle.tellsReads!()).toBe(true)
    await say(result([uuid]))
    expect(log).toEqual(['mail read', 'mail given', 'mail done'])
    await handle.dispose()
  })

  it('is given at the end of the turn by a CLI that never says it read it', async () => {
    const { log, handle } = await running()
    const uuid = await mailed(handle, 'mail', log)
    expect(handle.tellsReads!()).toBe(false)
    await say(result([uuid]))
    expect(log).toEqual(['mail given', 'mail done'])
    await handle.dispose()
  })

  it('of two, only the one the CLI had not read fails when the turn is stopped', async () => {
    const { log, handle } = await running()
    const first = await mailed(handle, 'first', log)
    await mailed(handle, 'second', log)
    await say(lifecycle(first, 'started'))
    expect(handle.stopping!()).toBe(false)
    handle.interrupt()
    expect(handle.stopping!()).toBe(true)
    expect(log.filter((l) => !l.startsWith('first failed'))).toEqual(['first read', 'first given', 'second failed'])
    await say({ ...result([first]), subtype: 'error_during_execution', is_error: true })
    expect(handle.stopping!()).toBe(false)
    await handle.dispose()
  })

  it('counts as given when the turn it was read in fails', async () => {
    const { log, handle } = await running()
    const uuid = await mailed(handle, 'mail', log)
    await say(lifecycle(uuid, 'started'), { ...result([uuid]), is_error: true, result: 'API Error: 529 Overloaded' })
    expect(log).toEqual(['mail read', 'mail given', 'mail failed'])
    await handle.dispose()
  })

  it.each([
    ['is ended', (handle: SessionHandle) => handle.dispose()],
    ['crashes', () => say(wire.ended)],
  ])('is not given when the process %s after it was read: the CLI saves its conversation a moment later', async (_, end) => {
    const { log, handle } = await running()
    const uuid = await mailed(handle, 'mail', log)
    await say(lifecycle(uuid, 'started'))
    await end(handle)
    expect(log).toEqual(['mail read', 'mail failed'])
    await handle.dispose()
  })

  it('that opens the next turn together with a typed message is read before the answer to both, not when the CLI takes it up', async () => {
    const { log, handle } = await running()
    const mail = await mailed(handle, 'mail', log)
    handle.send('typed', { origin: { kind: 'human' } })
    await tick()
    const typed = uuidOfLast()
    await say(result([]), lifecycle(mail, 'started'), lifecycle(typed, 'started'))
    expect(log).toEqual([])
    await say(said('answer', typed))
    expect(log).toEqual(['mail read'])
    await handle.dispose()
  })
})
