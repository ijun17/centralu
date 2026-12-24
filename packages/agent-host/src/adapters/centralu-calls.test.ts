import { describe, expect, it } from 'vitest'
import { centraluCallOf, mcpNameParts, toolCallLine, type ToolSummary } from '@cc/protocol'
import { toolSummary } from './claude/normalize.js'
import { normalizeNotification } from './codex/normalize.js'
import { keepAttachedAppMarks } from './tool-titles.js'

const codex = (server: string, tool: string, args: unknown): ToolSummary =>
  (normalizeNotification('s', { method: 'item/started', params: { item: { type: 'mcpToolCall', id: 'm', server, tool, status: 'inProgress', arguments: args } } })[0] as { summary: ToolSummary }).summary

const CHILD = '0f8fad5b-d9cb-469f-a165-70867728950e'

describe.each([
  ['claude', (server: string, tool: string, args: Record<string, unknown>) => toolSummary(`mcp__${server}__${tool}`, args)],
  ['codex', codex],
] as const)('%s marks a call to Centralu\'s own servers (#730)', (_name, summary) => {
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

  it('a call of a tool before #2633 is still marked, by its name alone', () => {
    expect(summary('centralu', 'start_agent', { task: 'write the parser' }).centralu).toEqual({ tool: 'start_agent' })
    expect(summary('centralu', 'agent_session', { sessionId: 'c1', action: 'delete' }).centralu).toEqual({ tool: 'agent_session', sessionId: 'c1' })
  })
})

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
