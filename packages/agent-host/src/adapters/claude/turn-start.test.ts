import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import type { SessionHandle } from '../contract.js'
import { CLAUDE_CLI } from './recorded.test-helpers.js'
import { hosted } from '../../sessions/input-host.test-helpers.js'

type Input = { uuid: string; shouldQuery?: boolean; message: { content: { text: string }[] } }
const cli = vi.hoisted(() => ({
  version: '2.1.296',
  read: [] as Input[],
  answer: null as null | ((input: Input, say: (m: unknown) => void) => void),
  cancelled: [] as string[],
}))

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: ({ prompt }: { prompt: AsyncIterable<Input> }) => {
    const out: unknown[] = []
    let wake: (() => void) | null = null
    const say = (m: unknown) => {
      out.push(m)
      wake?.()
      wake = null
    }
    const init = { type: 'system', subtype: 'init', claude_code_version: cli.version, capabilities: ['interrupt_receipt_v1', 'interrupt_cancel_queued_v1'] }
    void (async () => {
      for await (const input of prompt) {
        if (cli.read.some((r) => r.uuid === input.uuid)) continue
        cli.read.push(input)
        if (cli.answer) cli.answer(input, say)
        else {
          for (const state of ['queued', 'started']) say({ type: 'command_lifecycle', command_uuid: input.uuid, state })
          say(init)
          say({ type: 'assistant', parent_tool_use_id: null, user_message_uuid: input.uuid, message: { id: `m-${input.uuid}`, role: 'assistant', content: [{ type: 'text', text: 'done' }] } })
          say({ type: 'result', subtype: 'success', is_error: false, result: 'done', user_message_uuid: input.uuid, user_message_uuids: [input.uuid], modelUsage: {} })
        }
      }
    })()
    return {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          while (out.length > 0) yield out.shift()
          await new Promise<void>((r) => (wake = r))
        }
      },
      interrupt: async (o?: { cancelQueued?: boolean }) => ({ cancelled: o?.cancelQueued ? cli.cancelled.splice(0) : [], still_queued: [] }),
      close: () => {},
      supportedCommands: async () => [],
      getContextUsage: async () => undefined,
    }
  },
}))

const { ClaudeAdapter } = await import('./index.js')
const { isInputId } = await import('@cc/protocol')
const { TURN_START_MS } = await import('./turn-start.js')

const RACE = 'Failed to refresh OAuth token: another Claude Code process is refreshing it or exited mid-refresh.'

async function session(id: string, agentVersion?: string) {
  cli.read.length = 0
  const events: NormalizedEvent[] = []
  const opts = { sessionId: id, cwd: '/tmp', ...(agentVersion ? { agentVersion } : {}) }
  const handle = await hosted((o, emit) => new ClaudeAdapter({ ...CLAUDE_CLI, retryDelay: () => 10 }).createSession(o, emit), opts, (e) => events.push(e))
  return { handle, events }
}

async function ran(id: string) {
  const s = await session(id)
  await s.handle.sendTracked!('hello')
  await vi.waitFor(() => expect(s.events.at(-1)).toMatchObject({ type: 'turn_complete' }))
  return s
}

afterEach(() => {
  cli.answer = null
  cli.version = '2.1.296'
  vi.useRealTimers()
})

