import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { eventually, quietFor } from '../../../../../tooling/test-timing.js'
import { CLAUDE_CLI } from './recorded.test-helpers.js'

const cli = vi.hoisted(() => ({ feed: null as null | ((m: unknown) => void), size: 0, asked: 0, held: null as null | (() => void)[] }))

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: () => {
    const queue: unknown[] = []
    let wake: null | (() => void) = null
    cli.feed = (m) => {
      queue.push(m)
      wake?.()
    }
    return {
      [Symbol.asyncIterator]: () => ({
        next: async (): Promise<IteratorResult<unknown>> => {
          while (queue.length === 0) await new Promise<void>((r) => (wake = r))
          return { done: false, value: queue.shift() }
        },
      }),
      interrupt: async () => {},
      close: () => {},
      supportedCommands: async () => [],
      getContextUsage: async () => {
        cli.asked++
        const size = cli.size
        if (cli.held) await new Promise<void>((r) => cli.held?.push(r))
        return { totalTokens: size, maxTokens: 1_000_000, model: 'claude-opus-5', autoCompactThreshold: 967_000 }
      },
    }
  },
}))

const { ClaudeAdapter } = await import('./index.js')
const usage = (n: number) => ({ input_tokens: 3, cache_read_input_tokens: n - 3 - 10, cache_creation_input_tokens: 10, output_tokens: 5 })
const assistant = (n: number, parent: string | null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { id: `m${n}`, role: 'assistant', model: 'claude-opus-5', content: [{ type: 'text', text: 'x' }], stop_reason: null, usage: usage(n) }, session_id: 'x', uuid: `u${n}-${parent}` })
const result = { type: 'result', subtype: 'success', is_error: false, duration_ms: 1, num_turns: 1, result: '', session_id: 'x', total_cost_usd: 0, usage: {}, modelUsage: {} }

const compacted = { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 230_000, post_tokens: 51_000 }, session_id: 'x', uuid: 'u-compact' }

type Reading = Extract<NormalizedEvent, { type: 'context_update' }>
async function start() {
  const events: NormalizedEvent[] = []
  const handle = await new ClaudeAdapter(CLAUDE_CLI).createSession({ sessionId: 'c1', cwd: '/tmp', permissionPreset: 'ask' }, (e) => events.push(e))
  await eventually(() => cli.feed !== null)
  const readings = () => events.filter((e): e is Reading => e.type === 'context_update')
  return { handle, readings }
}

describe('the context reading during a Claude turn', () => {
  afterEach(() => void (cli.held = null))

  it('has a reading from the first top-level request, before the turn has a result', async () => {
    cli.asked = 0
    cli.size = 19_301
    const { handle, readings } = await start()
    cli.feed?.(assistant(19_301, null))
    await eventually(() => readings().length > 0)
    expect(readings()).toEqual([expect.objectContaining({ used: 19_301, window: 1_000_000, exactness: 'exact', model: 'claude-opus-5' })])
    await handle.dispose()
  })

  it('drops a reading above the window: a share above 1 is a misread field (#1654)', async () => {
    cli.asked = 0
    cli.size = 1_200_000
    const { handle, readings } = await start()
    cli.feed?.(assistant(1_200_000, null))
    await eventually(() => cli.asked > 0)
    await quietFor(50)
    expect(readings()).toEqual([])
    await handle.dispose()
  })

  it("does not read for a subagent's request, not even in a trailing read", async () => {
    cli.asked = 0
    cli.size = 50_000
    const { handle, readings } = await start()
    cli.feed?.(assistant(50_000, null))
    await eventually(() => readings().length === 1)
    cli.size = 30_000
    cli.feed?.(assistant(30_000, 'toolu_sub'))
    await quietFor(2_300)
    expect(cli.asked).toBe(1)
    expect(readings().map((r) => r.used)).toEqual([50_000])
    await handle.dispose()
  })

  it('reads at most once in a burst of requests, and the end of the turn reading replaces it without going back', async () => {
    cli.asked = 0
    cli.size = 20_000
    const { handle, readings } = await start()
    cli.feed?.(assistant(20_000, null))
    await eventually(() => readings().length === 1)
    cli.size = 24_000
    for (const n of [21_000, 22_000, 23_000, 24_000]) cli.feed?.(assistant(n, null))
    await quietFor(100)
    expect(cli.asked).toBe(1)
    cli.feed?.(result)
    await eventually(() => readings().length === 2)
    expect(readings().map((r) => r.used)).toEqual([20_000, 24_000])
    await quietFor(2_300)
    expect(readings().map((r) => r.used)).toEqual([20_000, 24_000])
    await handle.dispose()
  })

  it('reads as soon as a compaction is reported, and drops what was asked before it (#3183)', async () => {
    cli.asked = 0
    cli.size = 230_000
    const held: (() => void)[] = (cli.held = [])
    const { handle, readings } = await start()
    cli.feed?.(assistant(230_000, null))
    await eventually(() => held.length === 1)
    cli.size = 118_000
    cli.feed?.(compacted)
    await eventually(() => held.length === 2)
    held[0]!()
    await quietFor(20)
    expect(readings()).toEqual([])
    held[1]!()
    await eventually(() => readings().length === 1)
    expect(readings().map((r) => r.used)).toEqual([118_000])
    await handle.dispose()
  })

  it('drops the reading of the turn that compacted after the next request, also when the one asked at the compaction was of no use (#3183)', async () => {
    cli.size = 2_000_000
    const held: (() => void)[] = (cli.held = [])
    const { handle, readings } = await start()
    cli.feed?.(compacted)
    await eventually(() => held.length === 1)
    cli.size = 118_000
    cli.feed?.(result)
    await eventually(() => held.length === 2)
    held[0]!()
    await quietFor(20)
    cli.size = 121_000
    cli.feed?.(assistant(121_000, null))
    await eventually(() => held.length === 3)
    held[1]!()
    await quietFor(20)
    expect(readings()).toEqual([])
    held[2]!()
    await eventually(() => readings().length === 1)
    expect(readings().map((r) => r.used)).toEqual([121_000])
    await handle.dispose()
  })

  it('drops the reading of a compaction that comes after the next request: that one has its own (#3183)', async () => {
    cli.asked = 0
    cli.size = 118_000
    const held: (() => void)[] = (cli.held = [])
    const { handle, readings } = await start()
    cli.feed?.(compacted)
    await eventually(() => held.length === 1)
    cli.size = 121_000
    cli.feed?.(assistant(121_000, null))
    await eventually(() => held.length === 2)
    held[0]!()
    await quietFor(20)
    expect(readings()).toEqual([])
    held[1]!()
    await eventually(() => readings().length === 1)
    expect(readings().map((r) => r.used)).toEqual([121_000])
    await handle.dispose()
  })
})
