import { beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { basename, join, sep } from 'node:path'
import { tmpdir } from 'node:os'
import type { NormalizedEvent, SessionInfo } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { plantedRepo } from '../dev-services/planted-repo.test-helpers.js'
import { removeTree } from '../temp-dir.test-helpers.js'
import { testHost, type TestHost } from '../test-host.js'
import { createRpcHandler } from '../rpc.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { FakeAdapter, managerWorld, projectDirs } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

let store: Store
let adapter: FakeAdapter
let adapters: ReturnType<typeof managerWorld>['adapters']
let mgr: TestHost
let events: NormalizedEvent[]
let rpc: ReturnType<typeof createRpcHandler>

beforeEach(() => {
  ;({ store, adapter, adapters, mgr, events, rpc } = managerWorld())
})

const addProject = () => trustedProject(rpc, tmpdir())
const registerProject = () => rpc('projects.add', { path: tmpdir() }) as Promise<{ id: string; path: string }>

const projectDir = projectDirs()

describe('projects', () => {
  it('registers and shows up in the list', async () => {
    const p = await addProject()
    expect(p.path).toBe(tmpdir())
    expect((await rpc('projects.list', {}) as unknown[]).length).toBe(1)
  })

  it('rejects a directory that does not exist', async () => {
    await expect(rpc('projects.add', { path: '/nope/does/not/exist' })).rejects.toThrow(/Directory not found/)
  })

  it('re-registering the same path does not create a duplicate', async () => {
    await addProject()
    await addProject()
    expect((await rpc('projects.list', {}) as unknown[]).length).toBe(1)
  })

  it('keeps two folders apart whose names only JS folds together', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-two-projects-')))
    try {
      const kelvin = join(dir, 'Keep')
      const plain = join(dir, 'keep')
      mkdirSync(kelvin)
      if (!existsSync(plain)) {
        mkdirSync(plain)
        const one = (await rpc('projects.add', { path: kelvin })) as { id: string }
        const two = (await rpc('projects.add', { path: plain })) as { id: string }
        expect(two.id).not.toBe(one.id)
        expect(((await rpc('projects.list', {})) as unknown[]).length).toBe(2)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('registers one folder as one project, whatever the spelling', async () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-one-project-long-name-')))
    try {
      const first = (await rpc('projects.add', { path: `${dir.slice(0, 1).toLowerCase()}${dir.slice(1)}${sep}` })) as { id: string; path: string }
      expect(first.path).toBe(dir)
      const spellings = [dir]
      if (process.platform === 'win32') {
        const short = spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"for %I in ("${dir}") do @echo %~sI"`], {
          windowsVerbatimArguments: true,
        }).stdout.toString().trim()
        expect(short, 'this volume makes short names').not.toBe(dir)
        spellings.push(dir.toUpperCase(), dir.toLowerCase(), short)
      }
      for (const path of spellings) {
        expect(((await rpc('projects.add', { path })) as { id: string }).id, path).toBe(first.id)
      }
      expect((await rpc('projects.list', {})) as { path: string }[]).toEqual([expect.objectContaining({ id: first.id, path: dir })])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('gitStatus returns the one project asked about, and rejects an unknown id', async () => {
    const p = await addProject()
    const one = (await rpc('projects.gitStatus', { projectId: p.id })) as { id: string; path: string }
    expect(one.id).toBe(p.id)
    expect(one.path).toBe(p.path)
    await expect(rpc('projects.gitStatus', { projectId: 'nope' })).rejects.toThrow(/Project not found/)
  })

  it('runs none of the repository’s programs before project trust, through every door that reads it', async () => {
    const planted = plantedRepo()
    try {
      const project = (await rpc('projects.add', { path: planted.dir })) as { id: string }
      const projectId = project.id
      await rpc('projects.list', {})
      await rpc('projects.gitStatus', { projectId })
      await rpc('git.status', { projectId })
      await rpc('git.diff', { projectId, path: 'a.txt' })
      await rpc('git.diff', { projectId, path: 'new.txt' })
      await rpc('git.log', { projectId })
      await rpc('git.commitDetail', { projectId, sha: planted.signed })
      await rpc('git.ignoredEntries', { projectId })
      await rpc('git.checkout', { projectId, branch: 'main', dryRun: true })
      await rpc('fs.listDir', { projectId, path: '' })
      await rpc('files.search', { projectId, query: 'new' })
      await expect(
        rpc('agents.createSession', { projectId, cwd: planted.dir, tool: 'claude', worktree: true }),
      ).rejects.toThrow(/is not trusted, so checking out a worktree is refused/)
      expect(planted.ran()).toEqual([])

      await rpc('projects.setTrusted', { projectId, trusted: true })
      await rpc('projects.gitStatus', { projectId })
      expect(planted.ran()).toContain('fsmonitor')
    } finally {
      await removeTree(planted.root)
    }
  }, 30_000 * SLOW)

  it("a session the person starts in their window is the project's pick and the last one, for projects with none and after a restart; no other start is (#3388)", async () => {
    const [p, other] = [await addProject(), (await trustedProject(rpc, projectDir('cc-other-'))) as { id: string; path: string }]
    const says = async (ask = rpc) => {
      const rows = (await ask('projects.list', {})) as { id: string; defaultTool: string | null }[]
      return [p.id, other.id].map((id) => rows.find((x) => x.id === id)!.defaultTool)
    }
    const window = { client: 1, rights: 'full' as const, window: true as const }
    expect(await says()).toEqual([null, null])

    await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'codex', fromHub: { callerPreset: 'ask' } }, { client: 2, rights: 'full' })
    await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'codex' }, { client: 3, rights: 'limited', label: 'script' })
    await mgr.starts.createSession({ projectId: p.id, cwd: p.path, tool: 'codex' })
    expect(await says()).toEqual([null, null])

    events.length = 0
    await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'codex' }, window)
    expect(await says()).toEqual(['codex', 'codex'])
    await rpc('agents.createSession', { projectId: other.id, cwd: other.path, tool: 'claude' }, window)
    expect(await says()).toEqual(['codex', 'claude'])
    expect(events.filter((e) => e.type === 'projects_changed')).toHaveLength(2)

    await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'codex' }, window)
    expect(store.settings.lastPickedTool()).toBe('codex')
    expect(events.filter((e) => e.type === 'projects_changed')).toHaveLength(3)
    await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'codex' }, window)
    expect(events.filter((e) => e.type === 'projects_changed')).toHaveLength(3)

    const fresh = (await trustedProject(rpc, projectDir('cc-fresh-'))) as { id: string }
    const restarted = createRpcHandler(testHost(store, adapters, () => {}), adapters)
    expect(((await restarted('projects.list', {})) as { id: string; defaultTool: string | null }[]).find((x) => x.id === fresh.id)!.defaultTool).toBe('codex')
  })
})

describe('project trust → session (#92)', () => {
  it('no session starts in an untrusted project (#2643); trusted, one starts with the trust value, and a restart after trust is taken away is refused', async () => {
    const p = await registerProject()
    const refusal = `Project "${basename(p.path)}" is not trusted, so starting sessions is refused — trust it from the project menu.`
    await expect(rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })).rejects.toThrow(refusal)
    expect(adapter.last).toBeNull()

    await rpc('projects.setTrusted', { projectId: p.id, trusted: true })
    const s = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as { id: string }
    expect(adapter.lastOpts?.projectTrusted).toBe(true)

    store.projects.setProjectTrusted(p.id, false)
    await expect(rpc('agents.restartSession', { sessionId: s.id })).resolves.toMatchObject({ resumed: false, reason: expect.stringContaining(refusal) })
  })

  it('a session with no project (the Assistant) starts untrusted — that folder is a place workers can write to', async () => {
    await mgr.assistantSlot.assistant()
    expect(adapter.lastOpts?.projectTrusted).toBe(false)
  })
})

describe('the grid RPC speaks panels only (#288, #1143)', () => {
  it('refuses a save of bare session ids, the shape of a window before panels', async () => {
    const p = await addProject()
    const a = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as SessionInfo
    await expect(rpc('grid.set', { sessionIds: [a.id] })).rejects.toThrow()
  })

  it('saves panels and gets panels back', async () => {
    const p = await addProject()
    const a = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as SessionInfo
    const panels = [
      { kind: 'app', projectId: p.id, appId: 'slider' },
      { kind: 'session', sessionId: a.id },
      { kind: 'app', projectId: null, appId: 'notes' },
    ]
    expect(await rpc('grid.set', { panels })).toEqual(panels)
    expect(await rpc('grid.get', {})).toEqual(panels)
  })

  it('refuses a save that names no panels', async () => {
    await expect(rpc('grid.set', {})).rejects.toThrow()
  })

  it('an app panel’s span is saved and read back with its placement, and one out of bounds is refused', async () => {
    const p = await addProject()
    const a = (await rpc('agents.createSession', { projectId: p.id, cwd: tmpdir(), tool: 'claude' })) as SessionInfo
    const panels = [
      { kind: 'session', sessionId: a.id },
      { kind: 'app', projectId: p.id, appId: 'board', span: { cols: 2, rows: 1 } },
      { kind: 'app', projectId: null, appId: 'notes' },
    ]
    expect(await rpc('grid.set', { panels })).toEqual(panels)
    expect(await rpc('grid.get', {})).toEqual(panels)
    await expect(
      rpc('grid.set', { panels: [{ kind: 'app', projectId: null, appId: 'notes', span: { cols: 9, rows: 1 } }] }),
    ).rejects.toThrow()
  })
})

describe('reordering within a project does not disturb the global order', () => {
  it('a session that was not moved stays exactly where it was', async () => {
    const p1 = await trustedProject(rpc, projectDir('cc-p1-'))
    const p2 = await trustedProject(rpc, projectDir('cc-p2-'))
    const mk = async (proj: { id: string; path: string }) =>
      ((await rpc('agents.createSession', { projectId: proj.id, cwd: proj.path, tool: 'claude' })) as { id: string }).id
    const a1 = await mk(p1)
    const b1 = await mk(p2)
    const a2 = await mk(p1)
    const b2 = await mk(p2)

    const after = mgr.layout.reorderSessions(p1.id, [a2, a1]).map((s) => s.id)

    expect(after).toEqual([a2, b1, a1, b2])
    expect(store.sessions.listSessions().map((s) => s.id)).toEqual([a2, b1, a1, b2])
  })

  it('sorts the sessions in place, so a module that holds the map reads the new order (#1143)', async () => {
    const p1 = await trustedProject(rpc, projectDir('cc-p1-'))
    const mk = async () =>
      ((await rpc('agents.createSession', { projectId: p1.id, cwd: p1.path, tool: 'claude' })) as { id: string }).id
    const a1 = await mk()
    const a2 = await mk()
    const held = mgr.table.meta

    mgr.layout.reorderSessions(p1.id, [a2, a1])

    expect([...held.keys()]).toEqual([a2, a1])
    expect(mgr.table.meta).toBe(held)
  })
})

describe('the last model/effort chosen becomes the project default (#69 5) — per tool (#107)', () => {
  type Listed = { id: string; defaultModels: Record<string, { model: string | null; effort: string | null }> }
  const defaultsOf = async (projectId: string) =>
    ((await rpc('projects.list', {})) as Listed[]).find((x) => x.id === projectId)?.defaultModels

  it("changing settings writes to that session's tool slot", async () => {
    const p = await addProject()
    const a = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    await mgr.sessionSettings.updateSettings(a.id, { model: 'opus', effort: 'high' })

    expect(await defaultsOf(p.id)).toEqual({ claude: { model: 'opus', effort: 'high' } })
  })

  it('selections for different tools do not overwrite each other', async () => {
    const p = await addProject()
    const a = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'claude' })) as SessionInfo
    await mgr.sessionSettings.updateSettings(a.id, { model: 'opus', effort: 'high' })
    const b = (await rpc('agents.createSession', { projectId: p.id, cwd: p.path, tool: 'codex' })) as SessionInfo
    await mgr.sessionSettings.updateSettings(b.id, { model: 'gpt-5-codex' })

    expect(await defaultsOf(p.id)).toEqual({
      claude: { model: 'opus', effort: 'high' },
      codex: { model: 'gpt-5-codex', effort: null },
    })
  })
})

describe('project trust changes restart live sessions (#663)', () => {
  const trustNotices = () => events.filter((e) => e.type === 'notice' && e.label === 'restart' && /trust/.test(e.text))

  it("stops an idle session when the person takes its project's trust away, and says why (#2643)", async () => {
    const project = await addProject()
    const session = await mgr.starts.createSession({ projectId: project.id, cwd: project.path, tool: 'claude' })
    const old = adapter.handleOf(session.id)!

    await mgr.projects.registry.setProjectTrusted(project.id, false)

    expect(old.disposed).toBe(true)
    expect(adapter.handleOf(session.id)).toBe(old)
    expect(trustNotices()).toHaveLength(1)
    expect(trustNotices()[0]).toMatchObject({ sessionId: session.id, text: expect.stringContaining('Stopped the agent: this project is no longer trusted') })
  })

  it('stops an in-turn session at the end of its turn', async () => {
    const project = await addProject()
    const session = await mgr.starts.createSession({ projectId: project.id, cwd: project.path, tool: 'claude' })
    const old = adapter.handleOf(session.id)!
    await rpc('agents.send', { sessionId: session.id, text: 'work' })

    await mgr.projects.registry.setProjectTrusted(project.id, false)
    expect(old.disposed).toBe(false)

    old.finishTurn()
    await vi.waitFor(() => expect(trustNotices()).toHaveLength(1))
    expect(old.disposed).toBe(true)
    expect(adapter.handleOf(session.id)).toBe(old)
  })

  it('stops a live process of an untrusted project whose launch settings did not change', async () => {
    const project = await addProject()
    const session = await mgr.starts.createSession({ projectId: project.id, cwd: project.path, tool: 'claude' })
    const old = adapter.handleOf(session.id)!
    store.projects.setProjectTrusted(project.id, false)
    mgr.launches.rememberLaunchSettings(mgr.table.listSessions().find((s) => s.id === session.id)!, project.path)

    await mgr.launches.refreshLaunchSettings(project.id)

    expect(old.disposed).toBe(true)
    expect(adapter.handleOf(session.id)).toBe(old)
  })

  describe('a running session moved into another project', () => {
    const appSession = () => mgr.starts.createSession({ projectId: null, appId: 'notes', cwd: projectDir('moved-app-'), tool: 'claude' })
    const move = (id: string, projectId: string) => mgr.projects.registry.sessionsMovedToProject([id], projectId)
    const stoppedOnce = (id: string) => {
      expect(trustNotices()).toEqual([expect.objectContaining({ sessionId: id, text: expect.stringContaining('Stopped the agent') })])
      expect(mgr.table.isLive(id)).toBe(false)
    }

    it('is stopped when that one is not trusted, and does not wake there', async () => {
      const { id } = await appSession()
      const old = adapter.handleOf(id)!

      move(id, (await registerProject()).id)

      await vi.waitFor(() => stoppedOnce(id))
      expect(old.disposed).toBe(true)
      expect(await mgr.processes.resumeSession(id)).toMatchObject({ resumed: false, reason: expect.stringContaining('not trusted') })
      expect(adapter.handleOf(id)).toBe(old)
    })

    it('restarts with that one’s settings once trust is given there again, as it started without trust', async () => {
      const { id } = await appSession()
      const old = adapter.handleOf(id)!
      expect(adapter.lastOpts?.projectTrusted).toBe(false)
      const project = await addProject()
      move(id, project.id)
      expect(old.disposed).toBe(false)

      await mgr.projects.registry.setProjectTrusted(project.id, true)

      expect(old.disposed).toBe(true)
      expect(adapter.handleOf(id)).not.toBe(old)
      expect(adapter.lastOpts?.projectTrusted).toBe(true)
    })

    it('is stopped there at the end of the turn it is in', async () => {
      const { id } = await appSession()
      const old = adapter.handleOf(id)!
      await rpc('agents.send', { sessionId: id, text: 'work' })

      move(id, (await registerProject()).id)
      expect(old.disposed).toBe(false)

      old.finishTurn()
      await vi.waitFor(() => stoppedOnce(id))
      expect(old.disposed).toBe(true)
    })

    it('stays stopped and says why when it is moved there while it restarts', async () => {
      const { id } = await appSession()
      const project = await registerProject()
      const create = adapter.createSession.bind(adapter)
      vi.spyOn(adapter, 'createSession').mockImplementationOnce(async (opts, emit) => {
        const next = await create(opts, emit)
        move(id, project.id)
        return next
      })

      expect(await mgr.processes.restartSession(id)).toMatchObject({ resumed: false, reason: expect.stringContaining('not trusted') })

      stoppedOnce(id)
      expect(adapter.handleOf(id)!.disposed).toBe(true)
    })

    it('keeps its process when that one is trusted', async () => {
      const { id } = await appSession()
      const project = await addProject()

      move(id, project.id)

      expect(adapter.handleOf(id)!.disposed).toBe(false)
    })
  })

  it('leaves the sessions of other projects alone', async () => {
    const project = await addProject()
    const other = await trustedProject(rpc, projectDir('trust-other-'))
    const bystander = await mgr.starts.createSession({ projectId: other.id, cwd: other.path, tool: 'claude' })
    const handle = adapter.handleOf(bystander.id)!

    await mgr.projects.registry.setProjectTrusted(project.id, false)

    expect(handle.disposed).toBe(false)
    expect(adapter.handleOf(bystander.id)).toBe(handle)
    expect(trustNotices()).toHaveLength(0)
  })
})
