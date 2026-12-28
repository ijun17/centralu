import { describe, expect, it, vi } from 'vitest'
import type { CreateSessionOpts } from '../contract.js'
import { servedTools } from '../../tools/runner.js'
import { NO_GIT } from './no-git.test-helpers.js'

type MockServerRequest = { readonly id: number | string; readonly method: string; readonly params?: unknown }
type MockHandlers = {
  readonly onServerRequest: (request: MockServerRequest) => void
  readonly onNotification: (notification: { readonly method: string; readonly params?: unknown }) => void
}
type MockInstance = {
  readonly disposed: boolean
  readonly responses: readonly { readonly id: number | string; readonly payload: unknown }[]
  trigger(request: MockServerRequest): void
  notifyFrom(notification: { readonly method: string; readonly params?: unknown }): void
}

const state = vi.hoisted(() => ({
  failInitialize: true,
  initialize: {} as Record<string, unknown>,
  instances: [] as MockInstance[],
}))

vi.mock('./client.js', () => ({
  CodexClient: class implements MockInstance {
    disposed = false
    responses: { readonly id: number | string; readonly payload: unknown }[] = []
    private readonly handlers: MockHandlers

    constructor(handlers: MockHandlers) {
      this.handlers = handlers
      state.instances.push(this)
    }

    request(method: string): Promise<Record<string, unknown>> {
      if (state.failInitialize) {
        return Promise.reject(new Error(`connection refused during ${method}`))
      }
      if (method === 'initialize') return Promise.resolve(state.initialize)
      if (method === 'thread/start') return Promise.resolve({ thread: { id: 'thread-1' } })
      return Promise.resolve({})
    }

    notify(): void {}

    respond(id: number | string, payload: unknown): void {
      this.responses.push({ id, payload })
    }

    refuse(id: number | string, method: string): void {
      this.responses.push({ id, payload: `no method ${method}` })
    }

    trigger(request: MockServerRequest): void {
      this.handlers.onServerRequest(request)
    }

    notifyFrom(notification: { readonly method: string; readonly params?: unknown }): void {
      this.handlers.onNotification(notification)
    }

    async dispose(): Promise<void> {
      this.disposed = true
    }
  },
}))

const { CodexAdapter } = await import('./index.js')

describe('codex session readiness failure', () => {
  it('reclaims the started app-server when the handshake fails (guards against a leaked child per failure)', async () => {
    state.failInitialize = true
    const adapter = new CodexAdapter({ git: NO_GIT })

    await expect(
      adapter.createSession({ sessionId: 's1', cwd: '/tmp' }, () => {}),
    ).rejects.toThrow(/connection refused/)

    expect(state.instances).toHaveLength(1)
    expect(state.instances[0]!.disposed).toBe(true)
  })
})