describe('a turn that lost the sign-in refresh race goes again under an id the CLI has not read (#2377)', () => {
  it('runs, and its end answers the input by the input’s own id', async () => {
    const { handle, events } = await session('race')
    cli.answer = (input, say) => {
      cli.answer = null
      say({ type: 'system', subtype: 'init', claude_code_version: cli.version, capabilities: ['interrupt_receipt_v1', 'interrupt_cancel_queued_v1'] })
      say({ type: 'assistant', parent_tool_use_id: null, error: 'server_error', message: { id: 'race', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: RACE }] } })
      say({ type: 'result', subtype: 'success', is_error: true, result: RACE, user_message_uuids: [input.uuid], modelUsage: {} })
    }
    const read = vi.fn()
    await handle.sendTracked!('the task', { complete: () => {}, fail: () => {}, read })
    expect(read).toHaveBeenCalledTimes(1)
    expect(cli.read).toHaveLength(2)
    expect(cli.read[1]!.uuid).not.toBe(cli.read[0]!.uuid)
    expect(isInputId(cli.read[1]!.uuid)).toBe(true)
    expect(events.at(-1)).toMatchObject({ type: 'turn_complete' })
    expect(handle.queuedInputs!()).toBe(0)
    await handle.dispose()
  })

  it('is sent a third time by no later race before the CLI read it again', async () => {
    const { handle, events } = await ran('race-unread')
    const results = (uuid: string, failed: boolean) => ({ type: 'result', subtype: 'success', is_error: failed, result: failed ? RACE : 'done', ...(failed ? {} : { user_message_uuids: [uuid] }), modelUsage: {} })
    let later: (m: unknown) => void = () => {}
    cli.answer = (input, say) => {
      later = say
      say({ type: 'command_lifecycle', command_uuid: input.uuid, state: 'started' })
      cli.answer = () => {}
      say(results(input.uuid, true))
    }
    handle.send('fix the build')
    await vi.waitFor(() => expect(cli.read).toHaveLength(3))
    later(results('00000000-0000-4000-8000-000000000009', false))
    later(results('', true))
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'error' }))
    expect(cli.read).toHaveLength(3)
    await handle.dispose()
  })

  it('goes again without the note that an older CLI answered before it, in a turn it did not name', async () => {
    cli.version = '2.1.200'
    const { handle, events } = await session('race-older')
    const over = { type: 'result', subtype: 'success', is_error: false, result: 'done', modelUsage: {} }
    cli.answer = (_, say) => {
      say({ type: 'system', subtype: 'init', claude_code_version: cli.version })
      say(over)
    }
    await handle.sendTracked!('a mail')
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'turn_complete' }))
    cli.answer = (_, say) => {
      cli.answer = (_again, ends) => ends(over)
      say({ ...over, is_error: true, result: RACE })
    }
    handle.send('fix the build')
    await vi.waitFor(() => expect(events.filter((e) => e.type === 'turn_complete')).toHaveLength(2))
    expect(cli.read.map((i) => i.message.content[0]!.text)).toEqual(['a mail', 'fix the build', 'fix the build'])
    await handle.dispose()
  })

  it('a Stop while the resent message waits in the CLI says it was not delivered, and gives the person their words back', async () => {
    const { handle, events } = await ran('race-stop')
    cli.answer = (input, say) => {
      cli.answer = (resent) => cli.cancelled.push(resent.uuid)
      say({ type: 'command_lifecycle', command_uuid: input.uuid, state: 'queued' })
      say({ type: 'system', subtype: 'init', claude_code_version: cli.version, capabilities: ['interrupt_receipt_v1', 'interrupt_cancel_queued_v1'] })
      say({ type: 'assistant', parent_tool_use_id: null, error: 'server_error', message: { id: 'race', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: RACE }] } })
      say({ type: 'result', subtype: 'success', is_error: true, result: RACE, user_message_uuids: [input.uuid], modelUsage: {} })
    }
    handle.send('hello again', { origin: { kind: 'human' } })
    await vi.waitFor(() => expect(cli.cancelled).toHaveLength(1))
    handle.interrupt()
    await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: 'notice', level: 'warning', text: expect.stringMatching(/^1 message\(s\) were still queued when the turn stopped/), undelivered: ['hello again'] })))
    expect(events.some((e) => e.type === 'error')).toBe(false)
    expect(handle.queuedInputs!()).toBe(0)
    await handle.dispose()
  })

  it('a Stop while the CLI runs the resent message waits for the end of its turn', async () => {
    const { handle, events } = await session('race-stop-late')
    const states = () => events.flatMap((e) => (e.type === 'state_change' ? [e.reason ?? e.state] : []))
    let end = () => {}
    cli.answer = (first, say) => {
      cli.answer = (second) => {
        cli.answer = (resent) => (end = () => say({ type: 'result', subtype: 'error_during_execution', is_error: true, user_message_uuids: [resent.uuid], modelUsage: {} }))
        say({ type: 'result', subtype: 'success', is_error: true, result: RACE, user_message_uuids: [second.uuid], modelUsage: {} })
      }
      say({ type: 'system', subtype: 'init', claude_code_version: cli.version, capabilities: ['interrupt_receipt_v1', 'interrupt_cancel_queued_v1'] })
      say({ type: 'result', subtype: 'success', is_error: false, result: 'done', user_message_uuids: [first.uuid], modelUsage: {} })
      say({ type: 'assistant', parent_tool_use_id: null, message: { id: 'own', role: 'assistant', content: [{ type: 'text', text: 'a task finished' }] } })
    }
    handle.send('first', { origin: { kind: 'human' } })
    await vi.waitFor(() => expect(states()).toEqual(['working', 'working']))
    handle.send('second', { origin: { kind: 'human' } })
    await vi.waitFor(() => expect(cli.read).toHaveLength(3))
    handle.interrupt()
    await new Promise((r) => setImmediate(r))
    expect(states()).not.toContain('interrupted')
    end()
    await vi.waitFor(() => expect(states()).toContain('interrupted'))
    expect(events.some((e) => e.type === 'error')).toBe(false)
    await handle.dispose()
  })

  it('a session that closes as the messages of the turn are sent again gives each back once', async () => {
    vi.useFakeTimers()
    const { handle, events } = await ran('race-close')
    let lose = () => {}
    cli.answer = (input, say) => {
      cli.answer = () => lose()
      lose = () => say({ type: 'result', subtype: 'success', is_error: true, result: RACE, user_message_uuids: [input.uuid], modelUsage: {} })
    }
    handle.send('first', { origin: { kind: 'human' } })
    await vi.advanceTimersByTimeAsync(0)
    handle.send('second', { origin: { kind: 'human' } })
    await vi.advanceTimersByTimeAsync(9)
    expect(cli.read).toHaveLength(3)
    vi.advanceTimersByTime(1)
    await handle.dispose()
    expect(events.flatMap((e) => (e.type === 'notice' && e.undelivered ? [[...e.undelivered].sort()] : []))).toEqual([['first', 'second']])
  })
})

