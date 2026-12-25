import { describe, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { eventually } from '../../../../../tooling/test-timing.js'
import { CLAUDE_CLI } from './recorded.test-helpers.js'

const cli = vi.hoisted((): { modelUsage: Record<string, unknown>; maxTokens: number; release: null | (() => void) } => ({ modelUsage: {}, maxTokens: 633_000, release: null }))

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: () => {
    let sent = false
    return {
      [Symbol.asyncIterator]: () => ({
        next: () =>
          new Promise<IteratorResult<unknown>>((resolve) => {
            if (sent) return
            cli.release = () => {
              sent = true
              resolve({ done: false, value: { type: 'result', subtype: 'success', is_error: false, duration_ms: 1, num_turns: 1, result: '', session_id: 'x', total_cost_usd: 0, usage: {}, modelUsage: cli.modelUsage } })
            }
          }),
      }),
      interrupt: async () => {},
      close: () => {},
      supportedCommands: async () => [],
      getContextUsage: async () => ({ totalTokens: 100_000, maxTokens: cli.maxTokens, model: 'claude-opus-5', autoCompactThreshold: 600_000 }),
    }
  },
}))

const { ClaudeAdapter } = await import('./index.js')
const { modelWindow } = await import('./turn-ending.js')

async function reading(opts: Record<string, unknown>): Promise<Extract<NormalizedEvent, { type: 'context_update' }> | undefined> {
  const events: NormalizedEvent[] = []
  const handle = await new ClaudeAdapter(CLAUDE_CLI).createSession({ sessionId: 'c1', cwd: '/tmp', permissionPreset: 'ask', ...opts }, (e) => events.push(e))
  await eventually(() => cli.release !== null)
  cli.release?.()
  cli.release = null
  await eventually(() => events.some((e) => e.type === 'context_update'))
  await handle.dispose()
  return events.find((e): e is Extract<NormalizedEvent, { type: 'context_update' }> => e.type === 'context_update')
}

describe('the context reading a Claude session sends', () => {
  it("carries the CLI's own threshold when Centralu's control started the process, and none for a process it did not start to compact", async () => {
    expect(await reading({ autoCompactTokens: 600_000 })).toMatchObject({ used: 100_000, window: 633_000, compactAt: 600_000 })
    const plain = await reading({})
    expect(plain).toMatchObject({ used: 100_000, window: 633_000 })
    expect(plain).not.toHaveProperty('compactAt')
  })

  it("divides by the model's own window from the turn's result, not by the limit the CLI works with: a made-up 400k of its `auto` setting (#3194)", async () => {
    cli.maxTokens = 400_000
    cli.modelUsage = { 'claude-haiku-5-5': { contextWindow: 200_000 }, 'claude-opus-5': { contextWindow: 1_000_000 } }
    const own = await reading({})
    expect(own).toMatchObject({ used: 100_000, window: 1_000_000, model: 'claude-opus-5' })
    expect(own).not.toHaveProperty('capped')
    cli.modelUsage = { 'claude-haiku-5-5': { contextWindow: 200_000 } }
    expect(await reading({})).toMatchObject({ used: 100_000, window: 400_000, capped: true })
  })
})

it('Claude Code is started with a point of 1,000,000, the most it takes, while no window is known (#3194)', () => {
  expect(new ClaudeAdapter(CLAUDE_CLI).largestCompactTokens).toBe(1_000_000)
})

describe('modelWindow', () => {
  it("is the entry of the model by the name it was asked for, else by its canonical name, never another model's", () => {
    const used = { 'claude-haiku-5-5': { contextWindow: 1_000_000, canonicalModel: 'claude-haiku-5-5' }, 'claude-haiku-4-5-20251001': { contextWindow: 200_000, canonicalModel: 'claude-haiku-4-5' } }
    expect(modelWindow(used, 'claude-haiku-4-5-20251001')).toBe(200_000)
    expect(modelWindow(used, 'claude-haiku-4-5')).toBe(200_000)
    expect(modelWindow(used, 'claude-opus-5-6')).toBeNull()
    expect(modelWindow({ m: { contextWindow: 0 } }, 'm')).toBeNull()
  })
})
