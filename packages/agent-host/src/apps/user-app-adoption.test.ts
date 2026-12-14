import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sessionLiveDefaults, type NormalizedEvent, type ProjectInfo, type SessionInfo, type ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { returnAppFiles } from './external/carry.js'
import { ExternalApps, MANIFEST_FILE } from './external/runtime.js'
import { MANIFEST_VERSION } from './external/manifest.js'
import { plantImportedApp } from './external/test-helpers.js'
import { Store } from '../dev-services/store.js'
import { ADOPTED_USER_APPS_KEY } from '../dev-services/store/user-app-adoption.js'
import { createRpcHandler } from '../rpc.js'
import { testHost, type TestHost } from '../test-host.js'
import type { AppSessionKey } from './session-apps.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { SLOW } from '../../../../tooling/test-timing.js'
import { ADOPTION_MARK, UserAppAdoption, adoptedProjectOf, adoptedUserApp } from './user-app-adoption.js'

let root = ''
let dataRoot = ''
let store: Store
let rt: ExternalApps
let mgr: TestHost
let adoption: UserAppAdoption
let changed = 0

const OLD = '_user/notes'
const appDir = () => join(dataRoot, 'apps', 'notes')
const project = (): ProjectInfo | undefined => store.projects.listProjects().find((p) => p.path === appDir()) as ProjectInfo | undefined
const newKey = () => `${project()!.id}/notes`

function plantUserApp(id: string, over: Record<string, unknown> = {}): string {
  const dir = join(dataRoot, 'apps', id)
  mkdirSync(dir, { recursive: true })
  const manifest = { manifestVersion: MANIFEST_VERSION, id, name: `App ${id}`, version: '1.0.0', description: 'd', server: { command: 'node', args: ['server.mjs'] }, ...over }
  writeFileSync(join(dir, MANIFEST_FILE), JSON.stringify(manifest))
  return dir
}

function session(id: string, over: Record<string, unknown> = {}): void {
  store.sessions.upsertSession({
    id, projectId: null, kind: 'worker', tool: 'claude', externalId: null, name: id, autoNamed: false, state: 'idle',
    lastReadSeq: 0, lastSeq: 0, createdAt: 1, waitingSince: null, live: false, model: null, effort: null,
    verbosity: null, serviceTier: null, permissionPreset: 'ask', importedFrom: null, worktree: null,
    parentSessionId: null, scopeSessionIds: null, roleAppend: null, appId: null, ...sessionLiveDefaults(), ...over,
  } as never)
}

const grant = (capability: string) => ({ capability, text: `may ${capability}`, decision: 'allow' as const, stamp: 'uses-1', decidedAt: 5 })

let emitted: NormalizedEvent[] = []
let liveBuilder: { current(): { server: string }[] } | null = null
let heldBuilder: Readonly<SessionInfo> | undefined

function makeRuntime(): void {
  rt = new ExternalApps({
    projects: () => store.projects.projectRoots(),
    dataRoot,
    reservedIds: ['control'],
    adoptedUserApp: (appId, dir) => adoptedUserApp(store, appId, dir),
    adoptedProjectOf: (appId) => adoptedProjectOf(store, appId),
  })
  rt.refresh()
  store.projectRoots.onChanged(() => rt.refresh())
}

function startHost(): void {
  emitted = []
  mgr = testHost(store, new Map<ToolName, AgentAdapter>(), (e) => emitted.push(e))
  mgr.apps.attachRuntime(rt)
  adoption = new UserAppAdoption({ rt, store, sessionsMoved: (ids, pid) => mgr.projects.registry.sessionsMovedToProject(ids, pid), changed: () => changed++ })
}

