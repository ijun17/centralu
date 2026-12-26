import { describe, expect, it, vi, beforeEach } from 'vitest'
import { realOs } from '../../os/real.js'
import { NO_GIT } from './no-git.test-helpers.js'

const state = vi.hoisted(() => ({
  requests: [] as string[],
  ranIn: [] as (string | undefined)[],
  fail: null as string | null,
  disposed: 0,
  disposeFails: false,
}))

vi.mock('./client.js', () => ({
  CodexClient: class {
    constructor(_handlers: unknown, opts: { cwd?: string }) {
      state.ranIn.push(opts.cwd)
    }
    request(method: string): Promise<unknown> {
      state.requests.push(method)
      if (method === 'thread/delete' && state.fail) return Promise.reject(new Error(state.fail))
      return Promise.resolve({})
    }
    notify(): void {}
    respond(): void {}
    async dispose(): Promise<void> {
      state.disposed++
      if (state.disposeFails) throw new Error('the close failed')
    }
  },
}))

const { CodexAdapter } = await import('./index.js')

beforeEach(() => {
  state.requests.length = 0
  state.ranIn.length = 0
  state.fail = null
  state.disposed = 0
  state.disposeFails = false
})

describe('codex deleteExternalConversation', () => {
  it('calls thread/delete when there is something to delete', async () => {
    await new CodexAdapter({ git: NO_GIT }).deleteExternalConversation('t1')
    expect(state.requests).toContain('thread/delete')
  })

  it("does not run in the session's folder, which may be gone: a process cannot start there", async () => {
    await new CodexAdapter({ git: NO_GIT }).deleteExternalConversation('t1')
    expect(state.ranIn).toEqual([realOs().env.home])
  })

  it('a rejection saying no rollout exists is treated as success — this is what a session that was never used looks like', async () => {
    state.fail = '{"code":-32600,"message":"no rollout found for thread id 01a0"}'
    await expect(new CodexAdapter({ git: NO_GIT }).deleteExternalConversation('t1')).resolves.toBeUndefined()
  })

  it('does not swallow other failures — must not report success while the original still exists', async () => {
    state.fail = 'permission denied'
    await expect(new CodexAdapter({ git: NO_GIT }).deleteExternalConversation('t1')).rejects.toThrow(/permission denied/)
  })

  it('closes the short-lived client either way', async () => {
    state.fail = '{"code":-32600,"message":"no rollout found for thread id x"}'
    await new CodexAdapter({ git: NO_GIT }).deleteExternalConversation('t1')
    expect(state.disposed).toBe(1)
  })
})

describe('a short-lived codex client that fails to close', () => {
  it('still reports the delete as done', async () => {
    state.disposeFails = true
    await expect(new CodexAdapter({ git: NO_GIT }).deleteExternalConversation('t1')).resolves.toBeUndefined()
  })
})
