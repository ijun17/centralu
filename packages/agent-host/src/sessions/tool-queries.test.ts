import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelOption } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { ToolQueries, type ToolQueriesHost } from './tool-queries.js'
import { noModules } from './other-modules.test-helpers.js'

/*
 * A tool's model list as the host asks for it (#561, #660), on its own (#428): one read at a time, kept five minutes,
 * the last list kept when a read fails, and no new read for a minute after a failure. The sessions module's tests (models,
 * start_agent's model check, usage) run the same calls through the RPC.
 */

let reads: number
let answer: () => Promise<ModelOption[]>
let queries: ToolQueries

const m = (id: string) => ({ id, label: id }) as ModelOption

beforeEach(() => {
  vi.useFakeTimers()
  reads = 0
  answer = async () => [m('a')]
  const adapter = {
    listModels: () => {
      reads++
      return answer()
    },
  } as unknown as AgentAdapter
  queries = new ToolQueries({ adapters: new Map([['claude', adapter]]) } as unknown as ToolQueriesHost, noModules)
})
afterEach(() => vi.useRealTimers())

describe("a tool's models", () => {
  it('one read for calls at once, kept five minutes, read again after', async () => {
    const [x, y] = await Promise.all([queries.listModels('claude'), queries.listModels('claude')])
    expect(x).toEqual({ supported: true, models: [m('a')] })
    expect(y).toEqual(x)
    expect(reads).toBe(1)
    await queries.listModels('claude')
    expect(reads).toBe(1)
    vi.advanceTimersByTime(5 * 60_000)
    await queries.listModels('claude')
    expect(reads).toBe(2)
  })

  // #2544: Codex 0.172 offered a model the five-minute list of 0.160 hid
  it('forgetting a tool reads its list again at once, and a read of the old CLI still running is not kept', async () => {
    await queries.listModels('claude')
    answer = async () => [m('b')]
    queries.forgetModels('claude')
    expect((await queries.listModels('claude')).models).toEqual([m('b')])
    expect(reads).toBe(2)

    let release!: (v: ModelOption[]) => void
    answer = () => new Promise<ModelOption[]>((r) => (release = r))
    queries.forgetModels('claude')
    const old = queries.listModels('claude')
    queries.forgetModels('claude')
    release([m('old')])
    await old
    answer = async () => [m('new')]
    expect((await queries.listModels('claude')).models).toEqual([m('new')])
  })

  it('an ask after the change does not join a read of the old CLI still running', async () => {
    let release!: (v: ModelOption[]) => void
    answer = () => new Promise<ModelOption[]>((r) => (release = r))
    const before = queries.listModels('claude')
    queries.forgetModels('claude')
    const readOld = release
    answer = async () => [m('new')]
    expect((await queries.listModels('claude')).models).toEqual([m('new')])
    expect(reads).toBe(2)
    readOld([m('old')])
    expect((await before).models).toEqual([m('old')])
    // What the old read ended with is not kept: the next ask still has the new list
    expect((await queries.listModels('claude')).models).toEqual([m('new')])
    expect(reads).toBe(2)
  })

  it('forgetting a tool also ends the wait after a failed read', async () => {
    answer = async () => {
      throw new Error('the tool did not answer')
    }
    expect(await queries.modelsWithin('claude', 100)).toBeNull()
    answer = async () => [m('a')]
    expect(await queries.modelsWithin('claude', 100)).toBeNull()
    queries.forgetModels('claude')
    expect((await queries.modelsWithin('claude', 100))?.models).toEqual([m('a')])
  })

  it('a failed read keeps the last list, and is not tried again within a minute by a caller that cannot wait', async () => {
    await queries.listModels('claude')
    vi.advanceTimersByTime(5 * 60_000)
    answer = async () => {
      throw new Error('the tool did not answer')
    }
    expect(await queries.listModels('claude')).toEqual({ supported: false, reason: 'the tool did not answer', models: [m('a')] })
    expect(reads).toBe(2)
    expect(await queries.modelsWithin('claude', 1_000)).toEqual({ models: [m('a')], cached: true })
    expect(reads).toBe(2)
    vi.advanceTimersByTime(60_000)
    answer = async () => [m('b')]
    expect(await queries.modelsWithin('claude', 1_000, true)).toEqual({ models: [m('b')], cached: false })
    expect(reads).toBe(3)
  })

  it('reads again when the clock moved back after a failed read, not after the failure time from the future', async () => {
    vi.setSystemTime(10_000_000)
    answer = async () => {
      throw new Error('the tool did not answer')
    }
    await queries.listModels('claude')
    expect(reads).toBe(1)
    vi.setSystemTime(1_000_000)
    answer = async () => [m('b')]
    expect(await queries.modelsWithin('claude', 1_000, true)).toEqual({ models: [m('b')], cached: false })
    expect(reads).toBe(2)
  })

  it('reads again when the clock moved back after a list was kept, not trusting a kept time from the future', async () => {
    vi.setSystemTime(10_000_000)
    await queries.listModels('claude')
    expect(reads).toBe(1)
    vi.setSystemTime(1_000_000)
    answer = async () => [m('b')]
    // The kept list is stale, so it is read again (modelsWithin answers the old list meanwhile; listModels waits for the new)
    expect(await queries.listModels('claude')).toEqual({ supported: true, models: [m('b')] })
    expect(reads).toBe(2)
  })

  it('a tool that cannot list says so', async () => {
    const none = new ToolQueries({ adapters: new Map([['codex', {} as AgentAdapter]]) } as unknown as ToolQueriesHost, noModules)
    expect(await none.listModels('codex')).toEqual({ supported: false, reason: 'codex does not support listing models', models: [] })
    expect(await none.modelsWithin('codex', 1_000)).toBeNull()
  })
})
