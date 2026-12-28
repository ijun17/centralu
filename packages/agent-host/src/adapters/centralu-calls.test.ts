import { describe, expect, it } from 'vitest'
import { centraluCallOf, mcpNameParts, toolCallLine, type NormalizedEvent, type ToolSummary } from '@cc/protocol'
import { toolSummary } from './claude/normalize.js'
import { ClaudeStreamNormalizer } from './claude/normalize.js'
import { normalizeNotification } from './codex/normalize.js'
import { AcpNormalizer } from './acp/normalize.js'
import { readToolCall, type AcpToolShape } from './acp/profile.js'
import { SessionUpdate } from './acp/wire.js'
import { agyMcpCall, readAgyCall } from './antigravity/shape.js'
import type { SessionApps } from './contract/session-apps.js'
import { of, recordingAt } from './frames/replay.test-helpers.js'
import { grokMcpCall, readGrokCall } from './grok/shape.js'
import { openCodeMcpCall, readOpenCodeCall } from './opencode/tool-call.js'
import { followCentraluCalls, keepAttachedAppMarks } from './tool-titles.js'

const codex = (server: string, tool: string, args: unknown): ToolSummary =>
  (normalizeNotification('s', { method: 'item/started', params: { item: { type: 'mcpToolCall', id: 'm', server, tool, status: 'inProgress', arguments: args } } })[0] as { summary: ToolSummary }).summary

type Frame = Record<string, unknown>
type Reader = { recording: string; own: string[]; events(frames: readonly Frame[]): NormalizedEvent[] }

const acp = (recording: string, own: string[], shape: AcpToolShape): Reader => ({
  recording,
  own,
  events: (frames) => {
    const n = new AcpNormalizer('s', shape.mcpCallOf)
    return frames.flatMap((f) => {
      const u = SessionUpdate.safeParse((f.params as { update?: unknown } | undefined)?.update)
      return u.success ? n.update(u.data.sessionUpdate === 'tool_call' || u.data.sessionUpdate === 'tool_call_update' ? readToolCall(shape, u.data) : u.data) : []
    })
  },
})

const READERS = {
  claude: {
    recording: './claude/recordings/claude-code-2.1.296/centralu-mail.jsonl',
    own: ['mail {"action":"inbox"}', 'mail {"action":"send","to":"Docs worker","text":"use LICENSE"}'],
    events: (frames) => {
      const n = new ClaudeStreamNormalizer('s')
      return frames.flatMap((f) => n.push(f as never))
    },
  },
  codex: { recording: './codex/recordings/codex-0.160.0/centralu-mail.jsonl', own: ['read_session {"project":"","tools":"titles"}', 'mail {"action":"send","to":"00000008-0000-4000-8000-000000000007","subject":"hello","text":"ping"}', 'mail {"action":"inbox"}'], events: (frames) => frames.flatMap((f) => (typeof f.method === 'string' ? normalizeNotification('s', { method: f.method, params: f.params }) : [])) },
  opencode: acp('./acp/recordings/opencode-1.19.6/centralu-miniapp.jsonl', ['mail {"action":"find"}', 'sessions {"action":"find","args":{"words":"Docs"}}', 'forecast {"action":"call","args":{"miniapp":"weather","tool":"forecast","input":{"city":"Paris"}}}', 'tides {"action":"call","args":{"miniapp":"weather","tool":"tides","input":{"city":"Paris"}}}'], { readCall: readOpenCodeCall, mcpCallOf: openCodeMcpCall }),
  grok: acp('./acp/recordings/grok-1.0.106/centralu-mail.jsonl', ['mail {"action":"read"}', 'sessions {"action":"find","args":{"words":"Docs worker"}}', 'mail {"action":"send","args":{"to":"5e550000","text":"use LICENSE","needsReply":false}}'], { readCall: readGrokCall, mcpCallOf: grokMcpCall }),
  antigravity: acp('./antigravity/recordings/antigravity-1.5.2/centralu-mail.jsonl', ['mail {"action":"inbox"}', 'mail {"action":"send","text":"use LICENSE","to":"Docs worker"}'], { readCall: readAgyCall, mcpCallOf: agyMcpCall }),
} satisfies Record<string, Reader>

const recorded = (r: Reader): Frame[] => recordingAt(new URL(r.recording, import.meta.url)).frames.flatMap((f) => (f.dir === 'in' && f.msg ? [f.msg] : []))

