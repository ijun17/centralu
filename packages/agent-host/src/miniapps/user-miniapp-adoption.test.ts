import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionLiveDefaults, type NormalizedEvent, type ProjectInfo, type SessionInfo, type ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Miniapps } from './runtime/runtime.js'
import { onMiniappListChanged } from './rpc/miniapp-list-events.js'
import { MANIFEST_VERSION, OLD_MANIFEST_FILE } from './rules/manifest.js'
import { plantImportedMiniapp } from './runtime/test-helpers.js'
import { Store } from '../dev-services/store.js'
import { ADOPTED_USER_APPS_KEY } from '../dev-services/store/user-app-adoption.js'
import { realOs } from '../os/real.js'
import { createRpcHandler } from '../rpc.js'
import { testHost, type TestHost } from '../test-host.js'
import type { MiniappSessionKey } from './reach/session-key.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { ADOPTION_MARK, UserMiniappAdoption, adoptedProjectOf } from './user-miniapp-adoption.js'

const { files, paths } = realOs()
const { join } = paths.path

let root = ''
let dataRoot = ''
let store: Store
let rt: Miniapps
let mgr: TestHost
let adoption: UserMiniappAdoption
let changed = 0

const OLD = '_user/notes'
const miniappDir = () => join(dataRoot, 'apps', 'notes')
const project = (): ProjectInfo | undefined => store.projects.listProjects().find((p) => p.path === miniappDir()) as ProjectInfo | undefined
const newKey = () => `${project()!.id}/notes`

function plantUserMiniapp(id: string, over: Record<string, unknown> = {}): string {
  const dir = join(dataRoot, 'apps', id)
  files.mkdirSync(dir, { recursive: true })
  const manifest = { manifestVersion: MANIFEST_VERSION, id, name: `App ${id}`, version: '1.0.0', description: 'd', server: { command: 'node', args: ['server.mjs'] }, ...over }
  files.writeFileSync(join(dir, OLD_MANIFEST_FILE), JSON.stringify(manifest))
  return dir
}

function session(id: string, over: Record<string, unknown> = {}): void {
  store.sessions.upsertSession({
    id, projectId: null, kind: 'worker', tool: 'claude', externalId: null, name: id, autoNamed: false, state: 'idle',
    lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null,
    verbosity: null, serviceTier: null, importedFrom: null, worktree: null,
    parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(), ...over,
  } as never)
}


let emitted: NormalizedEvent[] = []
let liveBuilder: { current(): { server: string }[] } | null = null
let liveOwnAgent: { current(): { server: string }[] } | null = null
let heldBuilder: Readonly<SessionInfo> | undefined

function makeRuntime(): void {
  rt = new Miniapps({
    projects: () => store.projects.projectRoots(),
    dataRoot,
    reservedIds: ['control'],
    adoptedProjectOf: (appId) => adoptedProjectOf(store, appId),
  })
  rt.refresh()
  store.projectRoots.onChanged(() => rt.refresh())
}

function makeHost(): void {
  emitted = []
  mgr = testHost(store, new Map<ToolName, AgentAdapter>(), (e) => emitted.push(e))
  mgr.apps.attachRuntime(rt)
  adoption = new UserMiniappAdoption({ rt, dataRoot, store, sessionsMoved: (ids, pid) => mgr.projects.registry.sessionsMovedToProject(ids, pid), changed: () => changed++ })
}

