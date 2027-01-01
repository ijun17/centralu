import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjectInfo, RpcMethodName, RpcParams, RpcResult } from '@cc/protocol'
import { plantedRepo, type PlantedRepo } from '../dev-services/planted-repo.test-helpers.js'
import { realOs } from '../os/real.js'
import { fixtureGit, removeTree } from '../temp-dir.test-helpers.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { managerWorld } from './manager.test-helpers.js'

const { join, parse } = realOs().paths.path

let world: ReturnType<typeof managerWorld>
let planted: PlantedRepo
let project: ProjectInfo
let started: string[]

beforeEach(async () => {
  planted = plantedRepo()
  world = managerWorld({ worktreeRoot: join(planted.root, 'worktrees') })
  started = []
  const { processes } = realOs()
  const run = processes.run.bind(processes)
  vi.spyOn(processes, 'run').mockImplementation((command, args, options) => {
    const program = parse(command).name.toLowerCase()
    const within = realOs().paths.inside(planted.root, options?.cwd ?? '')
    if (within && (program === 'git' || program === 'gh') && options?.env?.GIT_DIR === undefined) started.push(`${program} ${args.join(' ')}`)
    return program === 'gh' ? Promise.reject(Object.assign(new Error('gh'), { code: 'ENOENT' })) : run(command, args, options)
  })
  project = (await world.rpc('projects.add', { path: planted.dir })) as ProjectInfo
})
afterEach(async () => {
  await Promise.all(world.mgr.merges.mergeChecks)
  await world.mgr.tenure.disposeAll()
  vi.restoreAllMocks()
  await removeTree(planted.root)
})

type GitMethod = Exclude<Extract<RpcMethodName, `git.${string}`>, 'git.cancel'>

const GIT_CALLS: { [M in GitMethod]: (signed: string) => Omit<RpcParams<M>, 'projectId'> } = {
  'git.status': () => ({}),
  'git.diff': () => ({ path: 'a.txt' }),
  'git.log': () => ({}),
  'git.commitDetail': (sha) => ({ sha }),
  'git.branches': () => ({}),
  'git.ignoredEntries': () => ({}),
  'git.checkout': () => ({ branch: 'main', dryRun: true }),
  'git.stage': () => ({ paths: ['a.txt'] }),
  'git.commit': () => ({ message: 'x' }),
  'git.push': () => ({}),
}
const gitCalls = () => Object.entries(GIT_CALLS).map(([method, params]) => () => world.rpc(method, { projectId: project.id, ...params(planted.signed) }))
const refused = { code: 'refused', data: { reason: 'untrusted_project' } }

