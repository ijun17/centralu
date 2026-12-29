import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { FsFile, SessionInfo, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { createRpcHandler } from '../rpc.js'
import { testHost } from '../test-host.js'
import { managerWorld } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

let root = ''
let repo = ''
let rpc: ReturnType<typeof createRpcHandler>
let mgr: ReturnType<typeof testHost>
let restarted: () => ReturnType<typeof testHost>
let projectId = ''

const git = (cwd: string, args: string[]) =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'maintenance.auto=false', ...args], { cwd })

const create = (worktree: boolean, pid = projectId) =>
  rpc('agents.createSession', { projectId: pid, cwd: repo, tool: 'claude', worktree }) as Promise<SessionInfo>

const search = async (query: string, sessionId?: string) =>
  ((await rpc('files.search', { projectId, query, limit: 20, ...(sessionId ? { sessionId } : {}) })) as { path: string }[]).map((f) => f.path)

const read = (path: string, sessionId?: string) =>
  rpc('fs.readFile', { projectId, path, ...(sessionId ? { sessionId } : {}) }) as Promise<FsFile>

beforeEach(async () => {
  const world = managerWorld()
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-session-folder-')))
  repo = join(root, 'repo')
  execFileSync('git', ['init', '-q', '-b', 'main', repo], { cwd: root })
  git(repo, ['config', 'core.autocrlf', 'false'])
  writeFileSync(join(repo, 'a.txt'), 'main\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-qm', 'init'])

  const adapters = new Map<ToolName, AgentAdapter>([['claude', world.adapter]])
  mgr = testHost(world.store, adapters, (e) => world.events.push(e), undefined, { worktreeRoot: join(root, 'worktrees') })
  restarted = () => testHost(world.store, adapters, () => {})
  mgr.merges.prLookup = async () => null
  rpc = createRpcHandler(mgr, adapters)
  projectId = (await trustedProject(rpc, repo)).id
  await rpc('projects.setTrusted', { projectId, trusted: true })
})

describe("a session's files (#1209)", () => {
  it("reads a worktree session's file from its worktree, and the project's without the session", async () => {
    const s = await create(true)
    const wt = s.worktree!.path
    writeFileSync(join(wt, 'a.txt'), 'branch\n')
    writeFileSync(join(wt, 'only-on-branch.txt'), 'new\n')

    expect((await read('a.txt', s.id)).text).toBe('branch\n')
    expect((await read('only-on-branch.txt', s.id)).text).toBe('new\n')
    expect((await read(join(wt, 'a.txt'), s.id)).text).toBe('branch\n')
    expect((await read('a.txt')).text).toBe('main\n')
    await expect(read('only-on-branch.txt')).rejects.toThrow()
  })

  it("says which paths are files in the session's worktree, and in the project's without the session", async () => {
    const s = await create(true)
    writeFileSync(join(s.worktree!.path, 'only-on-branch.txt'), 'new\n')
    const exists = (paths: string[], sessionId?: string) =>
      rpc('fs.exists', { projectId, paths, ...(sessionId ? { sessionId } : {}) }) as Promise<{ exists: boolean[] }>
    await expect(exists(['a.txt', 'only-on-branch.txt', join(repo, 'a.txt')], s.id)).resolves.toEqual({ exists: [true, true, false] })
    await expect(exists(['a.txt', 'only-on-branch.txt'])).resolves.toEqual({ exists: [true, false] })
  })

  it("refuses a path outside the session's worktree, the main checkout included", async () => {
    const s = await create(true)
    const wt = s.worktree!.path
    await expect(read(join(repo, 'a.txt'), s.id)).rejects.toThrow(/outside/i)
    await expect(read(relative(wt, join(repo, 'a.txt')), s.id)).rejects.toThrow(/outside/i)
    await expect(read('../x.txt', s.id)).rejects.toThrow(/outside/i)
  })

  it('reads a session without a worktree from the project', async () => {
    const s = await create(false)
    expect((await read('a.txt', s.id)).text).toBe('main\n')
  })

  it("follows a helper into its caller's worktree, which is not a worktree of its own", async () => {
    const wt = (await create(true)).worktree!.path
    const helper = await mgr.starts.createSession({ projectId, cwd: wt, tool: 'claude' })
    writeFileSync(join(wt, 'a.txt'), 'branch\n')
    writeFileSync(join(wt, 'only-on-branch.txt'), 'new\n')

    expect(helper).toMatchObject({ folder: wt, worktree: null })
    expect((await read('a.txt', helper.id)).text).toBe('branch\n')
    expect(await search('only-on', helper.id)).toEqual(['only-on-branch.txt'])
    expect(await search('only-on')).toEqual([])
  })

  it('stays in the folder a session worked in when its project gets another one, also after a restart of the host, until that folder is gone', async () => {
    const s = await create(false)
    const inWorktree = await create(true)
    rmSync(inWorktree.worktree!.path, { recursive: true, force: true })
    const clone = join(root, 'clone')
    git(root, ['clone', '-q', repo, clone])
    writeFileSync(join(clone, 'a.txt'), 'clone\n')
    await rpc('projects.setFolder', { projectId, path: clone })

    expect((await read('a.txt', s.id)).text).toBe('main\n')
    expect((await read('a.txt')).text).toBe('clone\n')
    const listed = (await rpc('sessions.list', {})) as SessionInfo[]
    expect(listed.find((x) => x.id === s.id)!.folder).toBe(repo)
    expect(restarted().table.sessionOf(s.id).folder).toBe(repo)

    renameSync(repo, join(root, 'away'))
    expect((await read('a.txt', s.id)).text).toBe('clone\n')
    expect(await search('a.txt', s.id)).toEqual(['a.txt'])
    await expect(read('a.txt', inWorktree.id)).rejects.toThrow()
  })

  it("refuses a session that is not the project's, and one the host does not know", async () => {
    const otherPath = join(root, 'other')
    execFileSync('git', ['init', '-q', '-b', 'main', otherPath], { cwd: root })
    const other = (await trustedProject(rpc, otherPath)) as { id: string }
    const s = await create(false, other.id)
    await expect(read('a.txt', s.id)).rejects.toThrow(/not a session of this project/)
    await expect(read('a.txt', 'no-such-session')).rejects.toMatchObject({ code: 'session_not_found' })
  })

  it("resolves a worktree session's file in its worktree for reveal and open, never for the trash", async () => {
    const s = await create(true)
    const wt = s.worktree!.path
    const resolve = (purpose?: string) =>
      rpc('fs.resolve', { projectId, path: 'a.txt', sessionId: s.id, ...(purpose ? { purpose } : {}) }) as Promise<{ path: string }>
    expect(realpathSync.native((await resolve()).path)).toBe(realpathSync.native(join(wt, 'a.txt')))
    expect(realpathSync.native((await resolve('reveal')).path)).toBe(realpathSync.native(join(wt, 'a.txt')))
    await expect(resolve('trash')).rejects.toThrow(/not resolved for trash/)
    await expect(resolve('project')).rejects.toThrow(/not resolved for project/)
    await expect(
      rpc('fs.resolve', { projectId, path: '.', sessionId: s.id }),
    ).rejects.toThrow()
  })
})