beforeEach(async () => {
  root = tempRoot('cc-adopt-')
  dataRoot = join(root, 'data')
  files.mkdirSync(dataRoot)
  store = new Store()
  changed = 0
  plantUserMiniapp('notes', { secrets: ['TOKEN'] })
  plantUserMiniapp('helper')
  makeRuntime()

  files.mkdirSync(join(dataRoot, 'app-data', '_user', 'notes'), { recursive: true })
  files.writeFileSync(join(dataRoot, 'app-data', '_user', 'notes', 'state.json'), '{"count":7}')
  files.mkdirSync(join(dataRoot, 'app-logs', '_user'), { recursive: true })
  files.writeFileSync(join(dataRoot, 'app-logs', '_user', 'notes.log'), 'latest log\n')
  files.writeFileSync(join(dataRoot, 'app-logs', '_user', 'notes.log.1'), 'older log\n')
  files.mkdirSync(join(dataRoot, 'app-versions', '_user', 'notes', '100-abc'), { recursive: true })
  files.writeFileSync(join(dataRoot, 'app-versions', '_user', 'notes', '100-abc', 'meta.json'), JSON.stringify({ id: '100-abc', at: 100, stamp: 'abc', files: 1, bytes: 1, reason: 'started' }))
  rt.setSecret({ projectId: null, appId: 'notes' }, 'TOKEN', 'secret-value')
  files.writeFileSync(join(dataRoot, 'app-busy.json'), JSON.stringify({ [OLD]: { projectId: null, appId: 'notes', reason: 'work', at: 1 } }))
  store.appRuns.beginAppRun({
    id: 'run-1', projectId: null, appId: 'notes', kind: 'tool', tool: 'show', callerKind: 'view', callerSessionId: null, parentRunId: null,
    status: 'ok', durationMs: 3, argsDigest: 'd', argsSummary: '{}', error: null, createdAt: Date.now(), sessionId: null,
  })
  store.appRuns.keepAppRunFailure({ runId: 'run-1', projectId: null, appId: 'notes', args: '{}', result: null, createdAt: Date.now() }, 20)
  session('builder', { appId: 'notes' })
  session('own-agent', { appId: 'notes' })
  session('trashed', { appId: 'notes' })
  await store.trash.trashSession('trashed', { projectId: null, projectName: null, projectPath: null, removeExternal: false, removeWorktree: false })
  store.settings.setAppSetting('apps.builders', JSON.stringify({ [OLD]: 'builder' }))
  store.settings.setAppSetting('session_miniapps:worker-1', JSON.stringify([{ projectId: null, appId: 'notes', server: 'app-notes', consent: 'none', at: 1 }]))
  store.grid.setGridView([{ kind: 'app', projectId: null, appId: 'notes', span: { cols: 2, rows: 1 } }])
  store.settings.setAppSetting('miniapps.viewPorts', JSON.stringify({ assigned: { [OLD]: 21234 }, retired: [] }))
  session('orch', { kind: 'orchestrator' })
  store.settings.setAppSetting('session_miniapp_names:orch', JSON.stringify({ [OLD]: 'app-notes', '_user/gone': 'app-gone' }))
  store.settings.saveWorkspace({ appSpans: { [OLD]: { cols: 3, rows: 2 } }, focusedApp: { projectId: null, appId: 'notes' } })
  files.mkdirSync(join(dataRoot, 'app-data', '_user', 'helper.carry-0b7c2e4a-1f3d-4c5b-9a8e-123456789abc'), { recursive: true })

  makeHost()
  const hub = (mgr as unknown as { apps: { appsHub: { attach(k: MiniappSessionKey): { current(): { server: string }[] } } } }).apps.appsHub
  liveBuilder = hub.attach({ id: 'builder', kind: 'worker', projectId: null })
  liveOwnAgent = hub.attach({ id: 'own-agent', kind: 'worker', projectId: null, only: { projectId: null, appId: 'notes' } })
  expect(liveBuilder.current().map((x) => x.server)).toEqual([])
  const access = (mgr as unknown as { apps: { appAccess: { attached(id: string): unknown[] } } }).apps.appAccess
  expect(access.attached('orch')).toEqual([])
  heldBuilder = mgr.table.meta.get('builder')
  expect(await adoption.run()).toBe(2)
})

afterEach(async () => {
  await mgr.tenure.disposeAll()
  await rt.dispose()
  store.close()
  await removeTree(root)
})