describe('a session that closes on a message the CLI holds (#3141)', () => {
  const back = (events: NormalizedEvent[]) => events.flatMap((e) => (e.type === 'notice' && e.undelivered ? [e.undelivered] : []))

  it.each([
    ['2.1.296', '2.1.296'],
    ['not known yet', undefined],
  ])('gives it back once although the CLI said it queued it: version %s', async (_which, version) => {
    const { handle, events } = await session('close', version)
    cli.answer = (input, say) => say({ type: 'command_lifecycle', command_uuid: input.uuid, state: 'queued' })
    handle.send('hello', { origin: { kind: 'human' } })
    await vi.waitFor(() => expect(cli.read).toHaveLength(1))
    await new Promise((r) => setImmediate(r))
    await handle.dispose()
    await handle.dispose()
    expect(back(events)).toEqual([['hello']])
  })

  it('keeps the message of the turn when the CLI sends no receipts', async () => {
    cli.version = '2.1.280'
    const { handle, events } = await ran('close-older')
    cli.answer = () => {}
    for (const text of ['first', 'second']) handle.send(text, { origin: { kind: 'human' } })
    await vi.waitFor(() => expect(cli.read).toHaveLength(3))
    await handle.dispose()
    expect(back(events)).toEqual([['second']])
  })
})