beforeEach(async () => {
  root = tempRoot('cc-adopt-')
  dataRoot = join(root, 'data')
  mkdirSync(dataRoot)
  store = new Store()
  changed = 0
  plantUserApp('notes', { secrets: ['TOKEN'] })
  plantUserApp('helper')
  makeRuntime()

  mkdirSync(join(dataRoot, 'app-data', '_user', 'notes'), { recursive: true })
  writeFileSync(join(dataRoot, 'app-data', '_user', 'notes', 'state.json'), '{"count":7}')
  mkdirSync(join(dataRoot, 'app-logs', '_user'), { recursive: true })
  writeFileSync(join(dataRoot, 'app-logs', '_user', 'notes.log'), 'latest log\n')
  writeFileSync(join(dataRoot, 'app-logs', '_user', 'notes.log.1'), 'older log\n')
  mkdirSync(join(dataRoot, 'app-versions', '_user', 'notes', '100-abc'), { recursive: true })
  writeFileSync(join(dataRoot, 'app-versions', '_user', 'notes', '100-abc', 'meta.json'), JSON.stringify({ id: '100-abc', at: 100, stamp: 'abc', files: 1, bytes: 1, reason: 'started' }))
  rt.updateSecret({ projectId: null, appId: 'notes' }, 'TOKEN', 'secret-value')
  store.permissions.putAppPermission(OLD, null, grant('agent:claude'))
  store.permissions.putAppPermission('_user/helper', null, grant(`app:${OLD}`))
  store.appRuns.beginAppRun({
    id: 'run-1', projectId: null, appId: 'notes', kind: 'tool', tool: 'show', callerKind: 'view', callerSessionId: null, parentRunId: null,
    status: 'ok', durationMs: 3, argsDigest: 'd', argsSummary: '{}', error: null, createdAt: Date.now(), sessionId: null,
  })
  store.appRuns.keepAppRunFailure({ runId: 'run-1', projectId: null, appId: 'notes', args: '{}', result: null, createdAt: Date.now() }, 20)
  session('builder', { appId: 'notes' })
  session('trashed', { appId: 'notes' })
  await store.trash.trashSession('trashed', { projectId: null, projectName: null, projectPath: null, removeExternal: false, removeWorktree: false })
  store.settings.setAppSetting('apps.builders', JSON.stringify({ [OLD]: 'builder' }))
  store.settings.setAppSetting('session_apps:worker-1', JSON.stringify([{ projectId: null, appId: 'notes', server: 'app-notes', consent: 'none', at: 1 }]))
  store.grid.setGridView([{ kind: 'app', projectId: null, appId: 'notes', span: { cols: 2, rows: 1 } }])
  store.settings.setAppSetting('apps.viewPorts', JSON.stringify({ assigned: { [OLD]: 21234 }, retired: [] }))
  session('orch', { kind: 'orchestrator' })
  store.settings.setAppSetting('session_app_names:orch', JSON.stringify({ [OLD]: 'app-notes', '_user/gone': 'app-gone' }))
  store.settings.saveWorkspace({ appSpans: { [OLD]: { cols: 3, rows: 2 } }, focusedApp: { projectId: null, appId: 'notes' } })
  mkdirSync(join(dataRoot, 'app-data', '_user', 'helper.carry-0b7c2e4a-1f3d-4c5b-9a8e-123456789abc'), { recursive: true })

  startHost()
  const hub = (mgr as unknown as { apps: { appsHub: { attach(k: AppSessionKey): { current(): { server: string }[] } } } }).apps.appsHub
  liveBuilder = hub.attach({ id: 'builder', kind: 'worker', projectId: null })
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
    expect(project()).toMatchObject({ path: appDir(), name: 'notes', trusted: true })
    expect(rt.list().find((a) => a.appId === 'notes')).toMatchObject({ projectId: project()!.id, root: true, dir: appDir(), status: 'stopped' })
    expect(rt.list().filter((a) => a.projectId === null)).toEqual([])
    expect(changed).toBe(1)
  })

  it('marks the projects it registered as folders of the user folder, and no other project', async () => {
    const ordinary = join(root, 'ordinary')
    mkdirSync(ordinary, { recursive: true })
    const door = createRpcHandler(mgr, new Map(), { externalApps: rt })
    await door('projects.add', { path: ordinary })
    const listed = (await door('projects.list', {})) as ProjectInfo[]
    expect(listed.find((x) => x.path === appDir())).toMatchObject({ name: 'notes', fromUserFolder: true })
    expect(listed.find((x) => x.name === 'helper')).toMatchObject({ fromUserFolder: true })
    expect(listed.find((x) => x.path === ordinary)).not.toHaveProperty('fromUserFolder')
    const first = project()!.id
    await door('projects.delete', { projectId: first })
    store.projects.addProject({ id: 'again', path: join(dataRoot, 'apps', 'NOTES'), name: 'notes' })
    expect(((await door('projects.list', {})) as ProjectInfo[]).find((x) => x.id === 'again')).toMatchObject({ fromUserFolder: true })
    store.projects.addProject({ id: 'inside', path: join(appDir(), 'sub'), name: 'sub' })
    expect(((await door('projects.list', {})) as ProjectInfo[]).find((x) => x.id === 'inside')).not.toHaveProperty('fromUserFolder')
    await door('projects.delete', { projectId: 'again' })
    expect(((await door('projects.list', {})) as ProjectInfo[]).find((x) => x.id === 'again')).toBeUndefined()
  })

  it('carries its data folder, and leaves the old one for a previous build', () => {
    expect(readFileSync(join(dataRoot, 'app-data', newKey(), 'state.json'), 'utf8')).toBe('{"count":7}')
    expect(existsSync(join(dataRoot, 'app-data', OLD, 'state.json'))).toBe(true)
  })

  it('carries its log and the older generation', () => {
    expect(readFileSync(join(dataRoot, 'app-logs', `${newKey()}.log`), 'utf8')).toBe('latest log\n')
    expect(readFileSync(join(dataRoot, 'app-logs', `${newKey()}.log.1`), 'utf8')).toBe('older log\n')
  })

  it('carries its kept versions', () => {
    expect(rt.snapshots({ projectId: project()!.id, appId: 'notes' }).map((s) => s.id)).toEqual(['100-abc'])
  })

  it('carries its secrets, and keeps the old entry', () => {
    expect(rt.list().find((a) => a.appId === 'notes')?.secrets).toEqual([{ name: 'TOKEN', set: true }])
    const file = JSON.parse(readFileSync(join(dataRoot, 'app-secrets.json'), 'utf8')) as Record<string, Record<string, string>>
    expect(file[newKey()]).toEqual({ TOKEN: 'secret-value' })
    expect(file[OLD]).toEqual({ TOKEN: 'secret-value' })
  })

  it('carries its grants, and the grants other apps hold to call it', () => {
    expect(store.permissions.listAppPermissions(newKey()).map((g) => g.capability)).toEqual(['agent:claude'])
    expect(store.permissions.listAppPermissions(OLD).map((g) => g.capability)).toEqual(['agent:claude'])
    expect(store.permissions.listAppPermissions(`${project2('helper')}/helper`).map((g) => g.capability).sort()).toEqual([`app:${OLD}`, `app:${newKey()}`].sort())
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

  it('moves the loaded builder on the row a turn holding it has, not a copy the table holds instead', () => {
    expect(mgr.table.meta.get('builder')).toBe(heldBuilder)
    expect(heldBuilder?.projectId).toBe(project()!.id)
  })

  it('rewrites the attachments sessions made to it', () => {
    expect(JSON.parse(store.settings.appSetting('session_apps:worker-1')!)).toEqual([
      { projectId: project()!.id, appId: 'notes', server: 'app-notes', consent: 'none', at: 1 },
    ])
  })

  it('moves its grid panel, span and all, to the new key', () => {
    expect(store.grid.listGridView()).toEqual([{ kind: 'app', projectId: project()!.id, appId: 'notes', span: { cols: 2, rows: 1 } }])
  })

  it('carries the names sessions have called it by, so the same app keeps its name and no other takes it', () => {
    expect(JSON.parse(store.settings.appSetting('session_app_names:orch')!)).toEqual({ [newKey()]: 'app-notes', '_user/gone': 'app-gone' })
  })

  it('keeps it attached to the Assistant that had it, under the name it called it by, as an attachment of its own', () => {
    expect(JSON.parse(store.settings.appSetting('session_apps:orch')!)).toEqual([
      { projectId: project()!.id, appId: 'notes', server: 'app-notes', consent: 'none', at: expect.any(Number) },
    ])
    const hub = (mgr as unknown as { apps: { appsHub: { refsFor(k: AppSessionKey): { server: string; ref: { projectId: string | null } }[] } } }).apps.appsHub
    expect(hub.refsFor({ id: 'orch', kind: 'orchestrator', projectId: null }).map((h) => [h.server, h.ref.projectId])).toEqual([['app-notes', project()!.id]])
  })

  it('keeps its view origin port, so its browser storage stays its own', () => {
    expect(JSON.parse(store.settings.appSetting('apps.viewPorts')!).assigned).toEqual({ [OLD]: 21234, [newKey()]: 21234 })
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
    rmSync(appDir(), { recursive: true })
    plantUserApp('notes')
    rt.refresh()
    expect(await adoption.run()).toBe(1)
    expect(project()).toMatchObject({ trusted: true })
  })

  it("a folder made later under the same name is new even when it has the old folder's file id, as on ext4", async () => {
    await mgr.projects.deletion.deleteProject(project()!.id)
    rt.refresh()
    expect(await adoption.run()).toBe(0)
    rmSync(appDir(), { recursive: true })
    plantUserApp('notes')
    const record = JSON.parse(store.settings.appSetting(ADOPTED_USER_APPS_KEY)!) as Record<string, Record<string, unknown>>
    record.notes!.ino = statSync(appDir(), { bigint: true }).ino.toString()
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
    expect(out.error ?? '').not.toContain('no such app')
    expect(rt.runs(old).map((r) => r.id)).toEqual(rt.runs(now).map((r) => r.id))
    expect(rt.resolve({ projectId: null, appId: 'helper' })).toEqual({ projectId: store.projects.listProjects().find((p) => p.name === 'helper')!.id, appId: 'helper' })
    await mgr.projects.deletion.deleteProject(now.projectId)
    rt.refresh()
    expect(rt.exists(old)).toBe(false)
    expect(rt.resolve(old)).toEqual(old)
  })

  it('one that appears later (an approved MCP server) follows, without a restart', async () => {
    adoption.watch()
    rt.installUserApp({ id: 'server-x', name: 'Server X', description: 'd', server: { command: 'npx', args: ['x'] } })
    await expect.poll(() => rt.list().find((a) => a.appId === 'server-x')?.root).toBe(true)
  })
})