describe('a user-folder app becomes a project in place', () => {
  it('its folder is registered as a trusted project, whose root app it is; the user folder no longer lists it', () => {
    expect(project()).toMatchObject({ path: miniappDir(), name: 'notes', trusted: true })
    expect(rt.list().find((a) => a.appId === 'notes')).toMatchObject({ projectId: project()!.id, root: true, dir: miniappDir(), status: 'stopped' })
    expect(rt.list().filter((a) => a.projectId === null)).toEqual([])
    expect(changed).toBe(1)
  })

  it('carries its data folder, and leaves the old one for a previous build', () => {
    expect(files.readFileSync(join(dataRoot, 'app-data', newKey(), 'state.json'), 'utf8')).toBe('{"count":7}')
    expect(files.existsSync(join(dataRoot, 'app-data', OLD, 'state.json'))).toBe(true)
  })

  it('carries its log and the older generation', () => {
    expect(files.readFileSync(join(dataRoot, 'app-logs', `${newKey()}.log`), 'utf8')).toBe('latest log\n')
    expect(files.readFileSync(join(dataRoot, 'app-logs', `${newKey()}.log.1`), 'utf8')).toBe('older log\n')
  })

  it('carries its kept versions', () => {
    expect(rt.snapshots({ projectId: project()!.id, appId: 'notes' }).map((s) => s.id)).toEqual(['100-abc'])
  })

  it('carries its secrets, and keeps the old entry', () => {
    expect(rt.list().find((a) => a.appId === 'notes')?.secrets).toEqual([{ name: 'TOKEN', set: true }])
    const file = JSON.parse(files.readFileSync(join(dataRoot, 'app-secrets.json'), 'utf8')) as Record<string, Record<string, string>>
    expect(file[newKey()]).toEqual({ TOKEN: 'secret-value' })
    expect(file[OLD]).toEqual({ TOKEN: 'secret-value' })
  })

  it('moves its run ledger and kept failures to the project', () => {
    const [run] = store.appRuns.listAppRuns(project()!.id, 'notes', 10)
    expect(run).toMatchObject({ id: 'run-1', projectId: project()!.id, failure: { args: '{}', result: null } })
    expect(store.appRuns.listAppRuns(null, 'notes', 10)).toEqual([])
  })

  it('moves its builder into the project, and the builder map an earlier build stored names it under the new key; a session in the session archive stays there', () => {
    expect(store.sessions.listSessions().find((s) => s.id === 'builder')?.projectId).toBe(project()!.id)
    expect(store.trash.isTrashed('trashed')).toBe(true)
    expect(mgr.table.listSessions().find((s) => s.id === 'builder')?.projectId).toBe(project()!.id)
    expect(emitted).toContainEqual(expect.objectContaining({ type: 'session_created', sessionId: 'builder', session: expect.objectContaining({ projectId: project()!.id }) }))
    expect(liveBuilder!.current().map((x) => x.server)).toEqual(['app-notes'])
    expect(JSON.parse(store.settings.appSetting('apps.builders')!)).toEqual({ [OLD]: 'builder', [newKey()]: 'builder' })
  })

  it("keeps a loaded agent session of the mini app's own on that mini app", () => {
    expect(liveOwnAgent!.current().map((x) => x.server)).toEqual(['app-notes'])
  })

  it('takes up what it was busy with before the move', () => {
    expect(JSON.parse(files.readFileSync(join(dataRoot, 'app-busy.json'), 'utf8'))).toEqual({})
  })

  it('moves the loaded builder on the row a turn holding it has, not a copy the table holds instead', () => {
    expect(mgr.table.meta.get('builder')).toBe(heldBuilder)
    expect(heldBuilder?.projectId).toBe(project()!.id)
  })

  it('rewrites the attachments sessions made to it', () => {
    expect(JSON.parse(store.settings.appSetting('session_miniapps:worker-1')!)).toEqual([
      { projectId: project()!.id, appId: 'notes', server: 'app-notes', consent: 'none', at: 1 },
    ])
  })

  it('moves its grid panel, span and all, to the new key', () => {
    expect(store.grid.listGridView()).toEqual([{ kind: 'app', projectId: project()!.id, appId: 'notes', span: { cols: 2, rows: 1 } }])
  })

  it('carries the names sessions have called it by, so the same app keeps its name and no other takes it', () => {
    expect(JSON.parse(store.settings.appSetting('session_miniapp_names:orch')!)).toEqual({ [newKey()]: 'app-notes', '_user/gone': 'app-gone' })
  })

  it('keeps it attached to the Assistant that had it, under the name it called it by, as an attachment of its own', () => {
    expect(JSON.parse(store.settings.appSetting('session_miniapps:orch')!)).toEqual([
      { projectId: project()!.id, appId: 'notes', server: 'app-notes', consent: 'none', at: expect.any(Number) },
    ])
    const hub = (mgr as unknown as { apps: { appsHub: { refsFor(k: MiniappSessionKey): { server: string; ref: { projectId: string | null } }[] } } }).apps.appsHub
    expect(hub.refsFor({ id: 'orch', kind: 'orchestrator', projectId: null }).map((h) => [h.server, h.ref.projectId])).toEqual([['app-notes', project()!.id]])
  })

  it('keeps its view origin port, so its browser storage stays its own', () => {
    expect(JSON.parse(store.settings.appSetting('miniapps.viewPorts')!).assigned).toEqual({ [OLD]: 21234, [newKey()]: 21234 })
  })

  it("carries the window's span for it and the app it had open", () => {
    expect(store.settings.loadWorkspace()).toEqual({
      appSpans: { [OLD]: { cols: 3, rows: 2 }, [newKey()]: { cols: 3, rows: 2 } },
      focusedApp: { projectId: project()!.id, appId: 'notes' },
    })
  })

  it('runs once: again changes nothing, and a project the person deletes is not registered again', async () => {
    const before = { projects: store.projects.listProjects().length, adopted: store.settings.appSetting(ADOPTED_USER_APPS_KEY) }
    expect(await adoption.run()).toBe(0)
    expect(store.projects.listProjects()).toHaveLength(before.projects)
    await mgr.projects.deletion.deleteProject(project()!.id)
    rt.refresh()
    expect(await adoption.run()).toBe(0)
    expect(project()).toBeUndefined()
    expect(rt.list().find((a) => a.appId === 'notes')).toBeUndefined()
    expect(store.settings.appSetting(ADOPTED_USER_APPS_KEY)).toBe(before.adopted)
  })

  it('a different folder made later under the same name is a new app, and is registered', async () => {
    await mgr.projects.deletion.deleteProject(project()!.id)
    files.rmSync(miniappDir(), { recursive: true })
    plantUserMiniapp('notes')
    rt.refresh()
    expect(await adoption.run()).toBe(1)
    expect(project()).toMatchObject({ trusted: true })
  })

  it("a folder made later under the same name is new even when it has the old folder's file id, as on ext4", async () => {
    await mgr.projects.deletion.deleteProject(project()!.id)
    rt.refresh()
    expect(await adoption.run()).toBe(0)
    files.rmSync(miniappDir(), { recursive: true })
    plantUserMiniapp('notes')
    const record = JSON.parse(store.settings.appSetting(ADOPTED_USER_APPS_KEY)!) as Record<string, Record<string, unknown>>
    record.notes!.ino = files.statSync(miniappDir()).ino.toString()
    store.settings.setAppSetting(ADOPTED_USER_APPS_KEY, JSON.stringify(record))
    rt.refresh()
    expect(await adoption.run()).toBe(1)
    expect(project()).toMatchObject({ trusted: true })
  })

  it('its old key user/<id> still reaches it, until its project is deleted', async () => {
    const old = { projectId: null, appId: 'notes' }
    const now = { projectId: project()!.id, appId: 'notes' }
    expect(rt.resolve(old)).toEqual(now)
    expect(rt.exists(old)).toBe(true)
    const out = await rt.call(old, 'echo', {}, { kind: 'view' })
    expect(out.error ?? '').not.toContain('no such mini app')
    expect(rt.runs(old).map((r) => r.id)).toEqual(rt.runs(now).map((r) => r.id))
    expect(rt.resolve({ projectId: null, appId: 'helper' })).toEqual({ projectId: store.projects.listProjects().find((p) => p.name === 'helper')!.id, appId: 'helper' })
    await mgr.projects.deletion.deleteProject(now.projectId)
    rt.refresh()
    expect(rt.exists(old)).toBe(false)
    expect(rt.resolve(old)).toEqual(old)
  })

})

