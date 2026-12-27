import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { SessionInfo } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { testHost, type TestHost } from '../test-host.js'
import { createRpcHandler } from '../rpc.js'
import { FakeAdapter, managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'
import { SESSION_TEXTS } from './session-texts.test-helpers.js'
import { canSymlink, itSymlink, linkDir } from '../link.test-helpers.js'
import { assistantHome, dataRoot } from '../data-dir.js'
import { ASSISTANT_NOTE_SEAT } from './session-facts.js'

let store: Store
let adapter: FakeAdapter
let codexAdapter: FakeAdapter
let mgr: TestHost
let rpc: ReturnType<typeof createRpcHandler>

beforeEach(() => {
  ;({ store, adapter, codexAdapter, mgr, rpc } = managerWorld())
})

const addProject = () => trustedProject(rpc, tmpdir())

describe('the dead-agent handoff record (#78)', () => {
  it('falls back to the raw text with no summary; with one, the summary replaces everything before the pivot', async () => {
    const p = await addProject()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'codex' })) as SessionInfo
    store.messages.appendMessages([
      { sessionId: s.id, seq: 101, role: 'user', kind: 'text', payload: { text: 'Old question' }, ts: 1 },
      { sessionId: s.id, seq: 102, role: 'system', kind: 'marker', payload: { type: 'compaction', failed: false }, ts: 2 },
      { sessionId: s.id, seq: 103, role: 'user', kind: 'text', payload: { text: 'Question after compaction' }, ts: 3 },
      { sessionId: s.id, seq: 104, role: 'system', kind: 'tool_call', payload: { callId: 'c', summary: { tool: 'Bash', title: 'ls' } }, ts: 4 },
    ])

    let out = await mgr.handoffs.handoffNotes.exportHandoffRecord(s.id, 'claude')
    expect(out.text).toContain('[user] Old question')
    expect(out.text).toContain('[user] Question after compaction')
    expect(out.text).toContain('[104] Bash ls')
    expect(out.path).toBe(join(process.env.CC_DATA_DIR!, 'handoff', p.id, `${s.id}.md`))
    expect(readFileSync(out.path, 'utf8')).toBe(out.text)
    expect(out.text.split('\n')[0]).toBe(`# Handoff · ${JSON.stringify(s.name)} · codex → claude`)

    const asked: string[] = []
    ;(codexAdapter as AgentAdapter).lastCompactSummary = async (ext: string) => {
      asked.push(ext)
      return 'Original compact summary text pulled from the rollout. '.repeat(30)
    }
    out = await mgr.handoffs.handoffNotes.exportHandoffRecord(s.id, 'claude')
    expect(asked).toEqual(['ext-1'])
    expect(out.text).toContain('Original compact summary text pulled from the rollout')
    expect(out.text).not.toContain('Old question')
    expect(out.text).toContain('Question after compaction')

    await expect(mgr.handoffs.handoffNotes.exportHandoffRecord('nope', 'claude')).rejects.toThrow(/Session not found/)
  })
})

describe('the contents of a handoff record (#1481)', () => {
  it('lists the children of the original by state, its running background work, and the note it took over from', async () => {
    const p = await addProject()
    const orig = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'codex' })) as SessionInfo
    const kid = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'codex' })) as SessionInfo
    mgr.table.writeSession(mgr.table.sessionOf(kid.id), { askedBy: orig.id })
    mgr.table.writeSession(mgr.table.sessionOf(orig.id), { backgroundTasks: [
      { id: 'bg-run', kind: 'shell', description: 'usage watcher', status: 'running' },
      { id: 'bg-done', kind: 'shell', description: 'finished build', status: 'completed' },
    ] })
    const earlier = '11111111-1111-4111-8111-111111111111'
    store.messages.appendMessages([
      { sessionId: orig.id, seq: 101, role: 'system', kind: 'marker', payload: { type: 'handoff', sessionId: orig.id, seq: 101, from: 'x', note: 'n', fromSessionId: earlier }, ts: 1 },
      { sessionId: orig.id, seq: 102, role: 'assistant', kind: 'text', payload: { text: 'State: the parser is done.' }, ts: 2 },
    ])

    const out = await mgr.handoffs.handoffNotes.exportHandoffRecord(orig.id, 'claude')

    expect(out.text).toContain(`previous handoff note (this session took over from another; the file is rewritten by every handoff from that session, and may be gone): ${join(process.env.CC_DATA_DIR!, 'handoff', p.id, `${earlier}.md`)}`)
    expect(out.text).toContain('Report at seq 102:\n    State: the parser is done.')
    expect(out.text).toMatch(new RegExp(`- "${kid.name}" — finished — id: ${kid.id}`))
    expect(out.text).toContain('- shell "usage watcher" — id: bg-run')
    expect(out.text).not.toContain('finished build')
    expect(out.text).toMatch(/\| Contents \(this section\) \| \d+–\d+ \|/)
  })
})