describe('what Codex asks Centralu', () => {
  const createLiveSession = async (extra: Partial<CreateSessionOpts> = {}) => {
    state.failInitialize = false
    state.instances.length = 0
    const events: unknown[] = []
    const adapter = new CodexAdapter({ git: NO_GIT })
    const handle = await adapter.createSession(
      { sessionId: 's1', cwd: '/tmp', ...extra },
      (event) => events.push(event),
    )
    return { handle, events, client: state.instances[0]! }
  }

  it('a permissions request is refused in its own response shape, not answered with a decision (#169)', async () => {
    const { events, client } = await createLiveSession()

    client.trigger({
      id: 14,
      method: 'item/permissions/requestApproval',
      params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'p-1', environmentId: null, startedAtMs: 1, cwd: '/tmp', reason: null, permissions: {} },
    })

    expect(client.responses).toEqual([{ id: 14, payload: { permissions: {}, scope: 'turn' } }])
    expect(events.some((e) => (e as { type?: string }).type === 'approval_request')).toBe(false)
  })

  it('a server request of a kind it does not know is answered as a method it does not have, not with an empty result', async () => {
    const { events, client } = await createLiveSession()

    client.trigger({ id: 21, method: 'someFuture/request', params: {} })

    expect(client.responses).toEqual([{ id: 21, payload: 'no method someFuture/request' }])
    expect(events.some((e) => (e as { type?: string }).type === 'approval_request')).toBe(false)
  })

  it('accepts our own management MCP elicitation only through an elicitation response, not by bypassing approval', async () => {
    const { client } = await createLiveSession({ centraluTools: { role: 'session', served: () => servedTools('session'), run: async () => ({ text: '' }) }, centraluBridge: { url: 'ws://127.0.0.1:1', token: 't' } })

    client.trigger({ id: 13, method: 'mcpServer/elicitation/request', params: { serverName: 'centralu', _meta: { codex_approval_kind: 'mcp_tool_call' } } })

    expect(client.responses).toContainEqual({
      id: 13,
      payload: { action: 'accept', content: null, _meta: null },
    })
  })

  it("declines a centralu elicitation on a thread that was not given Centralu's server", async () => {
    const { client } = await createLiveSession()

    client.trigger({ id: 15, method: 'mcpServer/elicitation/request', params: { serverName: 'centralu', _meta: { codex_approval_kind: 'mcp_tool_call' } } })

    expect(client.responses).toContainEqual({ id: 15, payload: { action: 'decline', content: null, _meta: null } })
  })
})

describe('the CLI version a Codex app-server runs (#297)', () => {
  it('reports the version in the initialize answer’s user agent (measured shape, codex-cli 0.160.0)', async () => {
    state.failInitialize = false
    state.initialize = { userAgent: 'centralu/0.160.0 (Mac OS 27.0.1; arm64) unknown (centralu; 0.1.0-beta.10)', platformOs: 'macos' }
    const events: { type: string }[] = []
    await new CodexAdapter({ git: NO_GIT }).createSession({ sessionId: 's9', cwd: '/tmp' }, (e) => events.push(e))
    expect(events.filter((e) => e.type === 'agent_version')).toEqual([{ type: 'agent_version', sessionId: 's9', version: '0.160.0' }])
    state.initialize = {}
  })

  it('says nothing when the answer carries no version', async () => {
    state.failInitialize = false
    state.initialize = {}
    const events: { type: string }[] = []
    await new CodexAdapter({ git: NO_GIT }).createSession({ sessionId: 's10', cwd: '/tmp' }, (e) => events.push(e))
    expect(events.some((e) => e.type === 'agent_version')).toBe(false)
  })
})