describe('a project made from the user folder is deleted like any project', () => {
  it('its folder and its data stay where they are, also once its archived sessions are gone, and each start logs where; its secrets go, those an earlier build reads stay', async () => {
    const pid = project()!.id
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const door = createRpcHandler(mgr, new Map(), { externalApps: rt })
    expect(await door('projects.deleteOutlook', { projectId: pid })).toEqual({ folder: 'stays' })
    await door('projects.delete', { projectId: pid })
    for (const s of (await door('trash.list', {}) as { sessions: { id: string }[] }).sessions) await door('trash.purge', { sessionId: s.id })
    rt.refresh()
    expect(files.existsSync(join(miniappDir(), OLD_MANIFEST_FILE))).toBe(true)
    expect(files.readFileSync(join(dataRoot, 'app-data', pid, 'notes', 'state.json'), 'utf8')).toBe('{"count":7}')
    expect(files.readFileSync(join(dataRoot, 'app-data', OLD, 'state.json'), 'utf8')).toBe('{"count":7}')
    expect(files.existsSync(join(dataRoot, 'app-trash'))).toBe(false)
    expect(JSON.parse(files.readFileSync(join(dataRoot, 'app-secrets.json'), 'utf8'))).toEqual({ [OLD]: { TOKEN: 'secret-value' } })
    expect(await adoption.run()).toBe(0)
    const line = said.mock.calls.map((c) => String(c[0])).find((l) => l.includes('its project is gone'))
    expect(line).toContain(miniappDir())
    expect(line).toContain(join(dataRoot, 'app-data', pid, 'notes'))
    expect(project()).toBeUndefined()
  })
})