describe('what deleting a project may do to its folder', () => {
  const door = (name: string, params: unknown) =>
    createRpcHandler(mgr, new Map(), { externalApps: rt, deleteOutlook: (id) => adoption.outlook(id) })(name as never, params)
  const outlook = async (projectId: string) => ((await door('projects.deleteOutlook', { projectId })) as { folder: string }).folder
  const gone = async () => {
    await door('projects.delete', { projectId: project()!.id })
    expect(existsSync(appDir())).toBe(true)
  }

  it('may move the folder of the adopted project; an ordinary project, or one it does not know, leaves its folder alone', async () => {
    const ordinary = join(root, 'ordinary')
    mkdirSync(ordinary, { recursive: true })
    store.projects.addProject({ id: 'ordinary', path: ordinary, name: 'ordinary' })
    expect(await outlook(project()!.id)).toBe('may_move')
    expect(await outlook('ordinary')).toBe('stays')
    expect(await outlook('no-such-project')).toBe('stays')
  })

  it('answers "stays" without the call wired (a host that links nothing)', async () => {
    const bare = createRpcHandler(mgr, new Map(), { externalApps: rt })
    expect(await bare('projects.deleteOutlook' as never, { projectId: project()!.id })).toEqual({ folder: 'stays' })
  })

  it('counts a project added again through a junction or a link, which the list\'s mark by spelling does not find', async () => {
    await gone()
    const link = join(root, 'linked-notes')
    symlinkSync(appDir(), link, 'junction')
    store.projects.addProject({ id: 'linked', path: link, name: 'notes' })
    const listed = (await door('projects.list', {})) as ProjectInfo[]
    expect(listed.find((x) => x.id === 'linked')).not.toHaveProperty('fromUserFolder')
    expect(await outlook('linked')).toBe('may_move')
  })

  it('counts a project added again at the folder in another spelling', async () => {
    await gone()
    store.projects.addProject({ id: 'again', path: join(dataRoot, 'apps', 'NOTES'), name: 'notes' })
    expect(await outlook('again')).toBe('may_move')
  })

  it('leaves a project added again alone while the adopted project is still registered: deleting it cannot release the folder', async () => {
    store.projects.addProject({ id: 'again', path: join(dataRoot, 'apps', 'NOTES'), name: 'notes' })
    expect(await outlook('again')).toBe('stays')
  })

  it('says the folder around a project inside it may move once the adopted project is gone, and leaves it alone before', async () => {
    mkdirSync(join(appDir(), 'sub'), { recursive: true })
    store.projects.addProject({ id: 'inside', path: join(appDir(), 'sub'), name: 'sub' })
    expect(await outlook('inside')).toBe('stays')
    await gone()
    expect(await outlook('inside')).toBe('around_may_move')
  })

  it.runIf(process.platform === 'win32')('says it is not sure of a path it cannot resolve: a UNC path, a drive that is not there', async () => {
    await gone()
    store.projects.addProject({ id: 'share', path: '\\\\server\\share\\notes', name: 'notes' })
    expect(await outlook('share')).toBe('unsure')
    const letter = 'QRSTUVWXYZ'.split('').find((l) => !existsSync(`${l}:\\`))!
    store.projects.addProject({ id: 'unplugged', path: `${letter}:\\notes`, name: 'notes' })
    expect(await outlook('unplugged')).toBe('unsure')
  })

  it('does not mistake an unrelated project for one of an app folder before the adopted project is gone', async () => {
    const elsewhere = join(root, 'elsewhere')
    mkdirSync(elsewhere, { recursive: true })
    store.projects.addProject({ id: 'elsewhere', path: elsewhere, name: 'elsewhere' })
    expect(await outlook('elsewhere')).toBe('stays')
    await gone()
    expect(await outlook('elsewhere')).toBe('stays')
  })

  it('reads each adopted folder on its own: with two, the one whose project is gone decides for a project at it', async () => {
    const helper = store.projects.listProjects().find((p) => p.name === 'helper')!
    expect(await outlook(helper.id)).toBe('may_move')
    await gone()
    store.projects.addProject({ id: 'again', path: join(dataRoot, 'apps', 'NOTES'), name: 'notes' })
    expect(await outlook('again')).toBe('may_move')
    expect(await outlook(helper.id)).toBe('may_move')
  })

  it('leaves it alone when the folder is not the one the adoption recorded (another folder of that name)', async () => {
    const pid = project()!.id
    writeFileSync(join(appDir(), '.centralu', 'adopted'), 'someone-else')
    expect(await outlook(pid)).toBe('stays')
  })

  it('is routed to the machine of a project, as the delete is', async () => {
    const { ROUTES } = await import('../rpc.js')
    expect(ROUTES.get('projects.deleteOutlook')).toEqual(ROUTES.get('projects.delete'))
  })
})