function rewritten(r: Reader, server: string, tool: string, args: unknown): Frame[] {
  const events = r.events(recorded(r))
  const own = of(events, 'tool_call').find((c) => c.summary.centralu)!
  const change = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(change)
    if (typeof v === 'string') return v.replace(new RegExp(`^(mcp__)?centralu(_+)${own.summary.centralu!.tool}$`), (_all, prefix = '', gap: string) => `${prefix}${server}${gap}${tool}`)
    if (!v || typeof v !== 'object') return v
    if (JSON.stringify(v) === JSON.stringify(own.input)) return args
    const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, change(x)]))
    return o.server === 'centralu' ? { ...o, server, tool } : o
  }
  return recorded(r).filter((f) => JSON.stringify(f).includes(own.callId)).map((f) => change(f) as Frame)
}

const summaryIn = (r: Reader) => (server: string, tool: string, args: Record<string, unknown>): ToolSummary => of(r.events(rewritten(r, server, tool, args)), 'tool_call')[0]!.summary

const CHILD = '0f8fad5b-d9cb-469f-a165-70867728950e'

describe.each([
  ['claude', (server: string, tool: string, args: Record<string, unknown>) => toolSummary(`mcp__${server}__${tool}`, args)],
  ['codex', codex],
  ['opencode', summaryIn(READERS.opencode)],
  ['grok', summaryIn(READERS.grok)],
  ['antigravity', summaryIn(READERS.antigravity)],
] as const)('%s marks a call to Centralu\'s own servers (#730)', (name, summary) => {
  it('sessions create_sub: what it did, and the job with the tool and difficulty asked for', () => {
    const s = summary('centralu', 'sessions', { action: 'create_sub', args: { task: 'write the parser\nthen test it', tool: 'codex', difficulty: 'heavy' } })
    expect(s.centralu).toEqual({ tool: 'sessions', label: 'Started a session' })
    expect(s.title).toBe('write the parser … (codex, heavy)')
    expect(summary('centralu', 'sessions', { action: 'create_sub', args: JSON.stringify({ task: 'write the parser' }) }).title).toBe('write the parser')
  })

  it('sessions create: a start, titled by its job', () => {
    expect(summary('centralu', 'sessions', { action: 'create', args: { task: 'write the parser', project: 'shop' } })).toMatchObject({ centralu: { tool: 'sessions', label: 'Started a session' }, title: 'write the parser' })
  })

  it('sessions stop, archive and read: the action in words, the session it names by id apart; a name has no chip', () => {
    const s = summary('centralu', 'sessions', { action: 'archive', args: { sessionId: '9b3e10f2' } })
    expect(s.centralu).toEqual({ tool: 'sessions', label: 'Archived a session', sessionId: '9b3e10f2' })
    expect(s.title).toBe('Archived a session')
    expect(summary('centralu', 'sessions', { action: 'stop', args: { sessionId: CHILD } }).centralu).toEqual({ tool: 'sessions', label: 'Stopped a session', sessionId: CHILD })
    expect(summary('centralu', 'sessions', { action: 'read', args: { sessionId: 'docs worker' } }).centralu).toEqual({ tool: 'sessions', label: 'Read a session' })
    expect(summary('centralu', 'sessions', { action: 'find', args: { words: 'release notes' } })).toMatchObject({ title: 'release notes', centralu: { label: 'Looked for sessions' } })
  })

  it('mail send: "Sent mail", the first line, and the session it names by id apart', () => {
    const s = summary('centralu', 'mail', { action: 'send', args: { to: CHILD, text: 'and the linter\nthen push' } })
    expect(s.centralu).toEqual({ tool: 'mail', label: 'Sent mail', sessionId: CHILD })
    expect(s.title).toBe('and the linter …')
    expect(summary('centralu', 'mail', { action: 'send', args: { to: `mac.${CHILD}`, text: 'Lint' } })).toMatchObject({ title: 'Lint', centralu: { sessionId: `mac.${CHILD}` } })
    for (const to of ['person', 'parent', 'reviewer'])
      expect(summary('centralu', 'mail', { action: 'send', args: { to, text: 'done?' } })).toMatchObject({ title: 'done?', centralu: { tool: 'mail', label: 'Sent mail' } })
    expect(summary('centralu', 'mail', { action: 'send', args: { to: 'parent', text: 'done?' } }).centralu?.sessionId).toBeUndefined()
  })

  it('mail reply says "Replied" with no chip; read and handled say what they did; help is the tool by its name', () => {
    expect(summary('centralu', 'mail', { action: 'reply', args: { thread: 't1', text: 'yes' } })).toMatchObject({ title: 'yes', centralu: { tool: 'mail', label: 'Replied' } })
    expect(summary('centralu', 'mail', { action: 'reply', args: { thread: 't1', text: 'yes' } }).centralu?.sessionId).toBeUndefined()
    expect(summary('centralu', 'mail', { action: 'read' }).centralu).toEqual({ tool: 'mail', label: 'Read mail' })
    expect(summary('centralu', 'mail', { action: 'handled', args: { thread: 't1' } }).centralu).toEqual({ tool: 'mail', label: 'Marked mail handled' })
    expect(summary('centralu', 'mail', { action: 'help' }).centralu).toEqual({ tool: 'mail' })
  })

  it("a mini app's call through `miniapp` names the mini app and its tool, titled by its input; an app- server's or another server's tool is not marked", () => {
    const call = summary('centralu', 'miniapp', { action: 'call', args: { miniapp: 'board', tool: 'list_items', input: { status: 'open' } } })
    expect(call.centralu).toEqual({ tool: 'list_items', app: 'board' })
    expect(call.title).toBe('{"status":"open"}')
    const text = 'long '.repeat(100)
    expect(summary('centralu', 'miniapp', { action: 'call', args: { miniapp: 'board', tool: 'add', input: { text } } }).title).toBe(JSON.stringify({ text }))
    expect(summary('centralu', 'miniapp', { action: 'call', args: {} }).centralu).toEqual({ tool: 'miniapp', label: 'Called a mini app' })
    expect(summary('centralu', 'miniapp', { action: 'find' })).toMatchObject({ centralu: { tool: 'miniapp', label: 'Looked for mini apps' }, title: 'Looked for mini apps' })
    expect(summary('centralu', 'miniapp', { action: 'find', args: { miniapp: 'board' } })).toMatchObject({ centralu: { tool: 'miniapp', label: 'Looked for mini apps' }, title: 'board' })
    expect(summary('app-board', 'list_items', {}).centralu).toBeUndefined()
  })

  it('reads a call recorded under the old name `app` as the same call', () => {
    for (const input of [{ action: 'call', args: { app: 'board', tool: 'list_items' } }, { action: 'find', args: { app: 'board' } }, { action: 'check', args: { app: 'board' } }, { action: 'guide' }]) {
      const args = input.args && Object.fromEntries(Object.entries(input.args).map(([k, v]) => [k === 'app' ? 'miniapp' : k, v]))
      const old = summary('centralu', 'app', input)
      const now = summary('centralu', 'miniapp', { ...input, ...(args ? { args } : {}) })
      expect(old.centralu, input.action).toEqual(now.centralu)
    }
    expect(summary('centralu', 'app', { action: 'find', args: { app: 'board' } }).title).toBe('board')
    expect(summary('centralu', 'centralu', { action: 'restart_miniapp', args: { miniapp: 'board' } }).centralu).toEqual({ tool: 'restart_miniapp', label: 'Restarted a mini app' })
    expect(summary('centralu', 'centralu', { action: 'restart_app', args: { app: 'board' } }).centralu).toEqual({ tool: 'restart_miniapp', label: 'Restarted a mini app' })
  })

  it("does not mark another server's tool", () => {
    const other = summary('other', 'sessions', { action: 'start', args: { task: 'x' } })
    expect(other.centralu).toBeUndefined()
    expect(other.title).not.toBe('x')
  })

  it.skipIf(name === 'opencode')('a call of a tool before #2633 is still marked, by its name alone', () => {
    expect(summary('centralu', 'start_agent', { task: 'write the parser' }).centralu).toEqual({ tool: 'start_agent' })
    expect(summary('centralu', 'agent_session', { sessionId: 'c1', action: 'delete' }).centralu).toEqual({ tool: 'agent_session', sessionId: 'c1' })
  })
})