describe('a message with a text ahead of it', () => {
  const told = (input: Input) => ({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, result: '', user_message_uuid: input.uuid, user_message_uuids: [input.uuid], modelUsage: {} })
  const texts = () => cli.read.map((r) => r.message.content[0]!.text)
  const HELLO = { origin: { kind: 'human' }, ahead: 'a note' } as const

  it('is written after it, and only the message asks for an answer', async () => {
    const { handle } = await ran('ahead')
    handle.send('hello', HELLO)
    await vi.waitFor(() => expect(texts()).toEqual(['hello', 'a note', 'hello']))
    expect(cli.read.map((r) => r.shouldQuery)).toEqual([undefined, false, undefined])
    await handle.dispose()
  })

  it.each([
    ['a message alone', undefined, 'nothing'],
    ['its text answered before the Stop', 'a note', 'before'],
    ['its text answered after the Stop', 'a note', 'after'],
    ['its text withdrawn with it', 'a note', 'nothing'],
  ])('a Stop before its turn began ends the turn and gives the message back once: %s', async (_how, ahead, answered) => {
    const { handle, events } = await ran('ahead-stop')
    let late = () => {}
    cli.answer = (input, say) => {
      if (input.shouldQuery !== false) return void cli.cancelled.push(input.uuid)
      if (answered === 'nothing') cli.cancelled.push(input.uuid)
      else if (answered === 'before') say(told(input))
      else late = () => say(told(input))
    }
    const written = cli.read.length + (ahead ? 2 : 1)
    handle.send('hello', { origin: { kind: 'human' }, ...(ahead ? { ahead } : {}) })
    await vi.waitFor(() => expect(cli.read).toHaveLength(written))
    handle.interrupt()
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'state_change', state: 'waiting_input', reason: 'interrupted' }))
    late()
    cli.answer = null
    await handle.sendTracked!('next')
    expect(texts().slice(written)).toEqual(['next'])
    expect(events.flatMap((e) => (e.type === 'notice' && e.undelivered ? [e.undelivered] : []))).toEqual([['hello']])
    expect(events.filter((e) => e.type === 'turn_complete')).toHaveLength(2)
    await handle.dispose()
  })

  it.each([
    ['a Stop', (handle: SessionHandle) => handle.interrupt()],
    ['a close', (handle: SessionHandle) => handle.dispose()],
  ])('joined to a notice gives back only the person’s words on %s (#3141)', async (_how, end) => {
    const { handle, events } = await ran('joined')
    cli.answer = (input) => void cli.cancelled.push(input.uuid)
    handle.send('first')
    handle.send('a notice\n\nhello', { words: 'hello' })
    await vi.waitFor(() => expect(cli.cancelled).toHaveLength(2))
    void end(handle)
    await vi.waitFor(() => expect(events.flatMap((e) => (e.type === 'notice' && e.undelivered ? [e.undelivered] : []))).toEqual([['hello']]))
    await handle.dispose()
  })

  it('a Stop while the CLI still starts ends the turn and gives the message back', async () => {
    const { handle, events } = await session('ahead-starting')
    cli.answer = (input) => {
      if (input.shouldQuery !== false) cli.cancelled.push(input.uuid)
    }
    handle.send('hello', HELLO)
    await vi.waitFor(() => expect(cli.read).toHaveLength(2))
    handle.interrupt()
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ type: 'state_change', state: 'waiting_input', reason: 'interrupted' }))
    expect(events.flatMap((e) => (e.type === 'notice' && e.undelivered ? [e.undelivered] : []))).toEqual([['hello']])
    await handle.dispose()
  })

  it('goes again alone when its turn lost the sign-in refresh race', async () => {
    const { handle, events } = await ran('ahead-race')
    cli.answer = (input, say) => {
      if (input.shouldQuery === false) return say(told(input))
      cli.answer = null
      say({ type: 'result', subtype: 'success', is_error: true, result: RACE, user_message_uuids: [input.uuid], modelUsage: {} })
    }
    handle.send('hello', HELLO)
    await vi.waitFor(() => expect(events.filter((e) => e.type === 'turn_complete')).toHaveLength(2))
    expect(texts()).toEqual(['hello', 'a note', 'hello', 'hello'])
    expect(events.some((e) => e.type === 'error')).toBe(false)
    await handle.dispose()
  })

  it('is said not delivered when the CLI read the text and starts no turn', async () => {
    vi.useFakeTimers()
    const { handle, events } = await ran('ahead-silent')
    cli.answer = (input, say) => {
      if (input.shouldQuery === false) say({ type: 'command_lifecycle', command_uuid: input.uuid, state: 'queued' })
    }
    handle.send('hello', HELLO)
    await vi.advanceTimersByTimeAsync(TURN_START_MS)
    expect(events.slice(-2)).toEqual([
      expect.objectContaining({ type: 'notice', level: 'warning', text: expect.stringMatching(/^1 message\(s\) got no turn from Claude Code/), undelivered: ['hello'] }),
      expect.objectContaining({ type: 'error', error: expect.objectContaining({ message: expect.stringMatching(/^Claude Code started no turn/) }) }),
    ])
    await handle.dispose()
  })

  it('leaves nothing for a later answer to be taken for, in a CLI that names no input', async () => {
    cli.version = '2.1.263'
    const { handle, events } = await session('ahead-older')
    const init = { type: 'system', subtype: 'init', claude_code_version: cli.version }
    const unnamed = (turns: number) => ({ type: 'result', subtype: 'success', is_error: false, num_turns: turns, result: '', modelUsage: {} })
    cli.answer = (input, say) => {
      if (input.shouldQuery === false) return
      say(init)
      if (input.message.content[0]!.text === '/compact') return say(unnamed(0))
      say({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm', role: 'assistant', content: [{ type: 'text', text: 'done' }] } })
      say(unnamed(1))
    }
    const turns = () => events.filter((e) => e.type === 'turn_complete')
    handle.send('hello', HELLO)
    await vi.waitFor(() => expect(turns()).toHaveLength(1))
    handle.send('/compact')
    await vi.waitFor(() => expect(turns()).toHaveLength(2))
    await handle.dispose()
  })
})