describe('a deleted project gives its folder back', () => {
  const adopted = () => JSON.parse(store.settings.appSetting(ADOPTED_USER_APPS_KEY) ?? '{}') as Record<string, unknown>
  const trashed = () => (existsSync(join(dataRoot, 'app-trash')) ? readdirSync(join(dataRoot, 'app-trash')) : [])
  const helperDir = () => join(dataRoot, 'apps', 'helper')
  const helperProject = () => store.projects.listProjects().find((p) => p.path === helperDir())!.id
  let settling: Promise<void> = Promise.resolve()
  const door = (name: string, params: unknown) =>
    createRpcHandler(mgr, new Map(), { externalApps: rt, settleDeletedProjects: () => (settling = adoption.settle()) })(name as never, params)

  it('keeps it while a session of the project is in the session archive; gives it back, with its data, once none is', async () => {
    const pid = project()!.id
    writeFileSync(join(dataRoot, 'app-data', pid, 'notes', 'state.json'), '{"count":9}')
    writeFileSync(join(dataRoot, 'app-logs', pid, 'notes.log'), 'project log\n')
    await door('projects.delete', { projectId: pid })
    await settling
    expect(existsSync(join(appDir(), MANIFEST_FILE))).toBe(true)
    expect(adopted().notes).toBeDefined()
    expect(trashed()).toEqual([])

    writeFileSync(join(dataRoot, 'app-data', '_user', 'notes', 'rollback.json'), 'only here')
    await door('trash.purge', { sessionId: 'builder' })
    await settling
    expect(existsSync(appDir())).toBe(false)
    const entry = trashed().find((n) => /^notes-\d+$/.test(n))!
    expect(trashed().sort()).toEqual([entry, `${entry}-user-data`])
    expect(existsSync(join(dataRoot, 'app-trash', entry, MANIFEST_FILE))).toBe(true)
    expect(adopted().notes).toBeUndefined()
    expect(readFileSync(join(dataRoot, 'app-data', '_user', 'notes', 'state.json'), 'utf8')).toBe('{"count":9}')
    expect(readFileSync(join(dataRoot, 'app-logs', '_user', 'notes.log'), 'utf8')).toBe('project log\n')
    expect(existsSync(join(dataRoot, 'app-versions', '_user', 'notes', '100-abc', 'meta.json'))).toBe(true)
    expect(existsSync(join(dataRoot, 'app-data', pid))).toBe(false)
    expect(readdirSync(join(dataRoot, 'app-data', '_user')).filter((n) => n.includes('.carry-'))).toEqual([])
    const kept = join(dataRoot, 'app-trash', `${entry}-user-data`)
    expect(readFileSync(join(kept, 'app-data', 'notes', 'rollback.json'), 'utf8')).toBe('only here')
    expect(readFileSync(join(kept, 'app-data', 'notes', 'state.json'), 'utf8')).toBe('{"count":7}')
    expect(readFileSync(join(kept, 'app-logs', 'notes.log'), 'utf8')).toBe('latest log\n')
    expect(readFileSync(join(kept, 'app-logs', 'notes.log.1'), 'utf8')).toBe('older log\n')
    expect(existsSync(join(kept, 'app-versions', 'notes', '100-abc', 'meta.json'))).toBe(true)
    rt.sweepCarryLeftovers()
    expect(readFileSync(join(kept, 'app-data', 'notes', 'rollback.json'), 'utf8')).toBe('only here')

    renameSync(join(dataRoot, 'app-trash', entry), appDir())
    rt.refresh()
    expect(await adoption.run()).toBe(1)
    expect(project()!.id).not.toBe(pid)
    expect(readFileSync(join(dataRoot, 'app-data', project()!.id, 'notes', 'state.json'), 'utf8')).toBe('{"count":9}')
  })

  it('a project with nothing in the session archive gives it back when deleted; nothing comes back', async () => {
    const pid = helperProject()
    await door('projects.delete', { projectId: pid })
    await settling
    expect(existsSync(helperDir())).toBe(false)
    expect(trashed().filter((n) => /^helper-\d+$/.test(n))).toHaveLength(1)
    expect(adopted().helper).toBeUndefined()
    expect(await adoption.run()).toBe(0)
    expect(store.projects.listProjects().find((p) => p.id === pid || p.path === helperDir())).toBeUndefined()
  })

  it('keeps a folder the person added again as a project when the session archive is emptied, and gives it back once that project goes too', async () => {
    const pid = project()!.id
    await door('projects.delete', { projectId: pid })
    await settling
    store.projects.addProject({ id: 'again', path: join(dataRoot, 'apps', 'NOTES'), name: 'notes' })
    await door('trash.empty', {})
    await settling
    expect(existsSync(join(appDir(), MANIFEST_FILE))).toBe(true)
    expect(adopted().notes).toBeDefined()
    expect(readFileSync(join(dataRoot, 'app-data', '_user', 'notes', 'state.json'), 'utf8')).toBe('{"count":7}')
    expect(trashed()).toEqual([])
    rt.refresh()
    await door('projects.delete', { projectId: 'again' })
    await settling
    expect(existsSync(appDir())).toBe(false)
    expect(trashed().filter((n) => /^notes-\d+$/.test(n))).toHaveLength(1)
  })

  it("a host stopped between setting the old copy aside and moving the project's in leaves both; the next return finishes", () => {
    const pid = project()!.id
    const keep = join(dataRoot, 'app-trash', 'notes-1-user-data')
    mkdirSync(join(keep, 'app-data'), { recursive: true })
    renameSync(join(dataRoot, 'app-data', '_user', 'notes'), join(keep, 'app-data', 'notes'))
    writeFileSync(join(keep, 'app-data', 'notes', 'rollback.json'), 'only here')
    rt.sweepCarryLeftovers()
    expect(readFileSync(join(keep, 'app-data', 'notes', 'rollback.json'), 'utf8')).toBe('only here')
    returnAppFiles(dataRoot, `${pid}/notes`, '_user/notes', join(dataRoot, 'app-trash', 'notes-2-user-data'))
    expect(readFileSync(join(dataRoot, 'app-data', '_user', 'notes', 'state.json'), 'utf8')).toBe('{"count":7}')
    expect(existsSync(join(dataRoot, 'app-data', pid))).toBe(false)
    expect(readFileSync(join(keep, 'app-data', 'notes', 'rollback.json'), 'utf8')).toBe('only here')
  })

  it('keeps a folder added again as a project through a link (a symbolic link, a junction)', async () => {
    const pid = project()!.id
    await door('projects.delete', { projectId: pid })
    await settling
    const link = join(root, 'linked-notes')
    symlinkSync(appDir(), link, 'junction')
    store.projects.addProject({ id: 'linked', path: link, name: 'notes' })
    await door('trash.empty', {})
    await settling
    expect(existsSync(join(appDir(), MANIFEST_FILE))).toBe(true)
    expect(adopted().notes).toBeDefined()
    expect(trashed()).toEqual([])
  })

  it('keeps a folder a project lives inside', async () => {
    const pid = project()!.id
    await door('projects.delete', { projectId: pid })
    await settling
    mkdirSync(join(appDir(), 'ui'))
    store.projects.addProject({ id: 'inside', path: join(appDir(), 'ui'), name: 'ui' })
    store.projects.addProject({ id: 'sibling', path: join(dataRoot, 'apps', 'notes-site'), name: 'notes-site' })
    await door('trash.empty', {})
    await settling
    expect(existsSync(join(appDir(), MANIFEST_FILE))).toBe(true)
    expect(trashed()).toEqual([])
    rt.refresh()
    await door('projects.delete', { projectId: 'inside' })
    await settling
    expect(existsSync(appDir())).toBe(false)
  })

  it.runIf(process.platform === 'win32')('keeps the folder while a project is on a drive that is not there now (a subst gone since a restart)', async () => {
    const pid = project()!.id
    await door('projects.delete', { projectId: pid })
    await settling
    const absent = 'QRSTUVWXYZ'.split('').find((d) => !existsSync(`${d}:\\`))!
    store.projects.addProject({ id: 'unplugged', path: `${absent}:\\notes`, name: 'notes' })
    await door('trash.empty', {})
    await settling
    expect(existsSync(join(appDir(), MANIFEST_FILE))).toBe(true)
    expect(trashed()).toEqual([])
  })

  it.runIf(process.platform !== 'win32')('keeps the folder while a project path cannot be resolved (a link loop)', async () => {
    const pid = project()!.id
    await door('projects.delete', { projectId: pid })
    await settling
    const loop = join(root, 'loop')
    symlinkSync(loop, loop)
    store.projects.addProject({ id: 'looped', path: loop, name: 'loop' })
    await door('trash.empty', {})
    await settling
    expect(existsSync(join(appDir(), MANIFEST_FILE))).toBe(true)
    expect(trashed()).toEqual([])
  })

  it.runIf(process.platform === 'win32')('keeps the folder while a project is on a share, which is never resolved', async () => {
    const pid = project()!.id
    await door('projects.delete', { projectId: pid })
    await settling
    store.projects.addProject({ id: 'shared', path: '\\\\nowhere.invalid\\share\\notes', name: 'notes' })
    await door('trash.empty', {})
    await settling
    expect(existsSync(join(appDir(), MANIFEST_FILE))).toBe(true)
    expect(trashed()).toEqual([])
  })

  it('never touches a folder that is not the one the project was made from, nor what is kept for it', async () => {
    const pid = helperProject()
    mkdirSync(join(dataRoot, 'app-data', pid, 'helper'), { recursive: true })
    writeFileSync(join(dataRoot, 'app-data', pid, 'helper', 'state.json'), 'project data')
    await mgr.projects.deletion.deleteProject(pid)
    rt.refresh()
    rmSync(helperDir(), { recursive: true })
    plantUserApp('helper')
    writeFileSync(join(helperDir(), 'mine.txt'), 'keep me')
    mkdirSync(join(dataRoot, 'app-data', '_user', 'helper'), { recursive: true })
    writeFileSync(join(dataRoot, 'app-data', '_user', 'helper', 'state.json'), 'hand-made data')
    rt.refresh()
    expect(await adoption.run()).toBe(1)
    expect(readFileSync(join(helperDir(), 'mine.txt'), 'utf8')).toBe('keep me')
    expect(readFileSync(join(dataRoot, 'app-data', '_user', 'helper', 'state.json'), 'utf8')).toBe('hand-made data')
    expect(readFileSync(join(dataRoot, 'app-data', pid, 'helper', 'state.json'), 'utf8')).toBe('project data')
    expect(trashed()).toEqual([])
    expect(adopted().helper).toMatchObject({ projectId: helperProject() })
    expect(helperProject()).not.toBe(pid)
  })

  it('a give-back that fails is tried again while the host runs', async () => {
    const retrying = new UserAppAdoption({ rt, store, sessionsMoved: () => {}, changed: () => {}, retryMs: 20 })
    writeFileSync(join(dataRoot, 'app-trash'), 'in the way')
    await mgr.projects.deletion.deleteProject(helperProject())
    rt.refresh()
    expect(await retrying.run()).toBe(0)
    expect(existsSync(join(helperDir(), MANIFEST_FILE))).toBe(true)
    expect(adopted().helper).toBeDefined()
    rmSync(join(dataRoot, 'app-trash'))
    await expect.poll(() => existsSync(helperDir()), { timeout: 5000 * SLOW }).toBe(false)
    expect(adopted().helper).toBeUndefined()
  })

  it('does nothing before the host is ready; its first run, once ready, gives back what is waiting', async () => {
    const early = new UserAppAdoption({ rt, store, sessionsMoved: () => {}, changed: () => {} })
    await mgr.projects.deletion.deleteProject(helperProject())
    rt.refresh()
    await early.settle()
    expect(existsSync(join(helperDir(), MANIFEST_FILE))).toBe(true)
    expect(adopted().helper).toBeDefined()
    expect(await early.run()).toBe(0)
    expect(existsSync(helperDir())).toBe(false)
    expect(adopted().helper).toBeUndefined()
  })
})

