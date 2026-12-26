import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { SLOW } from '../../../../../tooling/test-timing.js'
import { NO_GIT } from './no-git.test-helpers.js'
import { hosted } from '../../sessions/input-host.test-helpers.js'

const state = vi.hoisted(() => ({
  requests: [] as { method: string; params: Record<string, unknown> | undefined }[],
  hang: new Set<string>(),
  fail: new Map<string, string>(),
  resolvers: new Map<string, (v: unknown) => void>(),
  rejecters: new Map<string, (e: Error) => void>(),
}))

vi.mock('./client.js', () => ({
  CodexClient: class {
    request(method: string, params?: Record<string, unknown>): Promise<unknown> {
      state.requests.push({ method, params })
      const failMsg = state.fail.get(method)
      if (failMsg) return Promise.reject(new Error(failMsg))
      if (state.hang.has(method)) {
        return new Promise((res, rej) => {
          state.resolvers.set(method, res)
          state.rejecters.set(method, rej)
        })
      }
      if (method === 'thread/start') return Promise.resolve({ thread: { id: 't1' } })
      if (method === 'thread/resume') return Promise.resolve({ thread: { id: params?.threadId } })
      return Promise.resolve({})
    }
    notify(): void {}
    respond(): void {}
    async dispose(): Promise<void> {}
  },
}))

const { CodexAdapter } = await import('./index.js')

const methods = () => state.requests.map((r) => r.method)
const tick = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  state.requests.length = 0
  state.hang.clear()
  state.fail.clear()
  state.resolvers.clear()
  state.rejecters.clear()
})