describe('input the CLI starts no turn for (#2377)', () => {
  it('a tracked input is failed after the wait, and the session does not stay working', async () => {
    vi.useFakeTimers()
    const { handle, events } = await ran('silent-tracked')
    cli.answer = () => {}
    const sent = handle.sendTracked!('the task')
    const failed = expect(sent).rejects.toThrow(/started no turn/)
    await vi.advanceTimersByTimeAsync(TURN_START_MS - 1)
    expect(events.some((e) => e.type === 'error')).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await failed
    expect(events.at(-1)).toMatchObject({ type: 'error', error: { retryable: true } })
    expect(handle.queuedInputs!()).toBe(0)
    await handle.dispose()
  })

  it('the person’s input is said not delivered, and goes back to them (#3141)', async () => {
    vi.useFakeTimers()
    const { handle, events } = await ran('silent-person')
    cli.answer = () => {}
    handle.send('hello', { origin: { kind: 'human' } })
    await vi.advanceTimersByTimeAsync(TURN_START_MS)
    expect(events.slice(-2)).toEqual([
      expect.objectContaining({ type: 'notice', level: 'warning', text: expect.stringMatching(/^1 message\(s\) got no turn from Claude Code/), undelivered: ['hello'] }),
      expect.objectContaining({ type: 'error', error: expect.objectContaining({ message: expect.stringMatching(/^Claude Code started no turn/) }) }),
    ])
    expect(handle.queuedInputs!()).toBe(0)
    await handle.dispose()
  })

  it('a long turn is left alone once the CLI said it read the input, its init still to come (an MCP server connecting)', async () => {
    vi.useFakeTimers()
    const { handle, events } = await ran('in-time')
    cli.answer = (input, say) => say({ type: 'command_lifecycle', command_uuid: input.uuid, state: 'queued' })
    const sent = handle.sendTracked!('the task')
    await vi.advanceTimersByTimeAsync(TURN_START_MS * 2)
    expect(events.some((e) => e.type === 'error')).toBe(false)
    expect(handle.queuedInputs!()).toBe(1)
    await handle.dispose()
    await sent.catch(() => {})
  })

  it('a late receipt for the input before it does not end the wait', async () => {
    vi.useFakeTimers()
    const { handle, events } = await ran('stale')
    const before = cli.read[0]!.uuid
    cli.answer = (_input, say) => say({ type: 'command_lifecycle', command_uuid: before, state: 'completed' })
    const sent = handle.sendTracked!('the task')
    const failed = expect(sent).rejects.toThrow(/started no turn/)
    await vi.advanceTimersByTimeAsync(TURN_START_MS)
    await failed
    expect(events.at(-1)).toMatchObject({ type: 'error' })
    await handle.dispose()
  })

  it('a CLI not known to send the receipt is not waited for: an input it read is never given back to run twice', async () => {
    vi.useFakeTimers()
    cli.version = '2.1.280'
    const { handle, events } = await ran('older')
    cli.answer = () => {}
    handle.send('hello again', { origin: { kind: 'human' } })
    await vi.advanceTimersByTimeAsync(TURN_START_MS * 2)
    expect(events.some((e) => e.type === 'error')).toBe(false)
    await handle.dispose()
  })
})