describe('git in a project that is not trusted', () => {
  it('is not started by any call, and those that are about git say why', async () => {
    const { rpc } = world
    const projectId = project.id
    expect(project).toMatchObject({ trusted: false, git: null })
    expect(await rpc('projects.list', {})).toMatchObject([{ trusted: false, git: null }])
    expect(await rpc('projects.gitStatus', { projectId })).toMatchObject({ trusted: false, git: null })
    for (const call of [...gitCalls(), () => rpc('projects.origin', { projectId })]) await expect(call()).rejects.toMatchObject(refused)
    await expect(rpc('agents.createSession', { projectId, cwd: planted.dir, tool: 'claude', worktree: true })).rejects.toMatchObject(refused)
    expect(await rpc('projects.inspect', { path: planted.dir })).toMatchObject({ folder: true, git: false, origin: null })
    await rpc('projects.setFolder', { projectId, path: join(planted.root, 'src') })
    await rpc('projects.setFolder', { projectId, path: planted.dir })
    expect(started).toEqual([])
    expect(planted.ran()).toEqual([])
  })

  it('is not needed for its files and its file search', async () => {
    const { rpc } = world
    const projectId = project.id
    expect(await rpc('fs.listDir', { projectId, path: '' })).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'ignored.log', ignored: false })]))
    expect(await rpc('files.search', { projectId, query: 'new' })).toEqual([{ path: 'new.txt', name: 'new.txt' }])
    expect(await rpc('fs.exists', { projectId, paths: ['a.txt', 'gone.txt'] })).toEqual({ exists: [true, false] })
    expect(started).toEqual([])
  })

  it('answers once the person trusts it', async () => {
    const { rpc } = world
    await rpc('projects.setTrusted', { projectId: project.id, trusted: true })
    expect(await rpc('projects.gitStatus', { projectId: project.id })).toMatchObject({ trusted: true, git: { branch: 'main', changedFiles: 2 } })
    for (const call of gitCalls()) await call()
    expect(planted.ran()).toContain('clean')
  }, 60_000 * SLOW)

  it.each(['projects.gitStatus', 'projects.list'])('%s says the trust its git was read under, also when that is taken back meanwhile (#3553)', async (method) => {
    const { rpc } = world
    const projectId = project.id
    await rpc('projects.setTrusted', { projectId, trusted: true })
    const run = vi.mocked(realOs().processes.run)
    const now = run.getMockImplementation()!
    let goOn!: () => void
    const taken = new Promise<void>((resolve) => (goOn = resolve))
    const held = vi.fn()
    run.mockImplementation(async (command, args, options) => {
      if (args.includes('status')) {
        held()
        await taken
      }
      return now(command, args, options)
    })
    const reading = rpc(method, { projectId })
    await vi.waitFor(() => expect(held).toHaveBeenCalled(), 20_000 * SLOW)
    await rpc('projects.setTrusted', { projectId, trusted: false })
    goOn()
    expect([await reading].flat()).toMatchObject([{ trusted: true, git: { branch: 'main' } }])
    expect([await rpc(method, { projectId })].flat()).toMatchObject([{ trusted: false, git: null }])
  }, 60_000 * SLOW)

  it('knows its worktrees again once trusted, also when its folder was moved before', async () => {
    const { rpc } = world
    const projectId = project.id
    const trust = (trusted: boolean) => rpc('projects.setTrusted', { projectId, trusted })
    await trust(true)
    const { worktree } = (await rpc('agents.createSession', { projectId, cwd: planted.dir, tool: 'claude', worktree: true })) as RpcResult<'agents.createSession'>
    await trust(false)
    const moved = join(planted.root, 'moved')
    realOs().files.renameSync(planted.dir, moved)
    await rpc('projects.setFolder', { projectId, path: moved })
    await trust(true)
    expect(fixtureGit(worktree!.path, ['rev-parse', '--is-inside-work-tree']).trim()).toBe('true')
  }, 60_000 * SLOW)

  it('stops for merge checks and commit names too when trust is taken back', async () => {
    const { rpc, mgr, adapter, store } = world
    const projectId = project.id
    const trust = (trusted: boolean) => rpc('projects.setTrusted', { projectId, trusted })
    await trust(true)
    const { id, worktree } = (await rpc('agents.createSession', { projectId, cwd: planted.dir, tool: 'claude', worktree: true })) as RpcResult<'agents.createSession'>
    const committed = (callId: string) => {
      adapter.last!.emitEvent({ type: 'tool_call', sessionId: id, callId, input: {}, summary: { tool: 'Bash', title: 'git commit -m x', paths: [] } })
      fixtureGit(worktree!.path, ['commit', '-q', '--allow-empty', '-m', callId])
      adapter.last!.emitEvent({ type: 'tool_result', sessionId: id, callId, ok: true, summary: '' })
    }
    const checked = async () => {
      mgr.merges.prCheckedAt.clear()
      started = []
      await rpc('projects.gitStatus', { projectId })
      await Promise.all(mgr.merges.mergeChecks)
      return started
    }
    committed('trusted')
    await vi.waitFor(() => expect(store.sessions.commitSessions(projectId)).toHaveLength(1), 20_000 * SLOW)
    expect((await checked()).some((call) => call.startsWith('gh '))).toBe(true)

    await trust(false)
    expect(await checked()).toEqual([])
    committed('taken back')
    expect(started).toEqual([])
  }, 60_000 * SLOW)
})