describe('codex lazy resume — like Claude', () => {
  it('for a large thread, the handle comes out first after 3 seconds, and a message waits in the queue until delivered', { timeout: 10_000 * SLOW }, async () => {
    state.hang.add('thread/resume')
    const events: NormalizedEvent[] = []
    const adapter = new CodexAdapter({ git: NO_GIT })

    const t0 = Date.now()
    const h = await adapter.createSession(
      { sessionId: 's1', cwd: '/tmp', permissionPreset: 'ask', resumeExternalId: 'big-thread' },
      (e) => events.push(e),
    )
    const waited = Date.now() - t0
    expect(waited).toBeGreaterThanOrEqual(2900)
    expect(waited).toBeLessThan(6000)
    expect(h.externalId).toBe('big-thread')

    h.send('message sent before it woke up')
    await tick()
    expect(methods()).not.toContain('turn/start')

    state.resolvers.get('thread/resume')!({ thread: { id: 'big-thread' } })
    await tick()
    await tick()
    const turn = state.requests.find((r) => r.method === 'turn/start')
    expect(turn?.params?.input).toEqual([{ type: 'text', text: 'message sent before it woke up' }])
    expect(events.some((e) => e.type === 'error')).toBe(false)
  })

  it('a Stop pressed before resume finishes reclaims the queued message, and a message sent after it still goes out (#168)', { timeout: 10_000 * SLOW }, async () => {
    state.hang.add('thread/resume')
    const events: NormalizedEvent[] = []
    const h = await hosted(
      (o, emit) => new CodexAdapter({ git: NO_GIT }).createSession(o, emit),
      { sessionId: 's4', cwd: '/tmp', permissionPreset: 'ask', resumeExternalId: 'big-thread' },
      (e) => events.push(e),
    )
    h.send('message sent before it woke up')
    h.interrupt()
    expect(events).toContainEqual({ type: 'state_change', sessionId: 's4', state: 'waiting_input', reason: 'interrupted' })
    h.send('message sent after it stopped')

    state.resolvers.get('thread/resume')!({ thread: { id: 'big-thread' } })
    await tick()
    await tick()
    const turns = state.requests.filter((r) => r.method === 'turn/start').map((r) => r.params?.input)
    expect(turns).toEqual([[{ type: 'text', text: 'message sent after it stopped' }]])
  })

  it('a lock error is thrown as-is within the 3-second window — the screen says the conversation is open elsewhere', async () => {
    state.fail.set('thread/resume', 'thread abc already has an active writer')
    const adapter = new CodexAdapter({ git: NO_GIT })
    await expect(
      adapter.createSession(
        { sessionId: 's2', cwd: '/tmp', permissionPreset: 'ask', resumeExternalId: 'locked' },
        () => {},
      ),
    ).rejects.toThrow(/already open elsewhere/)
  })

  it('a conversation Codex has no rollout of is told as gone, and any other refusal in its own words (#3321)', async () => {
    const resume = () => new CodexAdapter({ git: NO_GIT }).createSession({ sessionId: 's3', cwd: '/tmp', permissionPreset: 'ask', resumeExternalId: 'gone' }, () => {})
    state.fail.set('thread/resume', '{"code":-32600,"message":"no rollout found for thread id 01a2b286-e3ea-7fc3-bdf7-2ac3b218b0a4"}')
    await expect(resume()).rejects.toMatchObject({ code: 'conversation_gone', message: 'Codex has no record of this conversation' })
    state.fail.set('thread/resume', '{"code":-32600,"message":"invalid thread id"}')
    await expect(resume()).rejects.toThrow(/^\{"code":-32600,"message":"invalid thread id"\}$/)
  })

  it('a lock error after the window keeps conversation_locked, said once, and gives the message sent meanwhile back before it (#168, #3141)', { timeout: 10_000 * SLOW }, async () => {
    state.hang.add('thread/resume')
    const events: NormalizedEvent[] = []
    const h = await hosted(
      (o, emit) => new CodexAdapter({ git: NO_GIT }).createSession(o, emit),
      { sessionId: 's5', cwd: '/tmp', permissionPreset: 'ask', resumeExternalId: 'held' },
      (e) => events.push(e),
    )
    h.send('message sent while it was opening', { origin: { kind: 'human' } })

    state.rejecters.get('thread/resume')!(new Error('thread 01a0fd98-ac0b-7cf3-8dd9-a342a98dcac6 already has an active writer'))
    await tick()
    await tick()
    expect(events.filter((e) => e.type === 'error' || e.type === 'notice')).toEqual([
      { type: 'notice', sessionId: 's5', level: 'warning', text: expect.stringMatching(/^1 message\(s\) were still queued when the session closed and were not delivered/), undelivered: ['message sent while it was opening'], closed: true },
      { type: 'error', sessionId: 's5', error: { code: 'conversation_locked', message: expect.stringMatching(/already open elsewhere(?!.*message\(s\))/), retryable: true } },
    ])
    expect(methods()).not.toContain('turn/start')
  })

  it('closing it while it wakes says the messages sent meanwhile were not delivered, once', { timeout: 10_000 * SLOW }, async () => {
    state.hang.add('thread/resume')
    const events: NormalizedEvent[] = []
    const h = await hosted(
      (o, emit) => new CodexAdapter({ git: NO_GIT }).createSession(o, emit),
      { sessionId: 's6', cwd: '/tmp', permissionPreset: 'ask', resumeExternalId: 'big-thread' },
      (e) => events.push(e),
    )
    h.send('first message while it wakes')
    h.send('second message while it wakes')
    await h.dispose()
    state.rejecters.get('thread/resume')!(new Error('request cancelled while closing the codex connection'))
    await tick()
    await tick()
    expect(events.filter((e) => e.type === 'error' || e.type === 'notice')).toEqual([
      { type: 'notice', sessionId: 's6', level: 'warning', text: expect.stringMatching(/^2 message\(s\) .* not delivered/) },
    ])
    expect(methods()).not.toContain('turn/start')
  })

  it('a resume past its cap is said once, and gives the messages sent meanwhile back before it (#3141)', { timeout: 10_000 * SLOW }, async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      state.hang.add('thread/resume')
      const events: NormalizedEvent[] = []
      const h = await hosted(
      (o, emit) => new CodexAdapter({ git: NO_GIT }).createSession(o, emit),
        { sessionId: 's7', cwd: '/tmp', permissionPreset: 'ask', resumeExternalId: 'slow-thread' },
        (e) => events.push(e),
      )
      h.send('message while it wakes', { origin: { kind: 'human' } })
      await vi.advanceTimersByTimeAsync(150_000)
      state.rejecters.get('thread/resume')!(new Error('request cancelled while closing the codex connection'))
      await vi.advanceTimersByTimeAsync(0)
      expect(events.filter((e) => e.type === 'error' || e.type === 'notice')).toEqual([
        { type: 'notice', sessionId: 's7', level: 'warning', text: expect.stringMatching(/^1 message\(s\) were still queued when the session closed and were not delivered/), undelivered: ['message while it wakes'], closed: true },
        { type: 'error', sessionId: 's7', error: { code: 'adapter_crashed', message: 'Resuming codex did not finish within 150 seconds', retryable: true } },
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('adapter_crashed is raised when a background resume fails — does not leave a silent zombie', { timeout: 10_000 * SLOW }, async () => {
    state.hang.add('thread/resume')
    const events: NormalizedEvent[] = []
    const adapter = new CodexAdapter({ git: NO_GIT })
    await adapter.createSession(
      { sessionId: 's3', cwd: '/tmp', permissionPreset: 'ask', resumeExternalId: 'doomed' },
      (e) => events.push(e),
    )

    state.rejecters.get('thread/resume')!(new Error('rollout corrupted'))
    await tick()
    await tick()
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'error',
        sessionId: 's3',
        error: expect.objectContaining({ code: 'adapter_crashed', message: expect.stringContaining('rollout corrupted') }),
      }),
    )
  })
})
