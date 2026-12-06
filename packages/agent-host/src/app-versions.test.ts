import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RpcMethods, type AppVersions, type ToolName } from '@cc/protocol'
import type { AgentAdapter } from './adapters/contract.js'
import { ExternalApps } from './apps/external/runtime.js'
import { PROJECT_APPS, plantApp } from './apps/external/test-helpers.js'
import { MANIFEST_FILE, MANIFEST_VERSION } from './apps/external/manifest.js'
import { Store } from './dev-services/store.js'
import { createRpcHandler } from './rpc.js'
import { HostSessionManager } from './host-session-manager.js'
import { fixtureGit, removeTree, tempRoot } from './temp-dir.test-helpers.js'

/**
 * App versions — from the RPC door (M4 E-1). For a project app, git is the version history, so
 * the host's core reads and shows **only the commits that touched that app's folder** (restoring
 * is done with git). For a user-folder app, versions are the runtime's snapshots. A real
 * repository (git init), a real runtime.
 */

let root = ''
let repo = ''
let store: Store
let rt: ExternalApps
let mgr: HostSessionManager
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
  mgr = new HostSessionManager(store, adapters, () => {})
  rt = new ExternalApps({ projects: () => store.projects.projectRoots(), dataRoot: join(root, 'data'), reservedIds: [] })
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

describe('apps.versions', () => {
  it('a project app is the recent commits that touched its app folder — other commits are not mixed in', async () => {
    plantApp(join(repo, ...PROJECT_APPS), 'notes')
    git('add', '.')
    git('commit', '-qm', 'Add the notes app')
    writeFileSync(join(repo, 'README.md'), 'unrelated\n')
    git('add', '.')
    git('commit', '-qm', 'Unrelated change')
    writeFileSync(join(repo, '.centralu', 'apps', 'notes', 'server.mjs'), '// tweak\n')
    git('add', '.')
    git('commit', '-qm', 'Tweak the notes app')
    rt.refresh()

    const v = (await rpc('apps.versions', { appId: 'notes', projectId })) as AppVersions
    // The answer matches the protocol shape exactly — internal fields like a snapshot's fingerprint
    // do not leak through
    expect(RpcMethods['apps.versions'].result.safeParse(v).success).toBe(true)
    expect(v.kind).toBe('git')
    if (v.kind !== 'git') return
    expect(v.repo).toBe(true)
    expect(v.commits.map((c) => [c.subject, c.author])).toEqual([
      ['Tweak the notes app', 'Tester'],
      ['Add the notes app', 'Tester'],
    ])
    // Restoring is done with git — the host refuses
    await expect(rpc('apps.restoreVersion', { appId: 'notes', projectId, id: v.commits[1]!.sha })).rejects.toThrow(
      "A project app's versions are its git history; restore it with git",
    )
  })

  it('a non-repository project is repo: false with an empty list, and a user-folder app is snapshots', async () => {
    rmSync(join(repo, '.git'), { recursive: true, force: true })
    plantApp(join(repo, ...PROJECT_APPS), 'notes')
    plantApp(join(root, 'data', 'apps'), 'mine')
    rt.refresh()
    expect(await rpc('apps.versions', { appId: 'notes', projectId })).toEqual({ kind: 'git', repo: false, commits: [] })
    expect(await rpc('apps.versions', { appId: 'mine', projectId: null })).toEqual({ kind: 'snapshots', snapshots: [] })
    // If a snapshot version was taken, that entry carries only the protocol's fields (the full
    // fingerprint stays inside the host)
    await rt.call({ projectId: null, appId: 'mine' }, 'echo', { text: 'x' }, { kind: 'view' }).catch(() => {})
    const snaps = (await rpc('apps.versions', { appId: 'mine', projectId: null })) as AppVersions
    expect(RpcMethods['apps.versions'].result.safeParse(snaps).success).toBe(true)
    if (snaps.kind === 'snapshots') for (const s of snaps.snapshots) expect(Object.keys(s).sort()).toEqual(['at', 'bytes', 'current', 'files', 'id', 'reason'])
  })

  /** A root app (#1141): the manifest at the project's own root */
  const rootManifest = () =>
    writeFileSync(
      join(repo, MANIFEST_FILE),
      JSON.stringify({ manifestVersion: MANIFEST_VERSION, id: 'board', name: 'Board', version: '1.0.0', description: 'd', server: { command: 'node', args: ['x.mjs'] }, secrets: ['TOKEN'] }),
    )

  it("a root app in a repository is the repository's recent commits — its folder is the whole project", async () => {
    rootManifest()
    git('add', '.')
    git('commit', '-qm', 'Make the project an app')
    writeFileSync(join(repo, 'README.md'), 'anything\n')
    git('add', '.')
    git('commit', '-qm', 'Change the project')
    rt.refresh()
    const v = (await rpc('apps.versions', { appId: 'board', projectId })) as AppVersions
    expect(v).toMatchObject({ kind: 'git', repo: true })
    if (v.kind === 'git') expect(v.commits.map((c) => c.subject)).toEqual(['Change the project', 'Make the project an app'])
  })

  it('a root app outside git is the copies Centralu keeps, like a user-folder app', async () => {
    rmSync(join(repo, '.git'), { recursive: true, force: true })
    rootManifest()
    rt.refresh()
    expect(await rpc('apps.versions', { appId: 'board', projectId })).toEqual({ kind: 'snapshots', snapshots: [] })
  })

  it("deleting the project forgets its apps' secrets, as it does their grants (#1141)", async () => {
    rootManifest()
    rt.refresh()
    mgr.apps.useExternalApps(rt)
    rt.updateSecret({ projectId, appId: 'board' }, 'TOKEN', 'secret-value')
    await rpc('projects.delete', { projectId })
    await rpc('projects.add', { path: repo })
    rt.refresh()
    // The folder registered again is a new project: nothing of the deleted one's secrets reaches it, nor stays in the file
    expect(readFileSync(join(root, 'data', 'app-secrets.json'), 'utf8')).not.toContain('secret-value')
  })
})
