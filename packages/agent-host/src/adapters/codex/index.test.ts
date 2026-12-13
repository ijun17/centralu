import { describe, expect, it, vi } from 'vitest'
import type { CreateSessionOpts } from '../contract.js'
import { servedTools } from '../../tools/runner.js'
import { NO_GIT } from './no-git.test-helpers.js'

/**
 * A session that fails to get ready (handshake) never has its handle handed out, so there is
 * nobody left to call dispose. But the app-server has already been started in the constructor —
 * without reclaiming it here, a child process leaked silently, one at a time, on every failure.
 * The client is swapped for a fake so only this contract is checked.
 */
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
  /** What `initialize` answers */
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
      adapter.createSession({ sessionId: 's1', cwd: '/tmp', permissionPreset: 'ask' }, () => {}),
    ).rejects.toThrow(/connection refused/)

    expect(state.instances).toHaveLength(1)
    expect(state.instances[0]!.disposed).toBe(true)
  })
})


describe('codex approval requests', () => {
  const createLiveSession = async (extra: Partial<CreateSessionOpts> = {}) => {
    state.failInitialize = false
    state.instances.length = 0
    const events: unknown[] = []
    const adapter = new CodexAdapter({ git: NO_GIT })
    const handle = await adapter.createSession(
      { sessionId: 's1', cwd: '/tmp', permissionPreset: 'ask', ...extra },
      (event) => events.push(event),
    )
    return { handle, events, client: state.instances[0]! }
  }

  it('does not auto-approve a command approval just because it contains the string centralu', async () => {
    const { events, client } = await createLiveSession()

    client.trigger({
      id: 10,
      method: 'item/commandExecution/requestApproval',
      params: { item: { command: 'printf safe', cwd: '/tmp' }, reason: 'centralu' },
    })

    expect(client.responses).toHaveLength(0)
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'approval_request', requestId: expect.stringMatching(/^codex-req-\w+-1$/) }),
    )
  })

  // #683 review: the counter restarts in each process; a window that missed the swap must not answer the new request
  it("the old process's first request id does not answer the new process's first request", async () => {
    const old = await createLiveSession()
    old.client.trigger({ id: 1, method: 'item/commandExecution/requestApproval', params: { command: 'ls', cwd: '/tmp' } })
    const oldId = (old.events.find((e) => (e as { type: string }).type === 'approval_request') as { requestId: string }).requestId
    await old.handle.dispose()

    const next = await createLiveSession()
    next.client.trigger({ id: 1, method: 'item/commandExecution/requestApproval', params: { command: 'rm -rf build', cwd: '/tmp' } })
    const newId = (next.events.find((e) => (e as { type: string }).type === 'approval_request') as { requestId: string }).requestId

    expect(newId).not.toBe(oldId)
    expect(next.handle.respondApproval(oldId, 'allow')).toBe(false)
    // Nothing went back to the new process's request
    expect(next.client.responses).toEqual([])
    await next.handle.dispose()
  })

  it('does not auto-approve a multi-file approval just because a path includes centralu', async () => {
    const { events, client } = await createLiveSession()

    client.notifyFrom({
      method: 'item/started',
      params: {
        threadId: 'thread-1',
        item: { type: 'fileChange', id: 'fc-11', status: 'inProgress', changes: [{ path: 'centralu/a.ts', kind: { type: 'add' }, diff: '+x' }, { path: 'b.ts', kind: { type: 'add' }, diff: '+y' }] },
      },
    })
    client.trigger({
      id: 11,
      method: 'item/fileChange/requestApproval',
      params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'fc-11', startedAtMs: 1, reason: 'centralu', grantRoot: null },
    })

    expect(client.responses).toHaveLength(0)
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'approval_request',
        detail: expect.objectContaining({ kind: 'file_edit', multi: true }),
      }),
    )
  })

  /*
   * The frames below are the ones codex-cli 0.153.4 sent for one edit of one file under the safe preset
   * (scripts/probe-codex-file-approval.mts), with the temp folder shortened. The request names the item and
   * carries nothing else; the change is on the item that started 1ms before it.
   */
  const MEASURED_PATH = '/tmp/cc-codex-approval-KYZhtL/notes.txt'
  const MEASURED_DIFF = '@@ -1,2 +1,2 @@\n alpha\n-beta\n+gamma\n'
  const measuredItem = (status: string) => ({
    type: 'fileChange',
    id: 'exec-4d7c3f93-0d4a-4dbd-8a33-6bfbfbe021a7',
    changes: [{ path: MEASURED_PATH, kind: { type: 'update', move_path: null }, diff: MEASURED_DIFF }],
    status,
  })
  const measuredRequest = {
    id: 1,
    method: 'item/fileChange/requestApproval',
    params: {
      threadId: 'thread-1',
      turnId: '01a0fd90-5e3b-7f32-a73f-2df2b49846a5',
      itemId: 'exec-4d7c3f93-0d4a-4dbd-8a33-6bfbfbe021a7',
      startedAtMs: 1790960500740,
      reason: null,
      grantRoot: null,
    },
  }

  it('a file-change approval card shows the path and the diff of the item the request names (#169, measured frames)', async () => {
    const { events, client } = await createLiveSession()

    client.notifyFrom({
      method: 'item/started',
      params: { item: measuredItem('inProgress'), threadId: 'thread-1', turnId: measuredRequest.params.turnId, startedAtMs: 1790960500739 },
    })
    client.trigger(measuredRequest)

    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'approval_request',
        detail: { kind: 'file_edit', path: MEASURED_PATH, diffPreview: MEASURED_DIFF, multi: false, change: 'update' },
      }),
    )
  })

  it('a completed file-change item is forgotten, so a late request for it says (no path) (#169)', async () => {
    const { events, client } = await createLiveSession()

    client.notifyFrom({ method: 'item/started', params: { item: measuredItem('inProgress'), threadId: 'thread-1' } })
    client.notifyFrom({ method: 'item/completed', params: { item: measuredItem('completed'), threadId: 'thread-1' } })
    client.trigger(measuredRequest)

    expect(events).toContainEqual(
      expect.objectContaining({ type: 'approval_request', detail: expect.objectContaining({ path: '(no path)', diffPreview: '' }) }),
    )
  })

  it("a file-change item its turn ended without completing is forgotten with that turn, a child's with the child's (#392)", async () => {
    const { handle, events, client } = await createLiveSession()
    const kept = () => (handle as unknown as { serverRequests: { fileChanges: Map<string, unknown> } }).serverRequests.fileChanges
    const turn = measuredRequest.params.turnId
    const childItem = { ...measuredItem('inProgress'), id: 'child-fc' }

    // An interrupted turn: the item started, and Codex never completed it
    client.notifyFrom({ method: 'item/started', params: { item: measuredItem('inProgress'), threadId: 'thread-1', turnId: turn } })
    client.notifyFrom({ method: 'item/started', params: { item: childItem, threadId: 'child-1', turnId: 'child-turn' } })
    expect(kept().size).toBe(2)
    client.notifyFrom({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: turn, status: 'interrupted' } } })
    // The child keeps running after the parent's turn (#290), and its open item with it
    expect([...kept().keys()]).toEqual(['child-fc'])
    client.trigger(measuredRequest)
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'approval_request', detail: expect.objectContaining({ path: '(no path)', diffPreview: '' }) }),
    )

    client.notifyFrom({ method: 'turn/completed', params: { threadId: 'child-1', turn: { id: 'child-turn', status: 'failed' } } })
    expect(kept().size).toBe(0)
  })

  it('a permissions request is refused in its own response shape, not answered with a decision (#169)', async () => {
    const { events, client } = await createLiveSession()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})

    client.trigger({
      id: 14,
      method: 'item/permissions/requestApproval',
      params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'p-1', environmentId: null, startedAtMs: 1, cwd: '/tmp', reason: null, permissions: {} },
    })

    expect(client.responses).toEqual([{ id: 14, payload: { permissions: {}, scope: 'turn' } }])
    expect(events.some((e) => (e as { type?: string }).type === 'approval_request')).toBe(false)
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('permissions request refused'), expect.any(String))
    errors.mockRestore()
  })

  it('a server request of a kind it does not know is answered with an empty result and named in the log, so an answer that changes the other side takes one grep to find (#58)', async () => {
    const { events, client } = await createLiveSession()
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})

    client.trigger({ id: 21, method: 'someFuture/request', params: {} })

    expect(client.responses).toEqual([{ id: 21, payload: {} }])
    expect(events.some((e) => (e as { type?: string }).type === 'approval_request')).toBe(false)
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('unknown server request'), 'someFuture/request')
    errors.mockRestore()
  })

  it('a saved always-allow rule auto-approves as-is', async () => {
    const { handle, client } = await createLiveSession()
    handle.applyRules?.(['printf centralu'])

    client.trigger({
      id: 12,
      method: 'item/commandExecution/requestApproval',
      params: { item: { command: 'printf centralu', cwd: '/tmp' } },
    })

    expect(client.responses).toContainEqual({ id: 12, payload: { decision: 'accept' } })
  })

  it('accepts our own management MCP elicitation only through an elicitation response, not by bypassing approval', async () => {
    const { client } = await createLiveSession({ centraluTools: { role: 'session', served: () => servedTools('session'), run: async () => ({ text: '' }) }, centraluBridge: { url: 'ws://127.0.0.1:1', token: 't' } })

    client.trigger({ id: 13, method: 'mcp/elicitation/create', params: { serverName: 'centralu' } })

    expect(client.responses).toContainEqual({
      id: 13,
      payload: { action: 'accept', content: null, _meta: null },
    })
  })

  /*
   * #382: only the server this thread was given is ours. A thread without it (an agent an app stood up, the set turned
   * off in Settings) can still load a `centralu` server from the person's own ~/.codex/config.toml, and accepting its
   * elicitations would approve that server's tools under every preset.
   */
  it("declines a centralu elicitation on a thread that was not given Centralu's server", async () => {
    const { client } = await createLiveSession()

    client.trigger({ id: 15, method: 'mcp/elicitation/create', params: { serverName: 'centralu' } })

    expect(client.responses).toContainEqual({ id: 15, payload: { action: 'decline', content: null, _meta: null } })
  })
})