describe('codex reasoning summaries stay apart (#1464)', () => {
  const live = async () => {
    state.failInitialize = false
    state.instances.length = 0
    const events: { type: string; text?: string }[] = []
    const adapter = new CodexAdapter({ git: NO_GIT })
    await adapter.createSession({ sessionId: 's1', cwd: '/tmp' }, (e) => events.push(e))
    const client = state.instances[0]!
    const say = (method: string, params: Record<string, unknown>) => client.notifyFrom({ method, params: { threadId: 'thread-1', turnId: 't1', ...params } })
    const delta = (itemId: string, summaryIndex: number, text: string) => say('item/reasoning/summaryTextDelta', { itemId, summaryIndex, delta: text })
    const reasoning = () => events.filter((e) => e.type === 'reasoning_delta').map((e) => e.text ?? '').join('')
    return { events, say, delta, reasoning }
  }

  it('a second reasoning item starts after a blank line, not glued to the first', async () => {
    const { delta, reasoning } = await live()
    delta('rs_1', 0, '**Checking projects child process**')
    delta('rs_2', 0, '**흰 화면의 초기화 로그를 확인합니다.**')
    expect(reasoning()).toBe('**Checking projects child process**\n\n**흰 화면의 초기화 로그를 확인합니다.**')
  })

  it('an empty first chunk of the second item does not make its next chunk look like a continuation', async () => {
    const { delta, reasoning } = await live()
    delta('rs_1', 0, '**One**')
    delta('rs_2', 0, '')
    delta('rs_2', 0, '**Two**')
    expect(reasoning()).toBe('**One**\n\n**Two**')
  })

  it('the same for headings of two languages, streamed in chunks', async () => {
    const { delta, reasoning } = await live()
    delta('rs_1', 0, '**검증 기록 ')
    delta('rs_1', 0, '출처를 확인합니다**')
    delta('rs_2', 0, '**Awaiting RPC ')
    delta('rs_2', 0, 'verification**')
    expect(reasoning()).toBe('**검증 기록 출처를 확인합니다**\n\n**Awaiting RPC verification**')
  })

  it('parts of one item keep the one blank line summaryPartAdded gives them', async () => {
    const { say, delta, reasoning } = await live()
    delta('rs_1', 0, '**One**')
    say('item/reasoning/summaryPartAdded', { itemId: 'rs_1', summaryIndex: 1 })
    delta('rs_1', 1, '**Two**')
    delta('rs_2', 0, '**Three**')
    expect(reasoning()).toBe('**One**\n\n**Two**\n\n**Three**')
  })

  it('the first reasoning of a row, after a tool call or in the next turn, has no blank line in front', async () => {
    const { say, delta, reasoning } = await live()
    delta('rs_1', 0, '**One**')
    delta('rs_2', 0, '**Two**')
    say('item/completed', { item: { type: 'commandExecution', id: 'c1', command: 'ls', cwd: '/tmp', status: 'completed', aggregatedOutput: '', exitCode: 0, commandActions: [], source: 'agent', processId: null, durationMs: 1 } })
    delta('rs_3', 0, '**Three**')
    say('turn/completed', { turn: { id: 't1', status: 'completed', items: [], error: null } })
    delta('rs_4', 0, '**Four**')
    expect(reasoning()).toBe('**One**\n\n**Two****Three****Four**')
  })
})

describe('codex agent messages that come whole', () => {
  const live = async () => {
    state.failInitialize = false
    state.instances.length = 0
    const events: { type: string; text?: string; messageId?: string }[] = []
    await new CodexAdapter({ git: NO_GIT }).createSession({ sessionId: 's1', cwd: '/tmp' }, (e) => events.push(e))
    const client = state.instances[0]!
    const say = (method: string, params: Record<string, unknown>) => client.notifyFrom({ method, params: { threadId: 'thread-1', turnId: 't1', ...params } })
    const completed = (id: string, text: string) => say('item/completed', { item: { type: 'agentMessage', id, text, phase: 'commentary' } })
    const said = () => events.filter((e) => e.type === 'message_delta').map((e) => [e.messageId, e.text])
    return { say, completed, said }
  }

  it('a completed item with no delta before it says its text', async () => {
    const { completed, said } = await live()
    completed('msg_1', 'Running the tests now.')
    expect(said()).toEqual([['msg_1', 'Running the tests now.']])
  })

  it('a completed item whose deltas carried the text says it once', async () => {
    const { say, completed, said } = await live()
    say('item/agentMessage/delta', { itemId: 'msg_1', delta: 'Done.' })
    completed('msg_1', 'Done.')
    completed('msg_2', 'And one more.')
    expect(said()).toEqual([['msg_1', 'Done.'], ['msg_1', ''], ['msg_2', 'And one more.']])
  })

  it('after a delta that names no item, no completed item of that turn repeats the text; the next turn fills again', async () => {
    const { say, completed, said } = await live()
    say('item/agentMessage/delta', { delta: 'Old CLI.' })
    completed('msg_1', 'Old CLI.')
    say('turn/completed', { turn: { id: 't1', status: 'completed', items: [], error: null } })
    completed('msg_2', 'Next turn.')
    expect(said()).toEqual([[undefined, 'Old CLI.'], ['msg_1', ''], ['msg_2', 'Next turn.']])
  })
})