it("every agent's recorded calls to Centralu are marked, and their input is what the agent handed the tool", () => {
  const marked = (r: Reader) => of(r.events(recorded(r)), 'tool_call').flatMap((c) => (c.summary.centralu ? [`${c.summary.centralu.tool} ${JSON.stringify(c.input)}`] : []))
  expect(Object.values(READERS).map(marked)).toEqual(Object.values(READERS).map((r) => r.own))
})

describe.each(Object.entries(READERS) as [string, Reader][])("%s's own frames", (_name, reader) => {
  const call = { action: 'call', args: { miniapp: 'board', tool: 'add', input: { text: 'x' } } }

  it("a mini app's call is noted with its id, so its screen opens at that row, and let go when it ends", () => {
    const { apps, heard } = noting()
    const passed: NormalizedEvent[] = []
    const sink = followCentraluCalls((e) => passed.push(e), apps)
    const events = reader.events(rewritten(reader, 'centralu', 'miniapp', call))
    events.forEach(sink)
    const row = of(passed, 'tool_call')[0]!
    expect(row.summary.centralu).toEqual({ tool: 'add', app: 'board' })
    expect(heard).toEqual([`noted ${row.callId} board add {"text":"x"}`, `ended ${row.callId}`])
  })

  it('a call to another server is not noted, whatever its arguments say', () => {
    const { apps, heard } = noting()
    reader.events(rewritten(reader, 'other', 'miniapp', call)).filter((e) => e.type === 'tool_call').forEach(followCentraluCalls(() => {}, apps))
    expect(heard).toEqual([])
  })
})

