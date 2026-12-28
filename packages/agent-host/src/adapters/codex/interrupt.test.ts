import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { NO_GIT } from './no-git.test-helpers.js'

const state = vi.hoisted(() => ({
  requests: [] as { method: string; params: Record<string, unknown> | undefined }[],
  handlers: null as null | {
    onNotification: (n: { method: string; params?: unknown }) => void
    onServerRequest: (r: { id: number | string; method: string; params?: unknown }) => void
    onExit: (code: number | null, expected: boolean) => void
  },
  startTurnId: null as string | null,
  holdStart: null as null | ((release: () => void) => void),
  responses: [] as { id: number | string; result: unknown }[],
  interruptRefused: null as string | null,
}))

vi.mock('./client.js', () => ({
  CodexClient: class {
    constructor(handlers: NonNullable<typeof state.handlers>) {
      state.handlers = handlers
    }
    request(method: string, params?: Record<string, unknown>): Promise<unknown> {
      state.requests.push({ method, params })
      if (method === 'turn/interrupt' && state.interruptRefused) return Promise.reject(new Error(state.interruptRefused))
      if (method === 'thread/start') return Promise.resolve({ thread: { id: 't1' } })
      if (method === 'turn/start' && state.startTurnId) {
        const res = { turn: { id: state.startTurnId } }
        const hold = state.holdStart
        if (hold) return new Promise((resolve) => hold(() => resolve(res)))
        return Promise.resolve(res)
      }
      return Promise.resolve({})
    }
    notify(): void {}
    respond(id: number | string, result: unknown): void {
      state.responses.push({ id, result })
    }
    async dispose(): Promise<void> {}
  },
}))

const { CodexAdapter } = await import('./index.js')

const tick = () => new Promise((r) => setTimeout(r, 0))
const interrupts = () => state.requests.filter((r) => r.method === 'turn/interrupt')

beforeEach(() => {
  state.requests.length = 0
  state.responses.length = 0
  state.startTurnId = null
  state.holdStart = null
  state.interruptRefused = null
})

async function session(events: NormalizedEvent[] = []) {
  const adapter = new CodexAdapter({ git: NO_GIT })
  return adapter.createSession({ sessionId: 's1', cwd: '/tmp' }, (e) => events.push(e))
}

describe('codex stop — must point at the running turn to work', () => {
  it('takes the turn turn/started reported as the target', async () => {
    const h = await session()
    h.send('a long-running task')
    await tick()
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'turn-7' } } })

    expect(h.stopping!()).toBe(false)
    h.interrupt()
    expect(interrupts()[0]?.params).toEqual({ threadId: 't1', turnId: 'turn-7' })
    expect(h.stopping!()).toBe(true)
    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'turn-7', status: 'interrupted' } } })
    expect(h.stopping!()).toBe(false)
  })

  it('a turn Codex begins with no message sent (a goal goes on) is work, Stop ends it, and its end is said once (#3400)', async () => {
    const events: NormalizedEvent[] = []
    const h = await session(events)
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'own-1' } } })
    expect(events.filter((e) => e.type === 'state_change').map((e) => e.state)).toEqual(['working'])

    h.interrupt()
    expect(interrupts()[0]?.params).toEqual({ threadId: 't1', turnId: 'own-1' })
    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'own-1', status: 'interrupted' } } })
    expect(events.filter((e) => e.type === 'state_change').map((e) => e.state)).toEqual(['working', 'waiting_input'])
    expect(h.stopping!()).toBe(false)
  })

  it('stops even when the response arrives before the notification — the case of pressing it very quickly', async () => {
    state.startTurnId = 'turn-9'
    const h = await session()
    h.send('a long-running task')
    await tick()
    await tick()

    h.interrupt()
    expect(interrupts()[0]?.params).toEqual({ threadId: 't1', turnId: 'turn-9' })
  })

  it('a stop after the turn has ended sends nothing anywhere — stopping an ended turn would just come back rejected', async () => {
    const h = await session()
    h.send('a quick task')
    await tick()
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'turn-7' } } })
    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'turn-7' } } })

    h.interrupt()
    expect(interrupts()).toHaveLength(0)
  })

  it('a turn/start response that arrives after its turn ended does not bring the turn back as the target', async () => {
    state.startTurnId = 'turn-5'
    let release: () => void = () => {}
    state.holdStart = (r) => (release = r)
    const h = await session()
    h.send('a quick task')
    await tick()
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'turn-5' } } })
    state.handlers!.onNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'turn-5' } } })
    release()
    await tick()

    h.interrupt()
    expect(interrupts()).toHaveLength(0)
  })

  it('a turn that failed (turn/failed) is no longer the target: a Stop after it sends nothing', async () => {
    const h = await session()
    h.send('a task')
    await tick()
    state.handlers!.onNotification({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'turn-7' } } })
    state.handlers!.onNotification({ method: 'turn/failed', params: { threadId: 't1', turn: { id: 'turn-7' } } })

    h.interrupt()
    expect(interrupts()).toHaveLength(0)
  })

  it('an error of the thread’s own fails a tracked note still waiting, and stops its turn', async () => {
    state.startTurnId = 'turn-3'
    const h = await session()
    let failed: Error | null = null
    void h.sendTracked!('parent note').catch((e: Error) => (failed = e))
    await tick()
    await tick()
    state.handlers!.onNotification({ method: 'error', params: { threadId: 't1', error: { message: 'thread broke' }, willRetry: false } })
    await tick()
    expect(failed).toMatchObject({ message: 'thread broke' })
    expect(interrupts()[0]?.params).toEqual({ threadId: 't1', turnId: 'turn-3' })
  })

  it('stays quiet when pressed on a session that has never sent anything', async () => {
    const h = await session()
    h.interrupt()
    expect(interrupts()).toHaveLength(0)
  })
})