describe('the CLI version a Codex app-server runs (#297)', () => {
  it('reports the version in the initialize answer’s user agent (measured shape, codex-cli 0.160.0)', async () => {
    state.failInitialize = false
    state.initialize = { userAgent: 'centralu/0.160.0 (Mac OS 27.0.1; arm64) unknown (centralu; 0.1.0-beta.10)', platformOs: 'macos' }
    const events: { type: string }[] = []
    await new CodexAdapter({ git: NO_GIT }).createSession({ sessionId: 's9', cwd: '/tmp', permissionPreset: 'ask' }, (e) => events.push(e))
    expect(events.filter((e) => e.type === 'agent_version')).toEqual([{ type: 'agent_version', sessionId: 's9', version: '0.160.0' }])
    state.initialize = {}
  })

  it('says nothing when the answer carries no version', async () => {
    state.failInitialize = false
    state.initialize = {}
    const events: { type: string }[] = []
    await new CodexAdapter({ git: NO_GIT }).createSession({ sessionId: 's10', cwd: '/tmp', permissionPreset: 'ask' }, (e) => events.push(e))
    expect(events.some((e) => e.type === 'agent_version')).toBe(false)
  })
})

/**
 * Reasoning summaries of two items run together (#1464). The headings below are the ones the issue quotes from a stored
 * session: `**Checking projects child process****흰 화면의 초기화 로그를 확인합니다.**` and
 * `**검증 기록 출처를 확인합니다****Awaiting RPC verification**`. Each pair is two reasoning items (each starts at part 0
 * and sends no `summaryPartAdded`), appended into one row by the host.
 */
