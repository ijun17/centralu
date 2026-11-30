import { describe, expect, it } from 'vitest'
import { runTool } from './runner.js'
import { shortId } from './session-ref.js'
import { ARCHIVED, ASSISTANT, CHILD, OTHER, PARENT, SIBLING, contextFor, ops, world, type Calls } from './tools.test-helpers.js'

/**
 * The sessions tool's permissions come from the role table (docs/agent-host/tool-profiles.md "Roles"): the Assistant reads
 * every session and stops or archives any; any other session reads every one but the Assistant's conversation, and stops
 * or archives only the sessions it started. Each refusal is checked to have run nothing.
 */

const readOk = async () => ({ ok: true as const, lines: ['{"role":"assistant","text":"done"}'], state: 'idle' })
const listed = (ids: string[]) => async () => ids.map((id) => ({ sessionId: id, name: id === ASSISTANT ? 'Assistant' : 'fix tests', project: 'p1', state: 'idle', tool: 'claude', preview: '' }))
const run = (from: string, input: Record<string, unknown>, given: Parameters<typeof ops>[0] = {}) => {
  const calls: Calls = []
  const w = world()
  return runTool(contextFor(from, w, ops(given, calls)), 'sessions', input).then((r) => ({ ...r, calls }))
}

describe('sessions stop and archive', () => {
  it('refuses a child stopping its parent’s other child, and stops nothing', async () => {
    const r = await run(CHILD, { action: 'stop', args: { id: shortId(SIBLING) } })
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/^Not stopped: "docs" \(c3000000\) was not started by you/)
    expect(r.calls).toEqual([])
  })

  it('lets a parent stop its own child, through its own child path', async () => {
    const r = await run(PARENT, { action: 'stop', args: { id: shortId(CHILD) } }, { agentSession: async () => ({ ok: true, state: 'stopped', sessionId: CHILD, sessionName: 'fix tests', tool: 'claude' }) })
    expect(r.isError).toBeFalsy()
    expect(r.calls).toEqual([{ name: 'agentSession', args: [{ sessionId: CHILD, action: 'stop' }, undefined] }])
  })

  it('lets the Assistant archive a session it did not start', async () => {
    const r = await run(ASSISTANT, { action: 'archive', args: { id: shortId(OTHER) } }, { trash: async () => ({ ok: true, text: 'Moved it to the session archive.' }) })
    expect(r.isError).toBeFalsy()
    expect(r.calls.map((c) => c.name)).toEqual(['trash'])
  })

  it('runs nothing for a name where an id goes, and lists the sessions of that name', async () => {
    const r = await run(ASSISTANT, { action: 'stop', args: { id: 'fix tests' } })
    expect(r.isError).toBe(true)
    expect(r.text).toContain('(c2000000)')
    expect(r.text).toContain('(d4000000)')
    expect(r.calls).toEqual([])
  })
})

describe('sessions read and find', () => {
  it('reads an archived session, saying who took over', async () => {
    const r = await run(PARENT, { action: 'read', args: { id: shortId(ARCHIVED) } }, { readSession: readOk })
    expect(r.text).toContain('archived, handed off to "release notes" (f6000000)')
    expect(r.calls[0]?.args[0]).toBe(ARCHIVED)
  })

  it('hides the Assistant’s conversation from a session’s read, find and search', async () => {
    const read = await run(PARENT, { action: 'read', args: { id: shortId(ASSISTANT) } }, { readSession: readOk })
    expect(read.isError).toBe(true)
    expect(read.calls).toEqual([])
    const hit = { sessionId: ASSISTANT, session: 'Assistant', seq: 4, snippet: 'what the person told the Assistant' }
    const found = await run(PARENT, { action: 'find', args: { words: 'person' } }, { listSessions: listed([ASSISTANT, CHILD]), recall: async () => ({ hits: [hit] }) })
    expect(found.text).not.toContain('Assistant')
    expect(found.text).not.toContain('a0000000')
  })

  it('shows the Assistant every session, its own conversation’s hits included', async () => {
    const hit = { sessionId: CHILD, session: 'fix tests', seq: 4, snippet: 'flaky test' }
    const found = await run(ASSISTANT, { action: 'find', args: { words: 'flaky' } }, { listSessions: listed([CHILD]), recall: async () => ({ hits: [hit] }) })
    expect(found.text).toContain('"fix tests" (c2000000) at 4')
    expect(found.text).toContain('sessions(action="read", args={id: "c2000000", around: 4})')
  })
})

describe('sessions start', () => {
  it('never waits: it starts and says the report comes by mail', async () => {
    const r = await run(PARENT, { action: 'start', args: '{"task":"Summarize README.md"}' }, {
      startAgent: async () => ({ ok: true, state: 'working', reported: true, sessionId: CHILD, sessionName: 'summary', tool: 'claude' }),
    })
    expect(r.text).toContain('Started "summary" (c2000000). Its report comes to you by mail')
    expect(r.calls[0]?.args[0]).toMatchObject({ task: 'Summarize README.md', wait: false })
  })

  it('asks the person when a session starts one in another project, and not in its own or for the Assistant', async () => {
    const given = { projectId: async () => ({ ok: true as const, id: 'p2' }), startIn: async () => ({ ok: false as const, error: 'the person refused' }) }
    const r = await run(PARENT, { action: 'start', args: { task: 'Check the API', project: 'p2' } }, given)
    expect(r.text).toBe('Not started: the person refused')
    expect(r.calls[1]?.args[0]).toMatchObject({ projectId: 'p2', task: 'Check the API', consent: true })
    const assistant = await run(ASSISTANT, { action: 'start', args: { task: 'Check the API', project: 'p2' } }, given)
    expect(assistant.calls[1]?.args[0]).toMatchObject({ consent: false })
  })
})
