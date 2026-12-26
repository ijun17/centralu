import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { NormalizedEvent } from '@cc/protocol'
import { temporaryFolder } from '../adapters/frames/replay.test-helpers.js'
import { claudeSdk, standing, tellsTo, tools } from './message-fate.test-helpers.js'

vi.mock('@anthropic-ai/claude-agent-sdk', async (original) => ({ ...(await original<object>()), ...claudeSdk() }))
vi.mock('../adapters/codex/client.js', async () => ({ CodexClient: (await import('./message-fate.test-helpers.js')).CodexServer }))

const { ClaudeAdapter } = await import('../adapters/claude/index.js')
const { CLAUDE_CLI } = await import('../adapters/claude/recorded.test-helpers.js')
const { CodexAdapter } = await import('../adapters/codex/index.js')
const { NO_GIT } = await import('../adapters/codex/no-git.test-helpers.js')
const { Store } = await import('../dev-services/store.js')
const { testHost } = await import('../test-host.js')
const { trustedProject } = await import('./trusted-project.test-helpers.js')

const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r))
}

let place: ReturnType<typeof temporaryFolder>
beforeEach(() => {
  place = temporaryFolder('cc-crash-')
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
  place.remove()
})

type Step = 'say' | 'mail' | 'take' | 'end' | 'card' | 'exit' | 'fail'
const NO_TURN = { stopped: '', turnEnded: 0 }

it.each<[string, 'claude' | 'codex', Step[], string[], object]>([
  ['a card before any turn', 'claude', ['card', 'exit'], ['approval_resolved', 'error'], { ...NO_TURN, turnBy: undefined }],
  ['a card after its turn', 'claude', ['say', 'take', 'end', 'card', 'exit'], ['approval_resolved', 'error'], { ...NO_TURN, turnBy: 'person' }],
  ['a card after its turn, and an error without an exit', 'claude', ['say', 'take', 'end', 'card', 'fail'], ['approval_resolved', 'error'], { ...NO_TURN, turnBy: 'person' }],
  ['a card in a turn', 'claude', ['say', 'take', 'card', 'exit'], ['approval_resolved', 'error'], { stopped: 'error', turnEnded: 1, turnBy: 'person' }],
  ["a person's message waits behind a turn of mail", 'claude', ['mail', 'take', 'say', 'exit'], ['notice', 'error'], { stopped: 'error', turnEnded: 1, turnBy: 'agentMail' }],
  ["a person's message joined a turn of mail", 'codex', ['mail', 'take', 'say', 'exit'], ['notice', 'error'], { stopped: 'error', turnEnded: 1, turnBy: 'person' }],
])('a crash is stored after what its process leaves behind, and ends the turn if one ran: %s (#3325, #3328)', async (_name, tool, steps, rows, ends) => {
  const store = new Store()
  const sent: NormalizedEvent[] = []
  const adapters = [new ClaudeAdapter(CLAUDE_CLI), new CodexAdapter({ git: NO_GIT })].map(standing)
  const host = testHost(store, new Map(adapters.map((a) => [a.tool, a])), (e) => void sent.push(e))
  tellsTo({ took: () => {}, lost: () => {}, closing: new Map() })
  const told = { stopped: '', turnEnded: 0 }
  host.mail.view.hooks.set({ sessionChanged: () => {}, sessionGone: () => {}, stopped: (_id, why) => void (told.stopped = why), turnEnded: () => void told.turnEnded++ })
  const project = await trustedProject(host, place.path)
  const { id } = await host.starts.createSession({ projectId: project.id, cwd: place.path, tool, permissionPreset: 'ask' })
  await settle()
  let mark = 0
  const step = (what: Step) => {
    const cli = tools.get(id)!
    switch (what) {
      case 'say': return void host.inputs.send(id, 'words', undefined, { fromPerson: true })
      case 'mail': return void host.events.deliverMail(id, { text: 'a mail', quiet: false, line: '', by: 'agentMail' })
      case 'take': return cli.take()
      case 'end': return cli.end()
      case 'card': return cli.asks()
      case 'exit': return cli.crash()
      case 'fail': return host.events.onEvent({ type: 'error', sessionId: id, error: { code: 'adapter_crashed', message: 'gone', retryable: true } }, host.table.handles.get(id))
    }
  }
  for (const what of steps) {
    mark = sent.length
    Object.assign(told, { stopped: '', turnEnded: 0 })
    step(what)
    await settle()
  }
  const said = sent.slice(mark).flatMap((e) => ('seq' in e && e.seq !== undefined ? [{ seq: e.seq, type: e.type }] : []))
  const stored = store.messages.loadMessages(id, 50).slice(-rows.length).map((r) => ({ seq: r.seq, type: (r.payload as NormalizedEvent).type }))
  expect(said.map((r) => r.type)).toEqual(rows)
  expect(stored).toEqual(said)
  expect(sent.slice(mark).filter((e) => e.type === 'state_change' && e.state === 'error')).toEqual([])
  expect({ ...told, turnBy: host.table.meta.get(id)!.turnBy }).toEqual(ends)
  await host.tenure.disposeAll()
  store.close()
})
