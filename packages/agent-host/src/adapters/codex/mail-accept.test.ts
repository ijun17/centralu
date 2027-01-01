import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  named: null as null | ((turnId: string) => void),
  started: [] as unknown[],
  holdStart: null as null | ((release: () => void) => void),
  startRefused: null as string | null,
}))

vi.mock('./client.js', () => ({
  CodexClient: class {
    constructor(handlers: { onNotification: (n: { method: string; params?: unknown }) => void }) {
      state.named = (turnId) => handlers.onNotification({ method: 'item/started', params: { threadId: 't1', turnId, item: { type: 'userMessage', clientId: state.started.at(-1), content: [] } } })
    }
    request(method: string, params?: { clientUserMessageId?: unknown }): Promise<unknown> {
      if (method === 'thread/start') return Promise.resolve({ thread: { id: 't1' } })
      if (method === 'turn/start') {
        state.started.push(params?.clientUserMessageId)
        if (state.startRefused) return Promise.reject(new Error(state.startRefused))
        const res = { turn: { id: 'turn-1' } }
        const hold = state.holdStart
        return hold ? new Promise((resolve) => hold(() => resolve(res))) : Promise.resolve(res)
      }
      return Promise.resolve({})
    }
    notify(): void {}
    respond(): void {}
    async dispose(): Promise<void> {}
  },
}))

const { CodexAdapter } = await import('./index.js')
const tick = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  state.holdStart = null
  state.startRefused = null
})

const open = () => new CodexAdapter().createSession({ sessionId: 's1', cwd: '/tmp' }, () => {})

describe('a wake handed to Codex', () => {
  it('is accepted when Codex names it as read, once, not when turn/start answers; a rejected turn/start fails it', async () => {
    const h = await open()
    let release!: () => void
    state.holdStart = (r) => (release = r)
    const seen: string[] = []
    void h.sendTracked!('wake', { accepted: () => seen.push('accepted'), complete: () => seen.push('complete'), fail: (e) => seen.push(`fail:${e.message}`) })
    await tick()
    expect(seen).toEqual([])
    release()
    await tick()
    expect(seen).toEqual([])
    state.named!('turn-1')
    state.named!('turn-1')
    expect(seen).toEqual(['accepted'])
    expect(h.tellsReads?.()).toBe(true)

    state.holdStart = null
    state.startRefused = 'Invalid request'
    const refused: string[] = []
    await h.sendTracked!('wake', { accepted: () => refused.push('accepted'), complete: () => refused.push('complete'), fail: (e) => refused.push(`fail:${e.message}`) }).catch(() => {})
    await tick()
    expect(refused).toEqual(['fail:Invalid request'])
  })
})