describe('the first input of a new process (#2377)', () => {
  it('a resumed process of a version known to send the receipt, which drops its first input, has it given back after the wait', async () => {
    vi.useFakeTimers()
    const { handle, events } = await session('resumed-dropped', cli.version)
    cli.answer = () => {}
    const sent = handle.sendTracked!('the wake')
    const failed = expect(sent).rejects.toThrow(/started no turn/)
    await vi.advanceTimersByTimeAsync(TURN_START_MS)
    await failed
    expect(events.at(-1)).toMatchObject({ type: 'error', error: { retryable: true } })
    expect(handle.queuedInputs!()).toBe(0)
    await handle.dispose()
  })

  it('one recorded at spawn as sending the receipt whose init says an older version is not waited for: a long turn is left alone', async () => {
    vi.useFakeTimers()
    const { handle, events } = await session('spawn-newer-init-older', cli.version)
    cli.answer = (_input, say) => say({ type: 'system', subtype: 'init', claude_code_version: '2.1.280' })
    handle.send('hello', { origin: { kind: 'human' } })
    await vi.advanceTimersByTimeAsync(TURN_START_MS * 2)
    expect(events.some((e) => e.type === 'error')).toBe(false)
    expect(handle.queuedInputs!()).toBe(1)
    await handle.dispose()
  })

  it('one of an unknown version is not waited for before its init says', async () => {
    vi.useFakeTimers()
    const { handle, events } = await session('unknown-version')
    cli.answer = () => {}
    handle.send('hello', { origin: { kind: 'human' } })
    await vi.advanceTimersByTimeAsync(TURN_START_MS * 2)
    expect(events.some((e) => e.type === 'error')).toBe(false)
    await handle.dispose()
  })

  it('is tracked before the CLI’s first init: taken when a turn names it, not when written', async () => {
    const { handle } = await session('first')
    let taken = false
    let named: (() => void) | undefined
    cli.answer = (input, say) => {
      say({ type: 'system', subtype: 'init', claude_code_version: cli.version, capabilities: ['interrupt_receipt_v1', 'interrupt_cancel_queued_v1'] })
      named = () => say({ type: 'result', subtype: 'success', is_error: false, result: 'done', user_message_uuids: [input.uuid], modelUsage: {} })
    }
    expect(handle.sendTracked).toBeDefined()
    const sent = handle.sendTracked!('the wake', { accepted: () => (taken = true), complete: () => {}, fail: () => {} })
    await vi.waitFor(() => expect(named).toBeDefined())
    await new Promise((r) => setTimeout(r, 10))
    expect(taken).toBe(false)
    named!()
    await sent
    expect(taken).toBe(true)
    await handle.dispose()
  })

  it('a CLI whose init says it cannot track took it when written, and is sent untracked after', async () => {
    cli.version = '2.1.200'
    const { handle } = await session('old')
    cli.answer = (_input, say) => {
      say({ type: 'system', subtype: 'init', claude_code_version: cli.version })
      say({ type: 'result', subtype: 'success', is_error: false, result: 'done', modelUsage: {} })
    }
    await handle.sendTracked!('the wake')
    expect(handle.sendTracked).toBeUndefined()
    await handle.dispose()
  })
})
