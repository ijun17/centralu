import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RpcMethods, type AppVersions, type ToolName } from '@cc/protocol'
import type { AgentAdapter } from './adapters/contract.js'
import { Miniapps, MANIFEST_FILE, MANIFEST_VERSION } from './miniapps/miniapps.test-helpers.js'
import { PROJECT_MINIAPPS, plantMiniapp } from './miniapps/runtime/test-helpers.js'
import { Store } from './dev-services/store.js'
import { trustedProject } from './sessions/trusted-project.test-helpers.js'
import { createRpcHandler } from './rpc.js'
import { testHost, type TestHost } from './test-host.js'
import { fixtureGit, removeTree, tempRoot } from './temp-dir.test-helpers.js'

let root = ''
let repo = ''
let store: Store
let rt: Miniapps
let mgr: TestHost
let rpc: ReturnType<typeof createRpcHandler>
let projectId = ''

const git = (...args: string[]) => fixtureGit(repo, ['-c', 'user.name=Tester', ...args])

beforeEach(async () => {
  root = tempRoot('cc-app-versions-')
  repo = join(root, 'repo')
  mkdirSync(join(root, 'data'))
  fixtureGit(root, ['init', '-q', '-b', 'main', repo])
  store = new Store()
  const adapters = new Map<ToolName, AgentAdapter>()
  mgr = testHost(store, adapters, () => {})
  rt = new Miniapps({ projects: () => store.projects.projectRoots(), dataRoot: join(root, 'data'), reservedIds: [] })
  rpc = createRpcHandler(mgr, adapters, { externalApps: rt })
  projectId = ((await rpc('projects.add', { path: repo })) as { id: string }).id
  await rpc('projects.setTrusted', { projectId, trusted: true })
})

afterEach(async () => {
  await mgr.tenure.disposeAll()
  await rt.dispose()
  store.close()
  await removeTree(root)
})

describe('miniapps.versions', () => {
  it('a project app is the recent commits that touched its app folder — other commits are not mixed in', async () => {
    plantMiniapp(join(repo, ...PROJECT_MINIAPPS), 'notes')
    git('add', '.')
    git('commit', '-qm', 'Add the notes mini app')
    writeFileSync(join(repo, 'README.md'), 'unrelated\n')
    git('add', '.')
    git('commit', '-qm', 'Unrelated change')
    writeFileSync(join(repo, '.centralu', 'miniapps', 'notes', 'server.mjs'), '// tweak\n')
    git('add', '.')
    git('commit', '-qm', 'Tweak the notes mini app')
    rt.refresh()

    const v = (await rpc('miniapps.versions', { appId: 'notes', projectId })) as AppVersions
    expect(RpcMethods['miniapps.versions'].result.safeParse(v).success).toBe(true)
    expect(v.kind).toBe('git')
    if (v.kind !== 'git') return
    expect(v.repo).toBe(true)
    expect(v.commits.map((c) => [c.subject, c.author])).toEqual([
      ['Tweak the notes mini app', 'Tester'],
      ['Add the notes mini app', 'Tester'],
    ])
    await expect(rpc('miniapps.restoreVersion', { appId: 'notes', projectId, id: v.commits[1]!.sha })).rejects.toThrow(
      "A project mini app's versions are its git history; restore it with git",
    )
    await rpc('projects.setTrusted', { projectId, trusted: false })
    await expect(rpc('miniapps.versions', { appId: 'notes', projectId })).rejects.toThrow(/is not trusted, so reading its history is refused/)
  })

  it('a non-repository project is repo: false with an empty list, and a root app outside a repository is snapshots', async () => {
    rmSync(join(repo, '.git'), { recursive: true, force: true })
    plantMiniapp(join(repo, ...PROJECT_MINIAPPS), 'notes')
    const mine = (await trustedProject(rpc, plantMiniapp(join(root, 'own'), 'mine'))).id
    rt.refresh()
    expect(await rpc('miniapps.versions', { appId: 'notes', projectId })).toEqual({ kind: 'git', repo: false, commits: [] })
    expect(await rpc('miniapps.versions', { appId: 'mine', projectId: mine })).toEqual({ kind: 'snapshots', snapshots: [] })
    await rt.call({ projectId: mine, appId: 'mine' }, 'echo', { text: 'x' }, { kind: 'view' }).catch(() => {})
    const snaps = (await rpc('miniapps.versions', { appId: 'mine', projectId: mine })) as AppVersions
    expect(RpcMethods['miniapps.versions'].result.safeParse(snaps).success).toBe(true)
    if (snaps.kind === 'snapshots') for (const s of snaps.snapshots) expect(Object.keys(s).sort()).toEqual(['at', 'bytes', 'current', 'files', 'id', 'reason'])
  })

  const rootManifest = () =>
    writeFileSync(
      join(repo, MANIFEST_FILE),
      JSON.stringify({ manifestVersion: MANIFEST_VERSION, id: 'board', name: 'Board', version: '1.0.0', description: 'd', server: { command: 'node', args: ['x.mjs'] }, secrets: ['TOKEN'] }),
    )

  it("a root app in a repository is the repository's recent commits — its folder is the whole project", async () => {
    rootManifest()
    git('add', '.')
    git('commit', '-qm', 'Make the project a mini app')
    writeFileSync(join(repo, 'README.md'), 'anything\n')
    git('add', '.')
    git('commit', '-qm', 'Change the project')
    rt.refresh()
    const v = (await rpc('miniapps.versions', { appId: 'board', projectId })) as AppVersions
    expect(v).toMatchObject({ kind: 'git', repo: true })
    if (v.kind === 'git') expect(v.commits.map((c) => c.subject)).toEqual(['Change the project', 'Make the project a mini app'])
  })

  it('a root app outside git is the copies Centralu keeps, like a user-folder app', async () => {
    rmSync(join(repo, '.git'), { recursive: true, force: true })
    rootManifest()
    rt.refresh()
    expect(await rpc('miniapps.versions', { appId: 'board', projectId })).toEqual({ kind: 'snapshots', snapshots: [] })
  })

  it("deleting the project forgets its apps' secrets, as it does their grants (#1141)", async () => {
    rootManifest()
    rt.refresh()
    mgr.apps.attachRuntime(rt)
    rt.updateSecret({ projectId, appId: 'board' }, 'TOKEN', 'secret-value')
    await rpc('projects.delete', { projectId })
    await rpc('projects.add', { path: repo })
    rt.refresh()
    expect(readFileSync(join(root, 'data', 'app-secrets.json'), 'utf8')).not.toContain('secret-value')
  })
})
