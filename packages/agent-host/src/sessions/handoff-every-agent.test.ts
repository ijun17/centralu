import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { realOs } from '../os/real.js'
import type { SessionInfo, ToolName } from '@cc/protocol'
import { EVENTS_OF, receivedFrames } from '../adapters/frames/readers.test-helpers.js'
import { Store } from '../dev-services/store.js'
import { testHost, type TestHost } from '../test-host.js'
import { FakeAdapter, projectDirs } from './manager.test-helpers.js'
import { wireHostMail } from './host-mail.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

const FROM: { tool: keyof typeof EVENTS_OF; recording: string; what: string; said: string; answered: string }[] = [
  { tool: 'claude', recording: 'claude/recordings/claude-code-2.1.316/compact', what: 'a compacted conversation', said: 'Reply with exactly: one', answered: 'one' },
  { tool: 'codex', recording: 'codex/recordings/codex-0.160.0/compact', what: 'a compacted conversation', said: 'Reply with exactly: one', answered: 'one' },
  { tool: 'opencode', recording: 'acp/recordings/opencode-1.19.4/compact', what: 'a compacted conversation', said: 'Reply with exactly: one', answered: 'one' },
  { tool: 'grok', recording: 'acp/recordings/grok-1.0.106/compact', what: 'a compacted conversation', said: 'Reply with exactly: one', answered: 'one' },
  { tool: 'antigravity', recording: 'antigravity/recordings/antigravity-1.5.2/history', what: 'a plain conversation (no recording of a compacted one)', said: 'Reply with exactly: noted', answered: 'noted' },
]
const TOOLS: ToolName[] = FROM.map((f) => f.tool)

const dirOf = projectDirs()
let adapters: Map<ToolName, FakeAdapter>
let mgr: TestHost
let store: Store
let start: (tool: ToolName) => Promise<SessionInfo>

beforeEach(async () => {
  vi.stubEnv('CC_DATA_DIR', dirOf('cc-every-agent-data-'))
  store = new Store()
  adapters = new Map(TOOLS.map((tool) => [tool, Object.assign(new FakeAdapter(), { tool })]))
  mgr = testHost(store, adapters, () => {})
  wireHostMail(mgr, store)
  const p = await trustedProject(mgr, dirOf('cc-every-agent-'))
  start = (tool) => mgr.starts.createSession({ projectId: p.id, cwd: p.path, tool })
})
afterEach(() => vi.unstubAllEnvs())

describe('a handoff carries the same from every agent (#3387)', () => {
  it.each(FROM)('from $tool, $what: the note has what was said from the first message on', async ({ tool, recording, said, answered }) => {
    const s = await start(tool)
    const events = EVENTS_OF[tool](receivedFrames(recording))
    store.messages.appendMessages([{ sessionId: s.id, seq: s.lastSeq + 1, role: 'user', kind: 'text', payload: { text: said }, ts: 1 }])
    mgr.table.writeSession(mgr.table.sessionOf(s.id), { lastSeq: s.lastSeq + 1 })
    for (const e of events) adapters.get(tool)!.last!.emitEvent({ ...e, sessionId: s.id })

    const { text } = await mgr.handoffs.handoffNotes.exportHandoffRecord(s.id, 'claude')
    const record = text.slice(text.indexOf('── verbatim from here ──'))
    expect(record).toContain(`[user] ${said}\n`)
    expect(record).toContain(`[assistant] ${answered}`)
  })

  it.each(TOOLS)('to %s: the first message names the note, and nothing else sets the session apart from a new one', async (tool) => {
    const adapter = adapters.get(tool)!
    const original = await start(tool)
    const plain = adapter.lastOpts!
    const heir = await mgr.handoffs.handoffFlow.forWindow(original.id, { tool, deleteOld: false }, false)

    const note = /on disk, outside the project folder: `([^`]+)`/.exec(adapter.handleOf(heir.id)!.sent[0]!)![1]!
    expect(realOs().files.readFileSync(note, 'utf8')).toContain('# Handoff')
    expect(Object.keys(adapter.lastOpts!).sort()).toEqual(Object.keys(plain).sort())
  })

  it.each(TOOLS.flatMap((from) => TOOLS.map((to) => [from, to] as const)))('%s to %s is said in the header', async (from, to) => {
    const s = await start(from)
    const { text } = await mgr.handoffs.handoffNotes.exportHandoffRecord(s.id, to)
    expect(text.split('\n')[0]).toBe(`# Handoff · ${JSON.stringify(s.name)} · ${from} → ${to}`)
  })
})
