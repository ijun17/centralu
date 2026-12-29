import { describe, expect, it, vi } from 'vitest'
import type Database from 'better-sqlite3'
import { sessionLiveDefaults, type SessionInfo } from '@cc/protocol'
import { Store } from './store.js'

const dbOf = (s: Store) => (s as unknown as { db: Database.Database }).db

function session(id: string, over: Partial<SessionInfo> = {}): SessionInfo {
  return {
    id, projectId: 'p1', kind: 'worker', tool: 'claude', externalId: null, name: id, autoNamed: false, state: 'idle',
    lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null,
    verbosity: null, serviceTier: null, importedFrom: null, worktree: null,
    parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(), ...over,
  }
}

function seeded(): Store {
  const s = new Store()
  s.projects.addProject({ id: 'p1', path: '/tmp/p1', name: 'p1' })
  s.sessions.upsertSession(session('s1'))
  return s
}

describe('a stored row that is not JSON fails only itself (#850)', () => {
  it('a conversation page still reads every row, the bad one with an empty payload', () => {
    const s = seeded()
    s.messages.appendMessages([
      { sessionId: 's1', seq: 1, role: 'user', kind: 'text', payload: { text: 'one' }, ts: 1 },
      { sessionId: 's1', seq: 2, role: 'assistant', kind: 'text', payload: { text: 'two' }, ts: 2 },
      { sessionId: 's1', seq: 3, role: 'system', kind: 'tool_call', payload: { callId: 'c', summary: { tool: 'Bash', title: 't' }, input: {} }, ts: 3 },
      { sessionId: 's1', seq: 4, role: 'assistant', kind: 'text', payload: { text: 'four' }, ts: 4 },
    ])
    dbOf(s).prepare(`UPDATE messages SET payload = '{"text": "tw' WHERE session_id = 's1' AND seq = 2`).run()
    dbOf(s).prepare(`UPDATE messages SET payload = 'not json' WHERE session_id = 's1' AND seq = 3`).run()

    const page = s.messages.loadMessages('s1', 10)
    expect(page.map((m) => m.seq)).toEqual([1, 2, 3, 4])
    expect(page.map((m) => m.payload)).toEqual([{ text: 'one' }, {}, {}, { text: 'four' }])
    expect(s.messages.loadMessagesFrom('s1', 1).map((m) => m.payload)).toEqual([{}, {}, { text: 'four' }])

    s.messages.appendMessages([
      { sessionId: 's1', seq: 5, role: 'system', kind: 'tool_call', payload: { name: 'shell' }, ts: 5 },
      { sessionId: 's1', seq: 6, role: 'system', kind: 'tool_call', payload: { callId: 'open' }, ts: 6 },
      { sessionId: 's1', seq: 7, role: 'system', kind: 'tool_result', payload: { ok: true }, ts: 7 },
      { sessionId: 's1', seq: 8, role: 'system', kind: 'tool_result', payload: {}, ts: 8 },
    ])
    dbOf(s).prepare(`UPDATE messages SET payload = 'not json' WHERE session_id = 's1' AND seq = 8`).run()
    expect(s.messages.openCalls('s1')).toEqual(['open'])
  })

  it('a subagent step that is not JSON reads as an empty payload', () => {
    const s = seeded()
    s.messages.appendSubagentMessage('s1', 'call-1', { role: 'assistant', kind: 'text', payload: { text: 'a' }, ts: 1 })
    s.messages.appendSubagentMessage('s1', 'call-1', { role: 'assistant', kind: 'text', payload: { text: 'b' }, ts: 2 })
    dbOf(s).prepare(`UPDATE subagent_messages SET payload = '{' WHERE seq = 1`).run()
    expect(s.messages.loadSubagentMessages('s1', 'call-1').map((m) => m.payload)).toEqual([{}, { text: 'b' }])
  })

  it('the session list keeps every session when one scope list is not JSON', () => {
    const s = seeded()
    s.sessions.upsertSession(session('c1', { kind: 'coordinator', scopeSessionIds: ['s1'] }))
    dbOf(s).prepare(`UPDATE sessions SET scope_session_ids = '["s1"' WHERE id = 'c1'`).run()
    const listed = s.sessions.listSessions()
    expect(listed.map((x) => x.id).sort()).toEqual(['c1', 's1'])
    expect(listed.find((x) => x.id === 'c1')).toMatchObject({ kind: 'coordinator', scopeSessionIds: [] })
  })

  it("a linked machine's mirrored list skips the one header that is not JSON", () => {
    const s = seeded()
    s.machines.addLinkedMachine({ id: 'm1', name: 'm', sshTarget: 'h', remote: { shell: 'posix' }, addedAt: 1, acceptedVersions: null })
    s.machines.replaceMachineHeaders('m1', 'session', [{ id: 'a' }, { id: 'b' }, { id: 'c' }])
    dbOf(s).prepare(`UPDATE machine_headers SET info = '{"id":' WHERE item_id = 'b'`).run()
    expect(s.machines.machineHeaders('m1', 'session')).toEqual([{ id: 'a' }, { id: 'c' }])
    expect(() => s.machines.patchMachineSession('m1', 'b', { state: 'idle' })).not.toThrow()
    s.machines.patchMachineSession('m1', 'a', { state: 'idle' })
    expect(s.machines.machineHeaders('m1', 'session')).toEqual([{ id: 'a', state: 'idle' }, { id: 'c' }])
  })

  it('the session archive keeps listing when a record is JSON but not an object', async () => {
    const s = seeded()
    s.sessions.upsertSession(session('s2'))
    const keep = { projectId: 'p1', projectName: 'p1', projectPath: '/tmp/p1', removeExternal: false, removeWorktree: false }
    await s.trash.trashSession('s1', keep)
    await s.trash.trashSession('s2', keep)
    dbOf(s).prepare(`UPDATE sessions SET trash = 'null' WHERE id = 's1'`).run()
    const listed = await s.trash.listTrash()
    expect(listed.map((t) => t.id).sort()).toEqual(['s1', 's2'])
    expect(listed.find((t) => t.id === 's1')?.record).toMatchObject({ removeExternal: false, removeWorktree: false })
  })
})