function noting(): { apps: SessionApps; heard: string[] } {
  const heard: string[] = []
  const apps: SessionApps = {
    current: () => [{ name: 'board', server: 'app-board', appId: 'board', tools: [] }],
    noteCall: (id, app, tool, args) => heard.push(`noted ${id} ${app} ${tool} ${JSON.stringify(args)}`),
    callEnded: (id) => heard.push(`ended ${id ?? 'all'}`),
    cancelAll: () => {},
    close: () => {},
  }
  return { apps, heard }
}

describe('reading a mark (#730)', () => {
  it("reads an older host's Claude name with no mark, and nothing else", () => {
    expect(centraluCallOf({ tool: 'mcp__centralu__read_session' })).toEqual({ tool: 'read_session' })
    expect(centraluCallOf({ tool: 'mcp__app-board__list_items' })).toEqual({ tool: 'list_items', app: 'board' })
    expect(centraluCallOf({ tool: 'mcp__claude_ai_Notion__notion-search' })).toBeNull()
    expect(centraluCallOf({ tool: 'start_agent' })).toBeNull()
    expect(mcpNameParts('mcp__claude_ai_Notion__notion-search')).toEqual({ server: 'claude_ai_Notion', tool: 'notion-search' })
  })

  it("a session's preview says what a Centralu call did; an ordinary call's stays its title", () => {
    expect(toolCallLine(toolSummary('mcp__centralu__sessions', { action: 'start', args: { task: 'write the parser' } }))).toBe('Started a session: write the parser')
    expect(toolCallLine(toolSummary('mcp__centralu__mail', { action: 'read' }))).toBe('Read mail')
    expect(toolCallLine(toolSummary('Bash', { command: 'ls' }))).toBe('ls')
    expect(toolCallLine(toolSummary('mcp__centralu__find_apps', {}))).toBe('Find mini apps')
    expect(toolCallLine(toolSummary('mcp__centralu__miniapp', { action: 'help' }))).toBe('Mini app')
  })
})

describe('review follow-ups (#730)', () => {
  it('a blank argument leaves the title to the words, never empty', () => {
    expect(toolSummary('mcp__centralu__sessions', { action: 'find', args: { words: '  ' } }).title).toBe('Looked for sessions')
    expect(codex('centralu', 'sessions', { action: 'start', args: { task: '' } }).title).toBe('Started a session')
  })

  it("keeps an app's mark only for an app the session has; a call naming another is the refused call it is", () => {
    const call = { type: 'tool_call' as const, sessionId: 's', callId: 'c', summary: toolSummary('mcp__centralu__app', { action: 'call', args: { app: 'notes', tool: 'add', input: { text: 'x' } } }) }
    expect(call.summary.centralu).toEqual({ tool: 'add', app: 'notes' })
    expect(keepAttachedAppMarks(call, () => ['app-notes'])).toBe(call)
    const stray = keepAttachedAppMarks(call, () => ['app-board'])
    const { centralu: _mark, ...unmarked } = call.summary
    expect(stray.type === 'tool_call' && stray.summary).toEqual(unmarked)
    const step = { type: 'subagent_event' as const, sessionId: 's', parentCallId: 'p', step: call }
    const strayStep = keepAttachedAppMarks(step, () => [])
    expect(strayStep.type === 'subagent_event' && strayStep.step.type === 'tool_call' && strayStep.step.summary.centralu).toBeUndefined()
    const own = { ...call, summary: toolSummary('mcp__centralu__sessions', { action: 'start', args: { task: 'x' } }) }
    expect(keepAttachedAppMarks(own, () => [])).toBe(own)
  })
})