describe('the handoff lineage in a note (#1487)', () => {
  it('names the session and those it took over from in a record, nearest first, deleted ones left out', async () => {
    const p = await addProject()
    const make = async () => (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    const [grand, mid, orig] = [await make(), await make(), await make()]
    const handoffFrom = (id: string, from: string) =>
      store.messages.appendMessages([{ sessionId: id, seq: 101, role: 'system', kind: 'marker', payload: { type: 'handoff', sessionId: id, seq: 101, from: 'x', note: 'n', fromSessionId: from }, ts: 1 }])
    handoffFrom(mid.id, grand.id)
    handoffFrom(orig.id, mid.id)
    const line = SESSION_TEXTS.lineage([orig.id, mid.id, grand.id])
    expect((await mgr.handoffs.handoffNotes.exportHandoffRecord(orig.id, 'claude')).text).toContain(line)

    const otherDir = mkdtempSync(join(tmpdir(), 'cc-1487-other-'))
    const other = (await trustedProject(rpc, otherDir)) as { id: string; path: string }
    const stranger = (await rpc('agents.createSession', { projectId: other.id, cwd: other.path, tool: 'claude' })) as SessionInfo
    const offer = (fromSessionId: string, project = p) =>
      rpc('agents.createSession', { projectId: project.id, cwd: project.path, tool: 'claude', handoff: { from: 'x', note: 'n', fromSessionId } })
    await expect(offer(stranger.id)).rejects.toThrow(/live session of the same project/)
    await expect(offer('00000000-0000-4000-8000-000000000000')).rejects.toThrow(/live session of the same project/)
    const archived = await make()
    await rpc('agents.deleteSession', { sessionId: archived.id })
    expect(store.trash.isTrashed(archived.id)).toBe(true)
    await expect(offer(archived.id)).rejects.toThrow(/live session of the same project/)
    const heir = (await offer(orig.id)) as SessionInfo
    expect(store.handoffs.predecessorOf(heir.id)).toBe(orig.id)
    rmSync(otherDir, { recursive: true, force: true })

    await store.trash.trashSession(mid.id, { projectId: p.id, projectName: null, projectPath: null, removeExternal: false, removeWorktree: false })
    await store.trash.purgeSession(mid.id)
    expect((await mgr.handoffs.handoffNotes.exportHandoffRecord(orig.id, 'claude')).text).toContain(SESSION_TEXTS.lineage([orig.id]))
  })

  it('lets the Assistant hand to an Assistant only, from its own note folder, and nothing else with no project hand off', async () => {
    const p = await addProject()
    const orch = await mgr.assistantSlot.assistant()
    const worker = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    const handoff = (fromSessionId: string) => ({ handoff: { from: 'x', note: 'n', fromSessionId }, tool: 'claude' as const, permissionPreset: 'ask' as const })
    const toAssistant = (fromSessionId: string) => mgr.starts.createSession({ projectId: null, kind: 'assistant', cwd: assistantHome(), ...handoff(fromSessionId) })
    await expect(mgr.starts.createSession({ projectId: p.id, cwd: p.path, ...handoff(orch.id) })).rejects.toThrow(/live session of the same project/)
    await expect(toAssistant(worker.id)).rejects.toThrow(/live session of the same project/)
    await expect(mgr.starts.createSession({ projectId: null, cwd: tmpdir(), ...handoff(orch.id) })).rejects.toThrow(/live session of the same project/)

    const folder = join(dataRoot(), 'handoff', ASSISTANT_NOTE_SEAT)
    expect((await mgr.handoffs.handoffNotes.exportHandoffRecord(orch.id, 'claude')).path).toBe(join(folder, `${orch.id}.md`))
    const heir = await toAssistant(orch.id)
    expect(store.handoffs.predecessorOf(heir.id)).toBe(orch.id)
    expect(adapter.lastOpts?.readableDirs).toEqual([folder])

    const loose = await mgr.starts.createSession({ projectId: null, cwd: tmpdir(), tool: 'claude', permissionPreset: 'ask' })
    await expect(mgr.handoffs.handoffNotes.exportHandoffRecord(loose.id, 'claude')).rejects.toThrow('Only project sessions and the Assistant can hand off')
  })
})

describe("a handoff note does not race its reader (#106)", () => {
  let dir: string
  let data: string
  let pid = ''
  const note = (id: string) => join(data, 'handoff', pid, `${id}.md`)
  const placeNote = (id: string, text = 'Please continue') => {
    mkdirSync(join(data, 'handoff', pid), { recursive: true })
    writeFileSync(note(id), text)
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cc-handoff-'))
    data = mkdtempSync(join(tmpdir(), 'cc-handoff-data-'))
    vi.stubEnv('CC_DATA_DIR', data)
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    rmSync(data, { recursive: true, force: true })
  })

  const project = async () => {
    const p = (await trustedProject(rpc, dir)) as { id: string; path: string }
    pid = p.id
    return p
  }

  it("the successor's note survives deleting the predecessor — deletion is the last step of a handoff", async () => {
    const p = await project()
    const dying = (await rpc('agents.createSession', { projectId: p.id, cwd: dir, tool: 'claude' })) as SessionInfo
    placeNote(dying.id)
    await rpc('agents.createSession', {
      projectId: p.id, cwd: dir, tool: 'claude',
      handoff: { from: dying.name, note: 'Please continue', fromSessionId: dying.id },
    })

    await mgr.archive.trash.trashSession(dying.id)
    await mgr.archive.purgeSession(dying.id)
    expect(existsSync(note(dying.id))).toBe(true)
  })

  it('a sweep already under way does not judge a note by who owned it when the sweep began', async () => {
    const p = await project()
    const handing = (await rpc('agents.createSession', { projectId: p.id, cwd: dir, tool: 'claude' })) as SessionInfo
    placeNote(handing.id)
    const other = (await rpc('agents.createSession', { projectId: p.id, cwd: dir, tool: 'claude' })) as SessionInfo
    await mgr.archive.trash.trashSession(other.id)

    const claimed = store.handoffs.handoffPredecessors.bind(store.handoffs)
    let trashing: Promise<void> | undefined
    const spy = vi.spyOn(store.handoffs, 'handoffPredecessors').mockImplementation(() => {
      trashing ??= mgr.archive.trash.trashSession(handing.id)
      return claimed()
    })
    try {
      await mgr.archive.purgeSession(other.id)
      await (trashing ??= mgr.archive.trash.trashSession(handing.id))
    } finally {
      spy.mockRestore()
    }

    expect(store.trash.trashedIds().has(handing.id)).toBe(true)
    expect(existsSync(note(handing.id))).toBe(true)
  })

  it('it is swept away once the session that inherited the note is also gone — no one is left to read it', async () => {
    const p = await project()
    const dying = (await rpc('agents.createSession', { projectId: p.id, cwd: dir, tool: 'claude' })) as SessionInfo
    placeNote(dying.id)
    const heir = (await rpc('agents.createSession', {
      projectId: p.id, cwd: dir, tool: 'claude',
      handoff: { from: dying.name, note: 'Please continue', fromSessionId: dying.id },
    })) as SessionInfo

    await mgr.archive.trash.trashSession(dying.id)
    await mgr.archive.trash.trashSession(heir.id)
    expect(existsSync(note(dying.id))).toBe(true)
    await mgr.archive.purgeSession(dying.id)
    expect(existsSync(note(dying.id))).toBe(true)
    await mgr.archive.purgeSession(heir.id)
    expect(existsSync(note(dying.id))).toBe(false)
  })

  it('a note whose session is in the session archive survives a sweep, and goes when that session is deleted for good (#204)', async () => {
    const p = await project()
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: dir, tool: 'claude' })) as SessionInfo
    placeNote(s.id)
    placeNote('gone-session', 'nobody owns this')
    await mgr.archive.trash.trashSession(s.id)

    testHost(store, new Map([['claude', adapter as AgentAdapter]]), () => {})
    await vi.waitFor(() => expect(existsSync(note('gone-session'))).toBe(false))
    expect(existsSync(note(s.id))).toBe(true)

    await mgr.archive.purgeSession(s.id)
    expect(existsSync(note(s.id))).toBe(false)
  })

  it('startup sweeps orphans — there is no in-progress handoff at that moment', async () => {
    const p = await project()
    const alive = (await rpc('agents.createSession', { projectId: p.id, cwd: dir, tool: 'claude' })) as SessionInfo
    placeNote(alive.id, 'the note of the session still alive')
    placeNote('vanished-session', 'a note with no owner')

    const reborn = testHost(store, new Map([['claude', adapter as AgentAdapter]]), () => {})
    await vi.waitFor(() => {
      expect(existsSync(note('vanished-session'))).toBe(false)
    })
    expect(existsSync(note(alive.id))).toBe(true)
    expect(reborn.table.listSessions().length).toBeGreaterThan(0)

    expect(existsSync(join(data, 'handoff', p.id))).toBe(true)
  })
})

