import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NormalizedEvent, SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { SIGN_IN_NOTE } from '../adapters/input-receipts.js'
import { realOs } from '../os/real.js'
import { tempRoot } from '../temp-dir.test-helpers.js'

const { files, paths: { path: { join } } } = realOs()

const EXPIRED = '2026-12-01T00:00:00.000Z'
const tool = vi.hoisted(() => ({ loginExpiresAt: '', authFile: '', checks: 0, started: 0, asked: [] as string[] }))

vi.mock('../env-path.js', async (original) => ({ ...(await original<typeof import('../env-path.js')>()), whichTool: (name: string) => name }))
vi.mock('../os/exec.js', async (original) => ({
  ...(await original<typeof import('../os/exec.js')>()),
  execText: async (_command: string, args: string[]) => {
    if (args[0] === '--version') tool.checks++
    return { stdout: args.includes('auth') ? JSON.stringify({ loggedIn: true, loginExpiresAt: tool.loginExpiresAt }) : '1.0.0', stderr: '' }
  },
}))

const LIMIT = 'Failed to authenticate: this login reached its time limit and cannot be renewed.'
vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({
  ...(await original<typeof import('@anthropic-ai/claude-agent-sdk')>()),
  query: ({ prompt }: { prompt: AsyncIterable<{ message: { content: { text: string }[] } }> }) => {
    tool.started++
    async function* says() {
      yield { type: 'system', subtype: 'init', claude_code_version: '2.1.358', capabilities: [], apiKeySource: 'none' }
      for await (const input of prompt) {
        tool.asked.push(input.message.content.map((c) => c.text).join(''))
        const refused = tool.loginExpiresAt === EXPIRED
        if (refused) yield { type: 'assistant', parent_tool_use_id: null, error: 'authentication_failed', message: { id: 'm1', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: LIMIT }] } }
        yield { type: 'result', subtype: 'success', is_error: refused, result: refused ? LIMIT : 'done', modelUsage: {} }
      }
    }
    return { [Symbol.asyncIterator]: says, interrupt: async () => ({}), close: () => {}, supportedCommands: async () => [], getContextUsage: async () => undefined }
  },
}))

const REVOKED = { message: 'Your access token could not be refreshed because your refresh token was revoked.', codexErrorInfo: 'unauthorized' }
vi.mock('../adapters/codex/client.js', () => ({
  CodexClient: class {
    private readonly signIn = files.readFileSync(tool.authFile, 'utf8')
    constructor(private readonly handlers: { onNotification: (n: { method: string; params?: unknown }) => void }) {}
    async request(method: string, params: { threadId?: string; clientUserMessageId?: string; input?: { text: string }[] } = {}): Promise<unknown> {
      if (method === 'thread/start' || method === 'thread/resume') tool.started++
      if (method === 'thread/start') return { thread: { id: `thread-${tool.started}` } }
      if (method === 'thread/resume') return { thread: { id: params.threadId } }
      if (method !== 'turn/start') return {}
      tool.asked.push(params.input!.map((i) => i.text).join(''))
      const turn = { id: `turn-${tool.asked.length}`, items: [] }
      const refused = this.signIn === 'revoked'
      setImmediate(() => {
        this.handlers.onNotification({ method: 'turn/started', params: { threadId: params.threadId, turn: { ...turn, status: 'inProgress' } } })
        this.handlers.onNotification({ method: 'item/started', params: { threadId: params.threadId, turnId: turn.id, item: { type: 'userMessage', id: 'asked', clientId: params.clientUserMessageId } } })
        this.handlers.onNotification({ method: 'turn/completed', params: { threadId: params.threadId, turn: { ...turn, status: refused ? 'failed' : 'completed', ...(refused ? { error: REVOKED } : {}) } } })
      })
      return { turn: { ...turn, status: 'inProgress' } }
    }
    notify(): void {}
    respond(): void {}
    async dispose(): Promise<void> {}
  },
}))

const { ClaudeAdapter } = await import('../adapters/claude/index.js')
const { CodexAdapter } = await import('../adapters/codex/index.js')
const { Store } = await import('../dev-services/store.js')
const { testHost } = await import('../test-host.js')
const { trustedProject } = await import('./trusted-project.test-helpers.js')
const { PROBE_STEPS_MS, STAGGER_MS, TICK_MS } = await import('./turn-continue.js')

let dir = ''
beforeEach(() => {
  dir = tempRoot('sign-in-continues-')
  vi.stubEnv('CC_DATA_DIR', join(dir, 'data'))
  vi.stubEnv('CODEX_HOME', dir)
  Object.assign(tool, { loginExpiresAt: EXPIRED, authFile: join(dir, 'auth.json'), checks: 0, started: 0, asked: [] })
  files.writeFileSync(tool.authFile, 'revoked')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

it.each<[ToolName, () => AgentAdapter, string, () => void]>([
  ['claude', () => new ClaudeAdapter({ platform: 'linux', executable: () => 'claude', startGapMs: 0, dataRoot: () => dir }), LIMIT, () => (tool.loginExpiresAt = '2027-01-29T00:00:00.000Z')],
  ['codex', () => new CodexAdapter(), REVOKED.message, () => files.writeFileSync(tool.authFile, 'signed in again')],
])('%s: two sessions its lost sign-in stopped wait with one check a step, and both go on in a new process once it is signed in again (#3484)', async (name, adapter, words, signIn) => {
  const events: NormalizedEvent[] = []
  const mgr = testHost(new Store(), new Map([[name, adapter()]]), (e) => events.push(e), undefined, { worktreeRoot: dir })
  const project = await trustedProject(mgr, dir)
  const ids: string[] = []
  for (const text of ['one', 'two']) {
    const s = await mgr.starts.createSession({ projectId: project.id, cwd: dir, tool: name })
    ids.push(s.id)
    await mgr.inputs.send(s.id, text)
  }
  const both = (): SessionInfo[] => ids.map((id) => mgr.table.listSessions().find((s) => s.id === id)!)
  await vi.waitFor(() => expect(both().map((s) => s.interruption)).toEqual(ids.map(() => ({ reason: 'sign_in', at: expect.any(Number), detail: words, autoContinue: { tries: 0 } }))))
  expect([...tool.asked].sort()).toEqual(['one', 'two'])
  const [startedFirst, checkedFirst] = [tool.started, tool.checks]

  await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[0] + PROBE_STEPS_MS[1] + PROBE_STEPS_MS[2] + TICK_MS)
  expect(tool.checks - checkedFirst).toBe(3)
  expect([...tool.asked].sort()).toEqual(['one', 'two'])

  signIn()
  await vi.advanceTimersByTimeAsync(PROBE_STEPS_MS[3] + TICK_MS + STAGGER_MS)
  await vi.waitFor(() => expect(both().map((s) => [s.state, s.interruption ?? null])).toEqual(ids.map(() => ['waiting_input', null])))
  expect(tool.asked.slice(2)).toEqual([SIGN_IN_NOTE, SIGN_IN_NOTE])
  expect(tool.started - startedFirst).toBe(2)
  const said = events.flatMap((e) => (e.type === 'notice' && e.label === 'continue' ? [[e.sessionId, e.text]] : []))
  expect(said.sort()).toEqual(ids.map((id) => [id, 'The sign-in works again, so Centralu continued this turn.']).sort())
  await mgr.tenure.disposeAll()
})