describe('what is not moved, and when', () => {
  it('a folder whose manifest names another id (a backup copy) or does not pass stays in the user folder, listed with its reason, and the log says so', async () => {
    plantUserApp('notes-copy', { id: 'notes' })
    plantUserApp('broken', { name: '' })
    rt.refresh()
    expect(await adoption.run()).toBe(0)
    expect(store.projects.listProjects().map((p) => p.name).sort()).toEqual(['helper', 'notes'])
    const left = rt.list().filter((a) => a.projectId === null)
    expect(left.map((a) => [a.appId, a.status])).toEqual([['broken', 'invalid'], ['notes-copy', 'invalid']])
    expect(rt.list().filter((a) => a.appId === 'notes' && a.status !== 'invalid')).toHaveLength(1)
  })

  it('an app whose files cannot be carried stays in the user folder, with no project, no mark and nothing recorded, and is not tried again this run', async () => {
    plantUserApp('slow')
    rt.refresh()
    const carry = vi.spyOn(rt, 'carryAppState').mockRejectedValue(Object.assign(new Error("ETIMEDOUT: lstat 'x' did not answer within 5000 ms"), { code: 'ETIMEDOUT' }))
    const before = store.projects.listProjects().length
    expect(await adoption.run()).toBe(0)
    expect(carry).toHaveBeenCalledTimes(1)
    expect(store.projects.listProjects()).toHaveLength(before)
    expect(existsSync(join(dataRoot, 'apps', 'slow', ...ADOPTION_MARK))).toBe(false)
    expect((JSON.parse(store.settings.appSetting(ADOPTED_USER_APPS_KEY) ?? '{}') as Record<string, unknown>).slow).toBeUndefined()
    expect(rt.list().some((a) => a.appId === 'slow' && a.projectId === null)).toBe(true)
    expect(await adoption.run()).toBe(0)
    expect(carry).toHaveBeenCalledTimes(1)
  })

  it('carries the files again for a project added at the folder while they were carried, so they are the one the store moves them to', async () => {
    plantUserApp('busy')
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
    plantUserApp('gone')
    rt.refresh()
    vi.spyOn(rt, 'carryAppState').mockImplementation(async () => {
      rmSync(join(dataRoot, 'apps', 'gone'), { recursive: true, force: true })
    })
    const before = store.projects.listProjects().length
    expect(await adoption.run()).toBe(0)
    expect(store.projects.listProjects()).toHaveLength(before)
    expect(existsSync(join(dataRoot, 'apps', 'gone'))).toBe(false)
  })

  it('half copies an interrupted move left are swept', () => {
    expect(existsSync(join(dataRoot, 'app-data', '_user', 'helper.carry-0b7c2e4a-1f3d-4c5b-9a8e-123456789abc'))).toBe(false)
  })

  it('runs once the host is ready, where the steps a swap left for later run, not while it starts', () => {
    const main = readFileSync(new URL('../main.ts', import.meta.url), 'utf8')
    const ready = main.indexOf('hostStdout.line(JSON.stringify({ ready: true')
    expect(ready).toBeGreaterThan(0)
    const runs = [...main.matchAll(/apps\.adoption\.run\(\)/g)].map((m) => m.index!)
    expect(runs.length).toBeGreaterThan(0)
    for (const at of runs) expect(at).toBeGreaterThan(ready)
  })
})

describe('an app an earlier build imported and the person never enabled', () => {
  it('becomes a trusted project like any user-folder app (the accepted consequence of the review gate going)', async () => {
    plantImportedApp(dataRoot, 'gift', { server: { command: 'node', args: ['x.mjs'] } })
    rt.refresh()
    expect(rt.list().find((a) => a.appId === 'gift')?.status).toBe('stopped')
    expect(await adoption.run()).toBe(1)
    const gift = rt.list().find((a) => a.appId === 'gift')!
    expect(gift).toMatchObject({ root: true, status: 'stopped', trusted: true })
  })
})

function project2(id: string): string | undefined {
  return store.projects.listProjects().find((p) => p.path === join(dataRoot, 'apps', id))?.id
}