describe('a value a newer build wrote that this build cannot read (#384)', () => {
  it('a high-water mark for linked machines that is not a number still adds the machine, past every slot in use, and says so', () => {
    const s = seeded()
    s.machines.addLinkedMachine({ id: 'm1', name: 'm1', sshTarget: 'h1', remote: { shell: 'posix' }, addedAt: 1, acceptedVersions: null })
    s.machines.addLinkedMachine({ id: 'm2', name: 'm2', sshTarget: 'h2', remote: { shell: 'posix' }, addedAt: 2, acceptedVersions: null })
    s.settings.setAppSetting('links.slotHighWater', 'many')
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})

    const m3 = s.machines.addLinkedMachine({ id: 'm3', name: 'm3', sshTarget: 'h3', remote: { shell: 'posix' }, addedAt: 3, acceptedVersions: null })
    expect(m3.slot).toBe(3)
    expect(s.settings.appSetting('links.slotHighWater')).toBe('3')
    expect(said.mock.calls.map((c) => String(c[0])).join(' | ')).toMatch(/app_settings\.links\.slotHighWater .*"many"/)
    said.mockRestore()
  })

  it.each([
    ['not JSON', '{"view":"grid","foldedProjects":['],
    ['JSON but not an object', '["grid"]'],
  ])('a workspace snapshot that is %s reads as none, and is named on stderr', (_label, text) => {
    const s = seeded()
    s.settings.saveWorkspace({ view: 'grid' })
    dbOf(s).prepare(`UPDATE workspace SET layout = ? WHERE id = 1`).run(text)
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(s.settings.loadWorkspace()).toBeNull()
    expect(said.mock.calls.map((c) => String(c[0])).join(' | ')).toContain(`the workspace snapshot (workspace row 1) is not a JSON object: ${JSON.stringify(text)}`)
    said.mockRestore()
  })

  it.each([
    ['not a list', '{"name":"/x"}', null],
    ['no element a command', '["/x", 3]', null],
    ['one command among others', '[{"name":"/ok"}, {"name":7}, "/x"]', [{ name: '/ok', description: '', argumentHint: '' }]],
  ])('a cached command list that is %s reads as the commands in it, or as no cache', (_name, stored, read) => {
    const s = seeded()
    dbOf(s).prepare(`INSERT INTO command_cache (tool, cwd, commands, updated_at) VALUES ('claude', '/p', ?, 1)`).run(stored)
    expect(s.settings.loadCommands('claude', '/p')).toEqual(read)
  })

  it("a pick for one tool keeps what a newer build stored for it and for the other tools", () => {
    const s = seeded()
    const newer = { claude: { model: 'opus', effort: 'high', verbosity: 'low' }, codex: { model: 'gpt-5', tier: 'fast' }, laterTool: { model: 'm' } }
    dbOf(s).prepare(`UPDATE projects SET default_models = ? WHERE id = 'p1'`).run(JSON.stringify(newer))
    s.projects.setProjectToolDefaults('p1', 'claude', { model: 'sonnet', effort: null })
    const row = dbOf(s).prepare(`SELECT default_models FROM projects WHERE id = 'p1'`).get() as { default_models: string }
    expect(JSON.parse(row.default_models)).toEqual({ ...newer, claude: { model: 'sonnet', effort: null, verbosity: 'low' } })
    expect(s.projects.projectToolDefaults('p1').claude).toEqual({ model: 'sonnet', effort: null })
  })

  it('remembered tool defaults that are not JSON read as none, and are named on stderr when a pick replaces them', () => {
    const s = seeded()
    dbOf(s).prepare(`UPDATE projects SET default_models = '{"claude":{"model":"opus"' WHERE id = 'p1'`).run()
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(s.projects.projectToolDefaults('p1')).toEqual({})
    s.projects.setProjectToolDefaults('p1', 'codex', { model: 'gpt-5', effort: null })
    expect(s.projects.projectToolDefaults('p1')).toEqual({ codex: { model: 'gpt-5', effort: null } })
    expect(said.mock.calls.map((c) => String(c[0])).join(' | ')).toContain('projects.default_models of p1')
    said.mockRestore()
  })

  it('an interruption with a reason this build does not know reads as interrupted, and one that does not read as none', () => {
    const s = seeded()
    s.sessions.upsertSession(session('s2'))
    dbOf(s).prepare(`UPDATE sessions SET interruption = ? WHERE id = 's1'`).run(JSON.stringify({ reason: 'power-cut', at: 5, laterField: 1 }))
    dbOf(s).prepare(`UPDATE sessions SET interruption = '{"reason":"net' WHERE id = 's2'`).run()
    const byId = Object.fromEntries(s.sessions.listSessions().map((x) => [x.id, x.interruption]))
    expect(byId).toEqual({ s1: { reason: 'interrupted', at: 5 }, s2: null })
  })
})