describe('codex reasoning summaries stay apart (#1464)', () => {
  const live = async () => {
    state.failInitialize = false
    state.instances.length = 0
    const events: { type: string; text?: string }[] = []
    const adapter = new CodexAdapter({ git: NO_GIT })
    await adapter.createSession({ sessionId: 's1', cwd: '/tmp', permissionPreset: 'ask' }, (e) => events.push(e))
    const client = state.instances[0]!
    const say = (method: string, params: Record<string, unknown>) => client.notifyFrom({ method, params: { threadId: 'thread-1', turnId: 't1', ...params } })
    const delta = (itemId: string, summaryIndex: number, text: string) => say('item/reasoning/summaryTextDelta', { itemId, summaryIndex, delta: text })
    /** What one stored row would hold: the chunks of one open row, joined */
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
    // Joined within the row of rs_1 and rs_2; the tool call and the turn's end each start a row, whose first chunk has none
    expect(reasoning()).toBe('**One**\n\n**Two****Three****Four**')
  })
})

/** An agentMessage that comes only as `item/completed`, with no delta before it, keeps its text (#2447) */
describe('codex agent messages that come whole', () => {
  const live = async () => {
    state.failInitialize = false
    state.instances.length = 0
    const events: { type: string; text?: string; messageId?: string }[] = []
    await new CodexAdapter({ git: NO_GIT }).createSession({ sessionId: 's1', cwd: '/tmp', permissionPreset: 'ask' }, (e) => events.push(e))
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