describe('a handoff note lives in the data folder (#142)', () => {
  let repo: string
  let outside: string
  let data: string

  beforeEach(() => {
    data = mkdtempSync(join(tmpdir(), 'cc-142-data-'))
    vi.stubEnv('CC_DATA_DIR', data)
    repo = realpathSync(mkdtempSync(join(tmpdir(), 'cc-142-repo-')))
    outside = realpathSync(mkdtempSync(join(tmpdir(), 'cc-142-outside-')))
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' })
    git('init', '-q')
    writeFileSync(join(repo, 'README.md'), '# User README\n')
    writeFileSync(join(repo, 'CHANGELOG.md'), '# User changelog\n')
    mkdirSync(join(repo, '.centralu'))
    if (canSymlink) symlinkSync('..', join(repo, '.centralu', 'handoff'))
    git('add', '-A')
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init')
    writeFileSync(join(outside, 'NOTES.md'), 'a note outside the repository')
  })
  afterEach(() => {
    for (const d of [repo, outside, data]) rmSync(d, { recursive: true, force: true })
  })

  const status = () => execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' })
  const repoFiles = () => ['README.md', 'CHANGELOG.md'].map((f) => existsSync(join(repo, f)))

  itSymlink("startup cleanup and session deletion do not follow the link and delete files in the user's repository", async () => {
    const p = (await trustedProject(rpc, repo)) as { id: string }
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: repo, tool: 'claude' })) as SessionInfo
    const orphan = join(data, 'handoff', p.id, 'gone-session.md')
    mkdirSync(join(data, 'handoff', p.id), { recursive: true })
    writeFileSync(orphan, 'a note with no owner')

    testHost(store, new Map([['claude', adapter as AgentAdapter]]), () => {})
    await vi.waitFor(() => expect(existsSync(orphan)).toBe(false))
    expect(repoFiles()).toEqual([true, true])

    rmSync(join(repo, '.centralu', 'handoff'))
    linkDir(outside, join(repo, '.centralu', 'handoff'))
    await mgr.archive.trash.trashSession(s.id)
    await mgr.archive.purgeSession(s.id)
    expect(repoFiles()).toEqual([true, true])
    expect(readdirSync(outside)).toEqual(['NOTES.md'])
  })

  itSymlink('the record is written to the data folder, and nothing is written to the repository', async () => {
    const p = (await trustedProject(rpc, repo)) as { id: string }
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: repo, tool: 'claude' })) as SessionInfo
    const expected = join(data, 'handoff', p.id, `${s.id}.md`)

    const record = await mgr.handoffs.handoffNotes.exportHandoffRecord(s.id, 'codex')
    expect(record.path).toBe(expected)
    expect(readFileSync(expected, 'utf8')).toBe(record.text)

    expect(status()).toBe('')
    expect(readdirSync(repo).sort()).toEqual(['.centralu', '.git', 'CHANGELOG.md', 'README.md'])
  })

  itSymlink('a successor is granted read access to the note folder — at creation and on wake-up, only for a session that inherited one', async () => {
    const p = (await trustedProject(rpc, repo)) as { id: string }
    const dying = (await rpc('agents.createSession', { projectId: p.id, cwd: repo, tool: 'claude' })) as SessionInfo
    expect(adapter.lastOpts?.readableDirs).toBeUndefined()
    const heir = (await rpc('agents.createSession', {
      projectId: p.id, cwd: repo, tool: 'claude',
      handoff: { from: dying.name, note: 'note', fromSessionId: dying.id },
    })) as SessionInfo
    expect(adapter.lastOpts?.readableDirs).toEqual([join(data, 'handoff', p.id)])

    const reborn = testHost(store, new Map([['claude', adapter as AgentAdapter]]), () => {})
    await reborn.processes.resumeSession(heir.id)
    expect(adapter.lastOpts?.sessionId).toBe(heir.id)
    expect(adapter.lastOpts?.readableDirs).toEqual([join(data, 'handoff', p.id)])
  })
})