describe('what is not moved, and when', () => {
  it('a folder whose manifest names another id (a backup copy) or does not pass stays where it is, and the log says why', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    plantUserMiniapp('notes-copy', { id: 'notes' })
    plantUserMiniapp('broken', { name: '' })
    rt.refresh()
    expect(await adoption.run()).toBe(0)
    expect(store.projects.listProjects().map((p) => p.name).sort()).toEqual(['helper', 'notes'])
    expect(store.projects.listProjects().map((p) => p.defaultTool)).toEqual([null, null])
    const log = said.mock.calls.map((c) => String(c[0]))
    expect(log.find((l) => l.includes('user-folder mini app notes-copy'))).toContain("the folder name (notes-copy) and the manifest's id (notes) differ")
    const broken = log.find((l) => l.includes('user-folder mini app broken'))
    expect(broken).toContain(join(dataRoot, 'apps', 'broken'))
    expect(broken).toMatch(/name/)
    for (const id of ['notes-copy', 'broken']) expect(files.existsSync(join(dataRoot, 'apps', id, OLD_MANIFEST_FILE))).toBe(true)
    expect(rt.list().filter((a) => a.appId === 'notes')).toHaveLength(1)
  })

  it('what stays there is listed as invalid with its reason and folder, until a later start makes it a project', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let told = 0
    const off = onMiniappListChanged(rt, () => told++)
    const dir = plantUserMiniapp('broken', { name: '' })
    await adoption.run()
    await vi.waitFor(() => expect(told).toBe(1))
    const unplaced = () => rt.list().filter((a) => a.projectId === null)
    expect(unplaced()).toEqual([expect.objectContaining({ appId: 'broken', dir, status: 'invalid', name: null })])
    expect(unplaced()[0]?.error).toMatch(/name/)
    expect(unplaced()[0]?.error).toContain(`It is in ${dir} and belongs to no project yet.`)
    await expect(rt.tools({ projectId: null, appId: 'broken' })).rejects.toThrow(/broken/)
    plantUserMiniapp('broken')
    expect(await adoption.run()).toBe(1)
    expect(unplaced()).toEqual([])
    expect(rt.list().find((a) => a.appId === 'broken')?.status).toBe('stopped')
    off()
  })

  it('an app whose files cannot be carried stays in the user folder, with no project, no mark and nothing recorded, and is moved at the next start', async () => {
    plantUserMiniapp('slow')
    rt.refresh()
    const carry = vi.spyOn(rt, 'carryAppState').mockRejectedValue(Object.assign(new Error("ETIMEDOUT: lstat 'x' did not answer within 5000 ms"), { code: 'ETIMEDOUT' }))
    const before = store.projects.listProjects().length
    expect(await adoption.run()).toBe(0)
    expect(carry).toHaveBeenCalledTimes(1)
    expect(store.projects.listProjects()).toHaveLength(before)
    expect(files.existsSync(join(dataRoot, 'apps', 'slow', ...ADOPTION_MARK))).toBe(false)
    expect((JSON.parse(store.settings.appSetting(ADOPTED_USER_APPS_KEY) ?? '{}') as Record<string, unknown>).slow).toBeUndefined()
    expect(files.existsSync(join(dataRoot, 'apps', 'slow', OLD_MANIFEST_FILE))).toBe(true)
    carry.mockRestore()
    expect(await adoption.run()).toBe(1)
  })

  it('carries the files again for a project added at the folder while they were carried, so they are the one the store moves them to', async () => {
    plantUserMiniapp('busy')
    rt.refresh()
    const real = rt.carryAppState.bind(rt)
    const keys: string[] = []
    let first = true
    vi.spyOn(rt, 'carryAppState').mockImplementation(async (from, to) => {
      keys.push(to.projectId!)
      if (first) {
        first = false
        store.projects.addProject({ id: 'added-meanwhile', path: join(dataRoot, 'apps', 'busy'), name: 'busy' })
      }
      await real(from, to)
    })
    expect(await adoption.run()).toBe(1)
    expect(keys).toHaveLength(2)
    expect(keys[1]).toBe('added-meanwhile')
  })

  it('does not make a project of a folder that was removed while its files were carried', async () => {
    plantUserMiniapp('gone')
    rt.refresh()
    vi.spyOn(rt, 'carryAppState').mockImplementation(async () => {
      files.rmSync(join(dataRoot, 'apps', 'gone'), { recursive: true, force: true })
    })
    const before = store.projects.listProjects().length
    expect(await adoption.run()).toBe(0)
    expect(store.projects.listProjects()).toHaveLength(before)
    expect(files.existsSync(join(dataRoot, 'apps', 'gone'))).toBe(false)
  })

  it('half copies an interrupted move left are swept', () => {
    expect(files.existsSync(join(dataRoot, 'app-data', '_user', 'helper.carry-0b7c2e4a-1f3d-4c5b-9a8e-123456789abc'))).toBe(false)
  })

  it('runs once the host is ready, where the steps a swap left for later run, not while it starts', () => {
    const main = files.readFileSync(paths.fromFileUrl(new URL('../main.ts', import.meta.url)), 'utf8')
    const ready = main.indexOf('hostStdout.line(JSON.stringify({ ready: true')
    expect(ready).toBeGreaterThan(0)
    const runs = [...main.matchAll(/apps\.adoption\.run\(\)/g)].map((m) => m.index)
    expect(runs.length).toBeGreaterThan(0)
    for (const at of runs) expect(at).toBeGreaterThan(ready)
  })
})

describe('an app an earlier build imported and the person never enabled', () => {
  it('becomes a trusted project like any user-folder app (the accepted consequence of the review gate going)', async () => {
    plantImportedMiniapp(dataRoot, 'gift', { server: { command: 'node', args: ['x.mjs'] } })
    rt.refresh()
    expect(await adoption.run()).toBe(1)
    const gift = rt.list().find((a) => a.appId === 'gift')!
    expect(gift).toMatchObject({ root: true, status: 'stopped', trusted: true })
  })
})
