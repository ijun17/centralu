import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelOption, SessionInfo } from '@cc/protocol'
import { NO_SESSION_FOR_MODELS, type AgentAdapter, type SessionHandle } from '../adapters/contract.js'
import { ToolQueries, type ToolQueriesHost, type ToolQueriesOwn } from './tool-queries.js'
import { modulesOver, noModules } from './other-modules.test-helpers.js'

let reads: number
let answer: () => Promise<ModelOption[]>
let queries: ToolQueries
let installed: string | null
let askedFrom: (readonly string[] | undefined)[]
const sessions = new Map<string, SessionInfo>()
const handles = new Map<string, SessionHandle>()

const m = (id: string) => ({ id, label: id }) as ModelOption

function running(id: string, agentVersion: string): void {
  sessions.set(id, { id, tool: 'claude', agentVersion } as SessionInfo)
  handles.set(id, {} as SessionHandle)
}

beforeEach(() => {
  vi.useFakeTimers()
  reads = 0
  installed = null
  askedFrom = []
  sessions.clear()
  handles.clear()
  answer = async () => [m('a')]
  const adapter = {
    listModels: (from?: readonly string[]) => {
      reads++
      askedFrom.push(from)
      return answer()
    },
  } as unknown as AgentAdapter
  const host = { adapters: new Map([['claude', adapter]]), meta: sessions, handles }
  const own = () => ({ toolRegistry: { versionHint: () => installed } }) as unknown as ToolQueriesOwn
  queries = new ToolQueries(host as unknown as ToolQueriesHost, own, noModules)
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

  it('a newly installed CLI is read again at once, from a session on it, and a read of the old CLI still running is not kept for it', async () => {
    installed = '1'
    running('s1', '1')
    await queries.listModels('claude')
    installed = '2'
    running('s2', '2')
    answer = async () => [m('b')]
    expect((await queries.listModels('claude')).models).toEqual([m('b')])
    expect(reads).toBe(2)
    expect(askedFrom.at(-1)).toEqual(['s2'])

    let release!: (v: ModelOption[]) => void
    answer = () => new Promise<ModelOption[]>((r) => (release = r))
    installed = '3'
    const old = queries.listModels('claude')
    installed = '4'
    running('s4', '4')
    release([m('old')])
    await old
    answer = async () => [m('new')]
    expect((await queries.listModels('claude')).models).toEqual([m('new')])
  })

  it('an ask after the change does not join a read of the old CLI still running', async () => {
    installed = '1'
    let release!: (v: ModelOption[]) => void
    answer = () => new Promise<ModelOption[]>((r) => (release = r))
    const before = queries.listModels('claude')
    installed = '2'
    const readOld = release
    answer = async () => [m('new')]
    expect((await queries.listModels('claude')).models).toEqual([m('new')])
    expect(reads).toBe(2)
    readOld([m('old')])
    expect((await before).models).toEqual([m('old')])
    expect((await queries.listModels('claude')).models).toEqual([m('new')])
    expect(reads).toBe(2)
  })

  it('keeps showing the list it has while no running session is on the installed CLI, and replaces it as soon as one is', async () => {
    answer = async () => {
      const from = askedFrom.at(-1)
      if (from && !from.some((id) => handles.has(id))) throw new Error(NO_SESSION_FOR_MODELS)
      return from?.includes('s2') ? [m('new')] : [m('old')]
    }
    installed = '1'
    running('s1', '1')
    expect(await queries.listModels('claude')).toEqual({ supported: true, models: [m('old')] })
    installed = '2'
    expect(await queries.listModels('claude')).toEqual({ supported: true, models: [m('old')] })
    expect(askedFrom.at(-1)).toEqual([])
    expect(await queries.modelsWithin('claude', 1_000)).toEqual({ models: [m('old')], cached: true })
    running('s2', '2')
    expect(await queries.modelsWithin('claude', 1_000, true)).toEqual({ models: [m('new')], cached: false })
    expect(await queries.listModels('claude')).toEqual({ supported: true, models: [m('new')] })
    expect(askedFrom.at(-1)).toEqual(['s2'])
  })

  it('a newly installed CLI also ends the wait after a failed read', async () => {
    installed = '1'
    answer = async () => {
      throw new Error('the tool did not answer')
    }
    expect(await queries.modelsWithin('claude', 100)).toBeNull()
    answer = async () => [m('a')]
    expect(await queries.modelsWithin('claude', 100)).toBeNull()
    installed = '2'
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
    expect(await queries.listModels('claude')).toEqual({ supported: true, models: [m('b')] })
    expect(reads).toBe(2)
  })

  it('a tool that cannot list says so', async () => {
    const none = new ToolQueries({ adapters: new Map([['codex', {} as AgentAdapter]]) } as unknown as ToolQueriesHost, () => ({}) as never, noModules)
    expect(await none.listModels('codex')).toEqual({ supported: false, reason: 'codex does not support listing models', models: [] })
    expect(await none.modelsWithin('codex', 1_000)).toBeNull()
  })
})

describe('a usage read says how the sign-in stands (#2903)', () => {
  it('as refused when the tool says it is not signed in, as failed for another reason, and as read when it answers', async () => {
    const said: string[] = []
    let answer: () => Promise<unknown> = async () => Promise.reject(Object.assign(new Error('Codex is not signed in.'), { code: 'not_logged_in' }))
    const adapter = { descriptor: { label: 'Codex' }, listUsage: () => answer() } as unknown as AgentAdapter
    const host = { adapters: new Map([['codex', adapter]]), meta: { get: () => undefined }, handles: new Map() } as unknown as ToolQueriesHost
    const usage = modulesOver({ usage: { ledger: { stats: () => ({ writes: false, countingSince: '', windows: [] }) }, recorder: { snapshot: async () => {} } } })
    const q = new ToolQueries(host, () => ({}) as never, usage, { usageRead: (_tool, outcome) => void said.push(outcome) })
    await q.usageFor('codex')
    answer = async () => Promise.reject(new Error('the tool did not answer'))
    await q.usageFor('codex')
    answer = async () => ({ plan: 'Plus', windows: [], daily: [] })
    await q.usageFor('codex')
    expect(said).toEqual(['refused', 'failed', 'read'])
  })
})
