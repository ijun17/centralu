import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Store } from '../dev-services/store.js'
import { testHost } from '../test-host.js'
import type { StartOpts } from '../sessions/port.js'
import { scriptedAdapters } from './scripted-agent.test-helpers.js'
import { folder, runCleanups, seedSession } from './links-world.test-helpers.js'
import { sharedRepo } from '../shared-repo.test-helpers.js'
import { SLOW, eventually } from '../../../../tooling/test-timing.js'
import { hubSelfId } from './self-id.js'
import { rpcError } from '../kernel/rpc-error.js'
import { sessionAddress } from '../kernel/address.js'
import { remoteHost, hubHost, ui, lineFor, status } from './linked-pair.test-helpers.js'

afterEach(runCleanups)

describe('start_agent starts a child on a linked machine (#1038)', { timeout: 30_000 * SLOW }, () => {
  function checkout(url: string, dir = folder()): string {
    const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' })
    git('init', '-q')
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'first')
    git('remote', 'add', 'origin', url)
    return dir
  }
  const otherThere = sharedRepo((dir) => void checkout('git@github.com:me/other.git', dir))
  const appThere = sharedRepo((dir) => void checkout('git@GitHub.com:me/app.git', dir))

  async function rig(o: { remote?: { immediate?: boolean; queueBehind?: boolean; holdNext?: boolean; without?: readonly string[]; onCall?: (method: string) => void } } = {}) {
    const remoteStore = new Store()
    remoteStore.projects.addProject({ id: 'p-other', path: otherThere(), name: 'other' })
    remoteStore.projects.addProject({ id: 'p-app', path: appThere(), name: 'app-checkout', trusted: true })
    const remote = await remoteHost(0, remoteStore, { mail: true, ...o.remote })
    const hubStore = new Store()
    const hubFolder = checkout('https://github.com/me/app')
    hubStore.projects.addProject({ id: 'p-hub', path: hubFolder, name: 'app' })
    const cloned: string[] = []
    remote.mgr.projects.creation.clonePlace = async (_git, into) => {
      cloned.push(into)
      execFileSync('git', ['clone', '-q', '--', hubFolder, into], { stdio: 'ignore' })
    }
    seedSession(hubStore, 'p-hub', 'h1', 'worker', 'ext-h1')
    const hub = await hubHost(() => lineFor(remote.port), hubStore, true, {}, { mail: true })
    await hub.mgr.projects.registry.setProjectTrusted('p-hub', true)
    await eventually(() => status(hub) === 'connected' && hub.links.get('m1')?.takesMail === true)
    const card = () => hub.mgr.table.listSessions().find((s) => s.id === 'h1')?.pendingApproval
    const records = () => JSON.parse(hub.store.settings.appSetting('remote_agents') ?? '[]') as { sessionId: string; callerId: string }[]
    const start = async (opts: Partial<StartOpts> = {}): Promise<{ ok: true; sessionId: string; notice?: string } | { ok: false; error: string }> => {
      const r = await hub.mgr.sessions.start('h1', { task: 'say hello', machine: 'Remote box', ...opts })
      if (r.state === 'refused') return { ok: false, error: r.text }
      return { ok: true, sessionId: r.session.id, ...(r.note ? { notice: r.note } : {}) }
    }
    const agent = (sessionId: string, args: Record<string, unknown> = { anyway: true }) => hub.mgr.assistantSlot.runCentraluTool('h1', 'sessions', { action: 'archive', args: { sessionId, ...args } })
    const taskOf = (id: string) => remoteStore.mailbox.messages.feedOf(sessionAddress(hubSelfId(remoteStore), id), { limit: 10 }).find((m) => m.needsReply)
    const projectOf = (sessionId: string) => remote.mgr.table.listSessions().find((s) => `m1.${s.id}` === sessionId)?.projectId
    const childOf = (r: Awaited<ReturnType<typeof start>>) => {
      if (!r.ok) throw new Error(r.error)
      return remote.mgr.table.listSessions().find((s) => `m1.${s.id}` === r.sessionId)!
    }
    const noticesOf = (id: string) => remoteStore.mailbox.messages.feedOf(sessionAddress(hubSelfId(remoteStore), id), { limit: 10 }).map((m) => m.body)
    const nothingMade = () => expect([cloned, remoteStore.projects.listProjects().length, remote.mgr.table.listSessions(), records()]).toEqual([[], 2, [], []])
    return { cloned, childOf, noticesOf, nothingMade, remote, remoteStore, hub, hubFolder, card, start, agent, records, taskOf, projectOf }
  }

  it('makes a new place there of the project here, never the checkout with the same origin, and sends it no token', async () => {
    const { remote, remoteStore, hub, hubFolder, start, projectOf } = await rig()
    const sent: string[] = []
    const local = remote.mgr.projects.creation.clonePlace
    remote.mgr.projects.creation.clonePlace = async (git, into, cwd) => (sent.push(git), local(git, into, cwd))
    execFileSync('git', ['-C', hubFolder, 'remote', 'set-url', 'origin', 'https://someone:ghp_secret123@github.com/me/app.git'], { stdio: 'ignore' })
    const r = await start()
    if (!r.ok) throw new Error(r.error)
    expect(sent).toEqual(['https://github.com/me/app.git'])
    expect(JSON.stringify(r)).not.toMatch(/ghp_secret123|someone/)
    expect(r.notice).toContain('its worktree is a new clone of github.com/me/app, branch centralu/say-hello-')
    expect(r.notice).toContain('; commits not pushed and files git ignores are not in it')
    const place = projectOf(r.sessionId)
    expect(['p-app', 'p-other']).not.toContain(place)
    expect((await remote.mgr.projects.registry.listProjects()).find((p) => p.id === place)).toMatchObject({ name: 'app', trusted: true, placeOf: { hubId: hubSelfId(hub.store), projectId: 'p-hub' } })
    expect(remoteStore.projects.listProjects()).toHaveLength(3)
  })

  it('refuses a project here it cannot clone or that is not trusted, and a machine that is not linked', async () => {
    const { remoteStore, hub, hubFolder, start, card } = await rig()
    await hub.mgr.projects.registry.setProjectTrusted('p-hub', false)
    expect(await start()).toMatchObject({ ok: false, error: expect.stringContaining('"app" is not trusted') })
    expect(card()).toBeFalsy()
    expect(remoteStore.projects.listProjects()).toHaveLength(2)
    await hub.mgr.projects.registry.setProjectTrusted('p-hub', true)
    expect(await start()).toMatchObject({ ok: true })
    expect(remoteStore.projects.listProjects()).toHaveLength(3)
    execFileSync('git', ['-C', hubFolder, 'remote', 'set-url', 'origin', '/srv/git/app.git'], { stdio: 'ignore' })
    expect(await start()).toEqual({ ok: false, error: expect.stringContaining('This project has a local folder as its origin remote, so Remote box has nothing to clone it from') })
    execFileSync('git', ['-C', hubFolder, 'remote', 'remove', 'origin'], { stdio: 'ignore' })
    expect(await start()).toEqual({ ok: false, error: expect.stringContaining('This project has no origin remote') })
    expect(await start({ machine: 'nowhere' })).toMatchObject({ ok: false, error: expect.stringContaining('No linked machine is called "nowhere"') })
    expect(card()).toBeFalsy()
    expect(remoteStore.projects.listProjects()).toHaveLength(3)
  })

  it('starts it without a card, and both machines show it as started from there', async () => {
    const { remote, hub, card, start } = await rig()
    const r = await start()
    if (!r.ok) throw new Error(r.error)
    expect(card()).toBeFalsy()
    expect(remote.mgr.table.listSessions().find((s) => `m1.${s.id}` === r.sessionId)).toMatchObject({ startedFromHub: true })
    const u = await ui(hub.port)
    expect((await u.call('sessions.list')).find((s: { id: string }) => s.id === r.sessionId)).toMatchObject({ startedFromHub: true })
  })

  it('starts it in its place on the branch its answer names, and says where that forked', async () => {
    const { remote, start, projectOf } = await rig()
    const r = await start({ worktree: true })
    if (!r.ok) throw new Error(r.error)
    const branch = /branch (\S+) from /.exec(r.notice ?? '')?.[1]
    expect(branch).toMatch(/^centralu\/say-hello-/)
    const path = (await remote.mgr.projects.registry.listProjects()).find((p) => p.id === projectOf(r.sessionId))!.path
    expect(execFileSync('git', ['-C', path, 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim()).toBe(branch)
    const head = execFileSync('git', ['-C', path, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
    expect(r.notice).toContain(`branch ${branch} from `)
    expect(r.notice).toContain(` at ${head}`)
    expect(remote.mgr.table.listSessions().find((s) => `m1.${s.id}` === r.sessionId)).toMatchObject({ name: 'say hello', worktree: { path, branch } })
  })

  it('archives it on its machine as a local archive does, and its place goes there once nothing in it is unsaved', async () => {
    const { remote, start, agent, records, projectOf } = await rig()
    const r = await start()
    if (!r.ok) throw new Error(r.error)
    const place = projectOf(r.sessionId)
    const { path, placeOf } = (await remote.mgr.projects.registry.listProjects()).find((p) => p.id === place)!
    expect(placeOf).toMatchObject({ projectId: 'p-hub' })
    expect((await agent(r.sessionId)).text).toMatch(/^Archived /)
    expect([remote.mgr.table.listSessions().some((s) => `m1.${s.id}` === r.sessionId), records()]).toEqual([false, []])
    await eventually(async () => !existsSync(path) && !(await remote.mgr.projects.registry.listProjects()).some((p) => p.id === place))
  })

  it('says before what its computer would lose with it, and archives nothing', async () => {
    const { remote, start, agent } = await rig()
    const r = await start()
    if (!r.ok) throw new Error(r.error)
    const refused = await agent(r.sessionId, {})
    expect(refused).toMatchObject({ isError: true, text: expect.stringMatching(/^Not archived: Remote box says: A message waits for its answer \("say hello"\); its sender is told it is gone\.\nInstead: sessions\(action="archive", args=\{sessionId: "m1\.\w+", anyway: true\}\) archives it all the same\.$/) })
    expect(remote.mgr.table.listSessions().some((s) => `m1.${s.id}` === r.sessionId)).toBe(true)
  })

  it.each(['agents.worktreeStatus', 'agents.archiveLosses'])('archives nothing when its computer does not say what would be lost (%s), and says why', async (unanswered) => {
    const { remote, start, agent, records, hub } = await rig()
    const r = await start()
    if (!r.ok) throw new Error(r.error)
    const there = hub.links.get('m1')!
    const call = there.call.bind(there)
    there.call = async (method, ...rest) => {
      if (method === unanswered) throw rpcError('late', 'internal', { data: { reason: 'no_answer', within: 4000 } })
      return call(method, ...rest)
    }
    const refused = await agent(r.sessionId, {})
    expect(refused.isError).toBe(true)
    expect(refused.text).toMatch(/^Not archived: Remote box could not be asked just now \(did not answer within 4 seconds\), so what would be lost with it is not known\. Try again in a moment\.$/)
    expect([remote.mgr.table.listSessions().some((s) => `m1.${s.id}` === r.sessionId), records().length]).toEqual([true, 1])
  })

  it('reads the child it archived there by the id the archive answered with', async () => {
    const { start, agent, hub } = await rig()
    const r = await start()
    if (!r.ok) throw new Error(r.error)
    const next = /sessions\(action="read", args=\{sessionId: "([^"]+)"\}\) still reads it/.exec((await agent(r.sessionId)).text)?.[1]
    expect(next).toBe(`m1.${r.sessionId.slice('m1.'.length, 'm1.'.length + 8)}`)
    const read = await hub.mgr.assistantSlot.runCentraluTool('h1', 'sessions', { action: 'read', args: { sessionId: next } })
    expect(read.isError, read.text).toBeFalsy()
    expect(read.text.split('\n')[0]).toBe(`"say hello" (${next}), archived:`)
  })

  it('refuses it, saying what to do instead, when the person starred it on its machine, and nothing moves', async () => {
    const { remote, start, agent, records } = await rig()
    const r = await start()
    if (!r.ok) throw new Error(r.error)
    const id = r.sessionId.slice('m1.'.length)
    remote.mgr.archive.star(id, true)
    const refused = await agent(r.sessionId)
    expect(refused.text).toMatch(/^Not archived: ".+" \(m1\.[0-9a-f]{8}\) is starred by the person\.\nInstead: mail them, mail\(action="send"/)
    expect(refused.text).not.toContain('Unstar it to archive it')
    expect([remote.mgr.table.listSessions().some((s) => s.id === id), records().length]).toEqual([true, 1])
  })

  it("forgets a child deleted on its machine while the link was down, and a removed machine's child", async () => {
    const { remote, remoteStore, hub, hubFolder, start, records } = await rig()
    const begin = async (task: string) => {
      const r = await start({ task })
      if (!r.ok) throw new Error(r.error)
      return r.sessionId
    }
    const a = await begin('a question about the command')
    await remote.close()
    await eventually(() => status(hub) !== 'connected')
    const there = testHost(remoteStore, scriptedAdapters(), () => {})
    await there.archive.trash.trashSession(a.slice('m1.'.length))
    await there.tenure.disposeAll()
    const back = await remoteHost(remote.port, remoteStore, { mail: true })
    back.mgr.projects.creation.clonePlace = async (_git, into) => void execFileSync('git', ['clone', '-q', '--', hubFolder, into], { stdio: 'ignore' })
    await eventually(() => status(hub) === 'connected' && hub.links.get('m1')?.takesMail === true)
    await eventually(() => records().length === 0)
    await begin('a question about this one too')
    expect(records()).toHaveLength(1)
    await hub.links.remove('m1')
    await eventually(() => records().length === 0)
  })

  it("names the session that started it as the child's owner in the hub's rows and events, and keeps it once that session is archived (as a local child's)", async () => {
    const { hub, start, projectOf } = await rig()
    const u = await ui(hub.port)
    const r = await start({})
    if (!r.ok) throw new Error(r.error)
    const row = async () => (await u.call('sessions.list')).find((s: any) => s.id === r.sessionId)
    expect(await row()).toMatchObject({ askedBy: 'h1', projectId: `m1.${projectOf(r.sessionId)}`, machine: 'm1' })
    await eventually(() => u.events().some((e) => e.type === 'session_owner' && e.sessionId === r.sessionId && e.askedBy === 'h1'))
    await hub.mgr.archive.trash.trashSession('h1')
    expect(u.events().some((e) => e.type === 'session_owner' && e.sessionId === r.sessionId && e.askedBy === null)).toBe(false)
    expect(await row()).toMatchObject({ askedBy: 'h1' })
  })

  it("gives a child there the project's remembered model, or a named one with the person's effort for it, as a child here", async () => {
    const { remote, remoteStore, hub, start, childOf } = await rig()
    const tool = 'claude'
    const listed = (id: string) => ({ id, label: id, efforts: ['low', 'medium', 'high'], defaultEffort: 'low', tiers: [] })
    remote.adapters.get(tool)!.listModels = async () => [listed('scripted-1'), listed('scripted-2'), { ...listed('scripted'), resolved: 'scripted-1' }]
    remote.mgr.preferences.store.setUiPreferences({ agentModels: { [tool]: { light: { model: 'scripted-1', effort: 'low' }, heavy: { model: 'SCRIPTED-1', effort: 'high' } } } })
    hub.store.projects.setProjectToolDefaults('p-hub', tool, { model: 'scripted-2', effort: 'medium' })
    const child = async (opts: Partial<StartOpts>) => childOf(await start(opts))
    const first = await child({ task: 'nothing named' })
    expect(first).toMatchObject({ model: 'scripted-2', effort: 'medium' })
    expect(remoteStore.projects.projectToolDefaults(first.projectId!)[tool]).toEqual({ model: 'scripted-2', effort: 'medium' })
    expect(await child({ model: 'scripted-1' })).toMatchObject({ model: 'scripted-1', effort: 'high' })
    expect(await child({ model: 'scripted', task: 'alias' })).toMatchObject({ model: 'scripted', effort: 'high' })
    expect(await child({ difficulty: 'light', task: 'by difficulty' })).toMatchObject({ model: 'scripted-1', effort: 'low' })
  })

  it('refuses a model or an effort its computer does not list before anything is cloned', async () => {
    const { remote, start, nothingMade } = await rig()
    remote.adapters.get('claude')!.listModels = async () => [{ id: 'scripted-1', label: 'Scripted 1', efforts: ['low'], defaultEffort: 'low', tiers: [] }]
    expect(await start({ model: 'gone-9' })).toEqual({ ok: false, error: expect.stringMatching(/^Remote box could not do it: claude has no model "gone-9". Its models: scripted-1. If another tool has it, start again with tool: one of "codex"/) })
    expect(await start({ model: 'scripted-1', effort: 'huge' })).toEqual({ ok: false, error: 'Remote box could not do it: scripted-1 has no effort "huge". Its efforts: low.' })
    nothingMade()
  })

  it('refuses the model the project last used here when its computer does not list it, before anything is cloned', async () => {
    const { hub, start, nothingMade } = await rig()
    hub.store.projects.setProjectToolDefaults('p-hub', 'claude', { model: 'only-here', effort: 'high' })
    expect(await start()).toEqual({ ok: false, error: 'Remote box could not do it: claude has no model "only-here". Its models: scripted-1. That is the model this project last used: start again with model: another one.' })
    nothingMade()
  })

  it('refuses a tool that is not there or not signed in on its computer before anything is cloned', async () => {
    const { remote, start, nothingMade } = await rig()
    remote.adapters.get('codex')!.detect = async () => ({ tool: 'codex', installed: true, loggedIn: false, detail: 'Not signed in' })
    expect(await start({ tool: 'codex' })).toEqual({ ok: false, error: expect.stringContaining('Remote box could not do it: Scripted codex cannot take the task: Not signed in.') })
    expect(await start({ tool: 'nothing' })).toEqual({ ok: false, error: 'Remote box could not do it: No agent named "nothing" here. Installed tools: claude, codex.' })
    nothingMade()
  })

  it("takes the project's default tool here, and the caller's when that one cannot start there", async () => {
    const { remote, hub, start, childOf } = await rig()
    hub.store.projects.setProjectDefaultTool('p-hub', 'codex')
    expect(childOf(await start()).tool).toBe('codex')
    remote.adapters.get('codex')!.detect = async () => ({ tool: 'codex', installed: true, loggedIn: false, detail: 'Not signed in' })
    expect(childOf(await start({ task: 'again' })).tool).toBe('claude')
  })

  it("starts from the caller's own branch when it is on the remote, else from the project's trunk, and says so", async () => {
    const { hub, hubFolder, remote, start, childOf } = await rig()
    const git = (...args: string[]) => execFileSync('git', ['-C', hubFolder, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim()
    const main = git('rev-parse', '--abbrev-ref', 'HEAD')
    const commitOn = (branch: string) => {
      git('switch', '-q', '-c', branch, main)
      git('commit', '-q', '--allow-empty', '-m', branch)
      return git('rev-parse', '--short', 'HEAD')
    }
    const pushed = commitOn('work/pushed')
    const trunk = commitOn('develop')
    git('switch', '-q', main)
    hub.store.projects.setWorktreeTrunk('p-hub', 'develop')
    const on = (branch: string) => Object.assign(hub.mgr.table.meta.get('h1')!, { worktree: { path: hubFolder, branch } })
    const headOf = async (r: Awaited<ReturnType<typeof start>>) => {
      const { projectId } = childOf(r)
      const { path } = (await remote.mgr.projects.registry.listProjects()).find((p) => p.id === projectId)!
      return execFileSync('git', ['-C', path, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
    }
    on('work/pushed')
    const own = await start()
    expect(own).toMatchObject({ notice: expect.stringMatching(new RegExp(` from work/pushed at ${pushed}; commits not pushed and files git ignores are not in it$`)) })
    expect(await headOf(own)).toBe(pushed)
    on('work/only-here')
    const other = await start({ task: 'another' })
    expect(other).toMatchObject({ notice: expect.stringMatching(new RegExp(` from develop at ${trunk}; commits not pushed and files git ignores are not in it; your branch work/only-here is not on the remote, so it starts from develop at ${trunk}$`)) })
    expect(await headOf(other)).toBe(trunk)
  })

  it("checks out the caller's branch with the filters of its repository, as a worktree here", async () => {
    const { hub, hubFolder, remote, start, childOf } = await rig()
    const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { stdio: 'ignore' })
    git(hubFolder, 'switch', '-q', '-c', 'work/filtered')
    writeFileSync(join(hubFolder, '.gitattributes'), '*.txt filter=up\n')
    writeFileSync(join(hubFolder, 'b.txt'), 'stored\n')
    git(hubFolder, 'add', '.')
    git(hubFolder, 'commit', '-q', '-m', 'filtered')
    git(hubFolder, 'switch', '-q', '-')
    Object.assign(hub.mgr.table.meta.get('h1')!, { worktree: { path: hubFolder, branch: 'work/filtered' } })
    const clone = remote.mgr.projects.creation.clonePlace
    remote.mgr.projects.creation.clonePlace = async (from, into, cwd) => {
      await clone(from, into, cwd)
      git(into, 'config', 'filter.up.smudge', 'tr a-z A-Z')
    }
    const { projectId } = childOf(await start())
    const { path } = (await remote.mgr.projects.registry.listProjects()).find((p) => p.id === projectId)!
    expect(readFileSync(join(path, 'b.txt'), 'utf8').trim()).toBe('STORED')
  })

  it('starts nothing there, and leaves no place, when the link drops while it clones', async () => {
    const { hub, remote, remoteStore, start, cloned, records } = await rig()
    const clone = remote.mgr.projects.creation.clonePlace
    remote.mgr.projects.creation.clonePlace = async (from, into, cwd) => {
      await clone(from, into, cwd)
      await hub.links.disconnect('m1')
      await eventually(() => remote.server.clientCount === 0)
    }
    expect(await start()).toMatchObject({ ok: false })
    await eventually(() => !existsSync(cloned[0]!) && remoteStore.projects.listProjects().length === 2)
    expect([remote.mgr.table.listSessions(), records()]).toEqual([[], []])
  })

  it('leaves no place of a start that failed after its setup wrote files, as a worktree here', async () => {
    const { hub, remote, remoteStore, start, cloned } = await rig()
    hub.store.projects.setWorktreeSetup('p-hub', { command: 'echo ran > setup.txt', copyFiles: [] })
    remote.adapters.get('claude')!.createSession = async () => Promise.reject(new Error('the program ended at once'))
    expect(await start()).toEqual({ ok: false, error: expect.stringContaining('the program ended at once') })
    expect(cloned).toHaveLength(1)
    expect([existsSync(cloned[0]!), remoteStore.projects.listProjects().length]).toEqual([false, 2])
  })

  it("counts the child's level from the caller's, so the level limit holds across computers", async () => {
    const { hub, remote, start, childOf } = await rig()
    Object.assign(hub.mgr.table.meta.get('h1')!, { level: 2 })
    hub.mgr.preferences.store.setUiPreferences({ agentDepth: 2 })
    remote.mgr.preferences.store.setUiPreferences({ agentDepth: 2 })
    const child = childOf(await start())
    expect(child.level).toBe(3)
    expect(await remote.mgr.sessions.start(child.id, { task: 'go deeper' })).toEqual({ state: 'refused', text: expect.stringContaining('you are at level 3 of your project, the deepest the person allows') })
  })

  it('has its language servers off unless they are asked for, as a child here', async () => {
    const { remote, start } = await rig()
    const claude = remote.adapters.get('claude')!
    const create = claude.createSession.bind(claude)
    const off: boolean[] = []
    claude.createSession = (opts, emit) => (off.push(opts.noCodeIntelligence === true), create(opts, emit))
    expect(await start()).toMatchObject({ ok: true })
    expect(await start({ lsp: true, task: 'with servers' })).toMatchObject({ ok: true })
    expect(off).toEqual([true, false])
  })

  it("runs the project's setup command in the place, and tells the child what failed and what was not copied", async () => {
    const { hub, remote, start, childOf, noticesOf } = await rig()
    const pathOf = (projectId: string | null) => remote.mgr.table.listSessions().find((s) => s.projectId === projectId)!.folder!
    hub.store.projects.setWorktreeSetup('p-hub', { command: 'echo ran > setup.txt', copyFiles: [] })
    const done = childOf(await start())
    expect(readFileSync(join(pathOf(done.projectId), 'setup.txt'), 'utf8').trim()).toBe('ran')
    expect(noticesOf(done.id).join()).not.toContain('set up only in part')
    hub.store.projects.setWorktreeSetup('p-hub', { command: 'exit 3', copyFiles: ['.env'] })
    const told = noticesOf(childOf(await start({ task: 'once more' })).id).join('\n')
    expect(told).toContain('This worktree was set up only in part')
    expect(told).toContain('copy skipped (it is on another computer): .env')
    expect(told).toContain('setup command failed: exit 3')
  })

  it('leaves no place behind when the session does not start after the clone', async () => {
    const { remote, remoteStore, cloned, start, records } = await rig()
    remote.adapters.get('claude')!.createSession = async () => Promise.reject(new Error('the program ended at once'))
    expect(await start()).toEqual({ ok: false, error: expect.stringContaining('the program ended at once') })
    expect(cloned).toHaveLength(1)
    expect([existsSync(cloned[0]!), remoteStore.projects.listProjects().length, records()]).toEqual([false, 2, []])
    await eventually(() => readdirSync(join(cloned[0]!, '..', '..')).length === 0)
  })

  it('is refused in our words by a computer whose Centralu is older, with nothing made there', async () => {
    const { start, nothingMade } = await rig({ remote: { without: ['agents.startForHub'] } })
    expect(await start()).toEqual({ ok: false, error: 'Remote box runs an older Centralu that cannot do this. The person can update it in Settings → Machines.' })
    nothingMade()
  })

  it('still serves an older hub, which makes the place and the session with two calls', async () => {
    const { hub, remote, remoteStore } = await rig()
    const there = hub.links.get('m1')!
    const place = (await there.call('places.make', { project: { id: 'p-hub', name: 'app' }, git: 'https://github.com/me/app.git', branch: 'centralu/old-1a2b' })) as { id: string; path: string; base: string }
    expect(place.base).toMatch(/ at [0-9a-f]+$/)
    const made = (await there.call('agents.createSession', { projectId: place.id, cwd: place.path, tool: 'claude', fromHub: {} })) as { id: string }
    expect(remote.mgr.table.listSessions().find((s) => s.id === made.id)).toMatchObject({ projectId: place.id, startedFromHub: true, level: 1 })
    expect(remoteStore.projects.placeOf(place.id)).toBeTruthy()
  })

  it("lets the session that started it change its model there, naming that session to the hub's windows, and not as the project's choice there", async () => {
    const { remote, remoteStore, hub, start } = await rig()
    const u = await ui(hub.port)
    const r = await start({})
    if (!r.ok) throw new Error(r.error)
    const set = await hub.mgr.assistantSlot.runCentraluTool('h1', 'sessions', { action: 'model', args: { sessionId: r.sessionId, model: 'scripted-1' } })
    expect(set).toMatchObject({ text: expect.stringMatching(/^Changed: /) })
    const child = remote.mgr.table.listSessions().find((s) => `m1.${s.id}` === r.sessionId)!
    expect(child.model).toBe('scripted-1')
    await eventually(() => u.events().some((e: any) => e.type === 'settings_changed' && e.sessionId === r.sessionId && e.bySession === 'h1'))
    expect(remoteStore.projects.projectToolDefaults(child.projectId!)[child.tool]?.model).not.toBe('scripted-1')
  })

  it("keeps the caller's children's records here when the caller is archived, as a local child keeps its parent", async () => {
    const { remote, hub, start, records } = await rig()
    const r = await start({})
    if (!r.ok) throw new Error(r.error)
    expect(records()).toHaveLength(1)
    await hub.mgr.archive.trash.trashSession('h1')
    expect(records()).toMatchObject([{ sessionId: r.sessionId, callerId: 'h1' }])
    expect(remote.mgr.table.listSessions().some((s) => `m1.${s.id}` === r.sessionId)).toBe(true)
  })

  it('starts it in a new place there with no card, its task as mail, and every start the same', async () => {
    const { remote, start, card, taskOf, projectOf } = await rig()
    const r = await start()
    if (!r.ok) throw new Error(r.error)
    expect(card()).toBeFalsy()
    const child = remote.mgr.table.listSessions().find((s) => `m1.${s.id}` === r.sessionId)!
    expect(child).toMatchObject({ projectId: projectOf(r.sessionId), level: 2 })
    expect(taskOf(child.id)).toMatchObject({ kind: 'message', needsReply: true, body: 'say hello' })
    expect(await start({ task: 'once more' })).toMatchObject({ ok: true })
    expect(card()).toBeFalsy()
  })

  const gitIn = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim()

  it("tells the pull request and the merge of a place's branch, and does not take its first commit for a merge", async () => {
    const { remote, hub, start, childOf } = await rig()
    const r = await start()
    const child = childOf(r)
    const place = child.worktree!.path
    expect(child.worktree!.base).toBe(gitIn(place, 'rev-parse', 'HEAD'))
    gitIn(place, 'commit', '-q', '--allow-empty', '-m', 'work')
    let pr: { number: number; state: 'open' | 'merged'; url: string } | null = null
    remote.mgr.merges.prLookup = async () => pr
    remote.mgr.merges.prPollMs = 0
    const shown = async () => {
      await remote.mgr.merges.refreshMergedWorktrees(child.projectId!)
      const { worktreeMerged, worktreePr } = childOf(r)
      return [worktreeMerged, worktreePr?.state]
    }
    expect(await shown()).toEqual([false, undefined])
    pr = { number: 7, state: 'open', url: 'https://github.com/me/app/pull/7' }
    expect(await shown()).toEqual([false, 'open'])
    pr = { ...pr, state: 'merged' }
    expect(await shown()).toEqual([true, 'merged'])
    const u = await ui(hub.port)
    const row = (await u.call('sessions.list')).find((s: { id: string }) => s.id === `m1.${child.id}`)
    expect(row).toMatchObject({ worktreeMerged: true, worktreePr: { number: 7, state: 'merged' } })
  })

  it("starts a place's own child with a worktree from the branch of its parent, as a child here", async () => {
    const { remote, start, childOf } = await rig()
    remote.mgr.preferences.store.setUiPreferences({ agentDepth: 2 })
    const parent = childOf(await start())
    gitIn(parent.worktree!.path, 'commit', '-q', '--allow-empty', '-m', 'only in the place')
    const r = await remote.mgr.sessions.start(parent.id, { task: 'go deeper', worktree: true })
    if (r.state !== 'started') throw new Error(JSON.stringify(r))
    const { worktree } = remote.mgr.table.listSessions().find((s) => s.id === r.session.id)!
    expect(gitIn(worktree!.path, 'log', '-1', '--format=%s')).toBe('only in the place')
  })

  it('keeps an idle parent awake while its child there is in a turn, and not for one that cannot be reached', async () => {
    const { remote, hub, start, childOf } = await rig()
    const r = await start({ task: 'a long job' })
    if (!r.ok) throw new Error(r.error)
    const waits = () => hub.mgr.processes.waitsOn('h1')
    await eventually(() => waits().includes(r.sessionId))
    remote.mgr.inputs.interrupt(childOf(r).id)
    await eventually(() => waits().length === 0)
    await start({ task: 'a question about this' })
    await eventually(() => waits().length === 1)
    await hub.links.disconnect('m1')
    await eventually(() => waits().length === 0)
  })

  it('lists its children there with their state when it is handed off, and they follow the new session', async () => {
    const { hub, start, records } = await rig()
    const working = await start({ task: 'a long job' })
    const asking = await start({ task: 'a question about this' })
    const done = await start()
    if (!working.ok || !asking.ok || !done.ok) throw new Error('not started')
    const row = (id: string) => hub.mgr.late.reader.peek()!.sessionRow(id)
    await eventually(() => row(working.sessionId)?.state === 'working' && !!row(asking.sessionId)?.pendingQuestions.length && row(done.sessionId)?.state === 'waiting_input')
    const heir = await hub.mgr.handoffs.handoffFlow.forWindow('h1', { tool: 'claude', deleteOld: false }, false)
    const { note } = hub.store.messages.loadMessages(heir.id, 50).map((m) => m.payload as { type?: string; note?: string }).find((p) => p.type === 'handoff')!
    expect(note).toContain(`- "a long job on Remote box" — working — handle: ${working.sessionId}.`)
    expect(note).toContain(`- "a question about this on Remote box" — waiting on a question — handle: ${asking.sessionId}.`)
    expect(note).toContain('- 1 finished session — finished.')
    expect(note).toContain(`- "a long job on Remote box" — working — id: ${working.sessionId}`)
    expect(records().map((x) => x.callerId)).toEqual([heir.id, heir.id, heir.id])
  })

  it('hands a child there off in its own clone, and the new session keeps the parent here, which one this computer did not start never gets', async () => {
    const { remote, hub, start, childOf, records } = await rig()
    const u = await ui(hub.port)
    const r = await start()
    const child = childOf(r)
    const { heir } = await u.call('agents.handoff', { sessionId: `m1.${child.id}`, tool: 'claude' })
    const there = remote.mgr.table.listSessions().find((s) => `m1.${s.id}` === heir.id)!
    expect(there).toMatchObject({ projectId: child.projectId, folder: child.folder, worktree: child.worktree, startedFromHub: true, level: 2 })
    await eventually(() => records().length === 2)
    expect(records()).toMatchObject([{ sessionId: `m1.${child.id}`, callerId: 'h1' }, { sessionId: heir.id, callerId: 'h1' }])
    hub.mgr.remote.linkedHost.observeLinked({ type: 'handoff', sessionId: heir.id, fromSessionId: 'm1.own' })
    expect(records()).toHaveLength(2)
    expect((await u.call('sessions.list')).find((s: { id: string }) => s.id === heir.id)).toMatchObject({ askedBy: 'h1' })
    expect(hub.mgr.remote.linkedHost.remoteAgentParent(heir.id)).toBe('h1')
    const toParent = (id: string) => remote.mail!.across.send(id, { to: 'parent', text: 'The parser is done.', needsReply: false })
    expect(await toParent(there.id)).toEqual(await toParent(child.id))
  })

  it('leaves the new session of a child in another project there without a parent, as here', async () => {
    const { hub, start, childOf, records } = await rig()
    const u = await ui(hub.port)
    const child = childOf(await start({ machine: undefined, project: 'm1.p-app' }))
    expect(child).toMatchObject({ projectId: 'p-app', startedFromHub: true })
    const { heir } = await u.call('agents.handoff', { sessionId: `m1.${child.id}`, tool: 'claude' })
    await eventually(() => hub.mgr.late.reader.peek()!.sessionRow(heir.id) !== null)
    expect(records()).toMatchObject([{ sessionId: `m1.${child.id}` }])
  })

  describe('handed off by the Assistant here', () => {
    async function assistantRig() {
      const at = await rig()
      const orch = (await at.hub.mgr.assistantSlot.assistant()).id
      const handoff = (sessionId: string, more: Record<string, unknown> = {}) => at.hub.mgr.assistantSlot.runCentraluTool(orch, 'centralu', { action: 'handoff_session', args: { sessionId, ...more } })
      const r = await at.start()
      if (!r.ok) throw new Error(r.error)
      const row = () => at.hub.mgr.late.reader.peek()!.sessionRow(r.sessionId)
      await eventually(() => row()?.state === 'waiting_input')
      return { ...at, handoff, child: at.childOf(r), linkedId: r.sessionId, row }
    }

    it('goes as one here: the original is told and stays, and nothing counts as the choice of the person', async () => {
      const { remote, remoteStore, handoff, child, linkedId, noticesOf } = await assistantRig()
      const said = await handoff(linkedId, { tool: 'codex', instructions: 'Finish the parser, then stop.' })
      expect(said.isError, said.text).toBeFalsy()
      expect(said.text).toMatch(/^Handed off "say hello" \(m1\.[0-9a-f]{8}\) to a fresh codex session m1\.[0-9a-f]{8} of the same name, starting from a note built from the record \(".*handoff.*"\)\./)
      const [original, heir] = remote.mgr.table.listSessions().filter((s) => s.projectId === child.projectId).sort((a) => (a.id === child.id ? -1 : 1))
      expect(original!.id).toBe(child.id)
      expect(heir).toMatchObject({ tool: 'codex', name: 'say hello', folder: child.folder })
      expect(heir!.starred).toBeFalsy()
      expect(remoteStore.projects.listProjects().find((p) => p.id === child.projectId)!.defaultTool).not.toBe('codex')
      expect(JSON.stringify(remoteStore.messages.loadMessages(child.id, 50))).toContain(`handed this session off to a fresh codex session [${heir!.id}]`)
      expect(noticesOf(heir!.id)).toContain('Finish the parser, then stop.')
    })

    it('is refused for a session in a turn or with background work, as here, and starts nothing', async () => {
      const { remote, handoff, child, linkedId, row } = await assistantRig()
      const count = () => remote.mgr.table.listSessions().length
      remote.mgr.events.onEvent({ type: 'background_tasks', sessionId: child.id, live: [{ id: 'b1', kind: 'shell', description: 'build', status: 'running' }] })
      await eventually(() => row()?.backgroundTasks.length === 1)
      expect(await handoff(linkedId)).toMatchObject({ isError: true, text: expect.stringContaining('"say hello" has background work still running, so nothing was handed off.') })
      remote.mgr.events.onEvent({ type: 'background_tasks', sessionId: child.id, live: [] })
      await eventually(() => row()?.backgroundTasks.length === 0)
      await remote.mgr.inputs.send(child.id, 'a long job')
      await eventually(() => row()?.state === 'working')
      expect(await handoff(linkedId)).toMatchObject({ isError: true, text: expect.stringContaining('"say hello" is mid-turn (working), so nothing was handed off.') })
      expect(count()).toBe(1)
    })

    it('says that its computer cannot be reached', async () => {
      const { remote, handoff, linkedId, hub } = await assistantRig()
      await remote.close()
      await eventually(() => status(hub) !== 'connected')
      expect(await handoff(linkedId)).toMatchObject({ isError: true, text: expect.stringMatching(/^Remote box /) })
    })

    it('gives the reason its computer refused with', async () => {
      const { remote, handoff, linkedId } = await assistantRig()
      remote.adapters.get('codex')!.detect = async () => ({ tool: 'codex', installed: true, loggedIn: false, detail: 'Not signed in' })
      const said = await handoff(linkedId, { tool: 'codex' })
      expect(said).toMatchObject({ isError: true, text: expect.stringContaining('codex cannot start a session here: Not signed in') })
      expect(remote.mgr.table.listSessions()).toHaveLength(1)
    })

    it('does not say that nothing was done when the link dropped before the answer', async () => {
      const { remote, hub, handoff, linkedId } = await assistantRig()
      const flow = remote.mgr.handoffs.handoffFlow
      let asked = false
      flow.forHubsAssistant = () => ((asked = true), new Promise(() => {}))
      const said = handoff(linkedId)
      await eventually(() => asked)
      await hub.links.disconnect('m1')
      const { text, isError } = await said
      expect(isError).toBe(true)
      expect(text).toContain('whether it was done there is not known')
      expect(text).not.toContain('Nothing was handed off')
    })
  })
})
