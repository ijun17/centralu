import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { createRpcHandler } from '../rpc.js'
import { HostSessionManager } from '../host-session-manager.js'
import { projectsHome } from '../dev-services/project-folder.js'
import { CrossAdapter } from './cross-project.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { itSymlink } from '../link.test-helpers.js'
import { centraluOutcome } from './assistant-commands.test-helpers.js'

/**
 * Making a new project (#515): `projects.create` from a dialog, and the Assistant's create_project (a clone behind an
 * approval card). Every folder here is under a temp root; the "home" is a folder in it handed to the manager, so nothing is
 * ever made in the home of whoever runs the tests.
 */
let root: string
let home: string
let centralu: string
let store: Store
let claude: CrossAdapter
let events: NormalizedEvent[]
let mgr: HostSessionManager
let rpc: (method: string, params: unknown) => Promise<unknown>

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-newproj-')))
  // A home with nothing in it yet: `~/Centralu` is made on first use
  home = join(root, 'home')
  mkdirSync(home)
  centralu = join(home, 'Centralu')
  store = new Store()
  events = []
  claude = new CrossAdapter('claude')
  const adapters = new Map<ToolName, CrossAdapter>([['claude', claude]])
  const agents = adapters as unknown as Map<ToolName, AgentAdapter>
  mgr = new HostSessionManager(store, agents, (e) => events.push(e))
  mgr.projectCreation.useProjectsHome(() => projectsHome(process.platform, home, { USERPROFILE: home }))
  const handler = createRpcHandler(mgr, agents)
  rpc = (method, params) => handler(method, params)
})
afterEach(async () => {
  await mgr.tenure.disposeAll()
  store.close()
  rmSync(root, { recursive: true, force: true })
})

/** The card raised in a session, when it is a new-project card */
function card(sessionId: string) {
  const pending = mgr.listSessions().find((s) => s.id === sessionId)?.pendingApproval
  return pending?.detail.kind === 'project_create' ? { requestId: pending.requestId, detail: pending.detail } : undefined
}

describe('projects.create', () => {
  it('makes an empty folder in ~/Centralu, making ~/Centralu when it is missing, and registers it', async () => {
    const info = (await rpc('projects.create', { name: 'game' })) as { id: string; name: string; path: string }
    expect(info.path).toBe(join(centralu, 'game'))
    expect(info.name).toBe('game')
    expect(readdirSync(info.path)).toEqual([])
    // No git init: the folder is not a repository
    expect(existsSync(join(info.path, '.git'))).toBe(false)
    expect(((await rpc('projects.list', {})) as { id: string }[]).map((p) => p.id)).toEqual([info.id])
    expect(events.some((e) => e.type === 'projects_changed')).toBe(true)
  })

  it('registers an empty folder as trusted, so its first session reads the project settings (#655)', async () => {
    const info = (await rpc('projects.create', { name: 'game' })) as { id: string; path: string; trusted: boolean }
    expect(info.trusted).toBe(true)
    expect(store.projects.projectRoots().find((p) => p.id === info.id)?.trusted).toBe(true)
    const s = (await rpc('agents.createSession', { projectId: info.id, cwd: info.path, tool: 'claude' })) as { id: string }
    // `projectTrusted: true` is what makes the Claude adapter leave `settingSources` unset (project and local files read)
    expect(claude.handles.get(s.id)?.opts.projectTrusted).toBe(true)
  })

  it('registering a folder already in the list leaves its trust as it was (#655)', async () => {
    const dir = join(root, 'existing')
    mkdirSync(dir)
    const added = (await rpc('projects.add', { path: dir })) as { id: string; trusted: boolean }
    expect(added.trusted).toBe(false)
    await rpc('projects.setTrusted', { projectId: added.id, trusted: true })
    expect(((await rpc('projects.add', { path: dir })) as { trusted: boolean }).trusted).toBe(true)
    await rpc('projects.setTrusted', { projectId: added.id, trusted: false })
    expect(((await rpc('projects.add', { path: dir })) as { trusted: boolean }).trusted).toBe(false)
  })

  it('makes it in a parent given as a full path, which has to be a folder already', async () => {
    const parent = join(root, 'code')
    mkdirSync(parent)
    const info = (await rpc('projects.create', { name: 'site', parent })) as { path: string }
    expect(info.path).toBe(join(parent, 'site'))
    expect(existsSync(info.path)).toBe(true)

    await expect(rpc('projects.create', { name: 'x', parent: join(root, 'nowhere') })).rejects.toThrow(/no folder at/i)
    expect(existsSync(join(root, 'nowhere'))).toBe(false)
    await expect(rpc('projects.create', { name: 'x', parent: 'code' })).rejects.toThrow(/full path/)
  })

  itSymlink('never reuses what is there: a folder, a file or a broken link of that name is refused, and left as it was', async () => {
    mkdirSync(centralu)
    mkdirSync(join(centralu, 'taken'))
    writeFileSync(join(centralu, 'taken', 'keep.txt'), 'mine')
    writeFileSync(join(centralu, 'notes'), 'a file')
    symlinkSync(join(root, 'gone'), join(centralu, 'dangling'))
    await expect(rpc('projects.create', { name: 'taken' })).rejects.toThrow(/already in/)
    await expect(rpc('projects.create', { name: 'notes' })).rejects.toThrow(/already in/)
    await expect(rpc('projects.create', { name: 'dangling' })).rejects.toThrow(/already in/)
    expect(existsSync(join(root, 'gone'))).toBe(false)
    expect(readdirSync(join(centralu, 'taken'))).toEqual(['keep.txt'])
    expect((await rpc('projects.list', {})) as unknown[]).toEqual([])
  })

  it('refuses a name that is not one folder name', async () => {
    for (const name of ['', '..', 'a/b', '../up', 'nul', 'CON.txt']) {
      await expect(rpc('projects.create', { name }), name).rejects.toThrow()
    }
    expect(existsSync(centralu)).toBe(false)
  })

  it('is refused without a parent on a host that was given no default location — a test never writes in a real home', async () => {
    const bare = new HostSessionManager(store, new Map(), () => {})
    await expect(bare.projectCreation.createProject('x')).rejects.toThrow(/no default location/)
    await bare.tenure.disposeAll()
  })

  it('previews where the folder would go, and why it would be refused, without making anything', async () => {
    expect(await rpc('projects.createPreview', { name: '' })).toEqual({ parent: centralu, path: null, error: null, refusal: null })
    expect(await rpc('projects.createPreview', { name: 'game' })).toEqual({ parent: centralu, path: join(centralu, 'game'), error: null, refusal: null })
    expect(((await rpc('projects.createPreview', { name: 'a/b' })) as { error: string }).error).toMatch(/one folder/)
    // The fact beside the sentence, for a hub's agent (#2633)
    expect(((await rpc('projects.createPreview', { name: 'a/b' })) as { refusal: unknown }).refusal).toEqual({ reason: 'bad_name', name: 'a/b', problem: 'separator' })
    expect(existsSync(centralu)).toBe(false)
  })
})

describe('create_project (the Assistant)', () => {
  // Never served: a clone here stops at the card, or fails at once when it runs
  const away = 'https://127.0.0.1:1/shop.git'

  // A parent the model names may sit inside an untrusted project or repository, whose files a trusted session there would read
  it('an empty folder in a parent given asks first, under every preset: one inside an untrusted project is not trusted unasked (#2643)', async () => {
    const outer = join(root, 'cloned')
    mkdirSync(outer)
    const kept = (await rpc('projects.add', { path: outer })) as { id: string; trusted: boolean }
    expect(kept.trusted).toBe(false)
    const orc = await mgr.assistant()
    for (const preset of ['auto', 'safe', 'normal'] as const) {
      await mgr.updateSettings(orc.id, { permissionPreset: preset })
      const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: preset, parent: outer } })
      await eventually(() => !!card(orc.id))
      expect(card(orc.id)!.detail, preset).toEqual({ kind: 'project_create', name: preset, path: join(outer, preset) })
      mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
      expect((await call).text).toMatch(/did not approve/)
      expect(existsSync(join(outer, preset))).toBe(false)
    }
  })

  it('the default location inside an untrusted project asks first, auto included; trusted, it does not (#2643)', async () => {
    const held = (await rpc('projects.add', { path: home })) as { id: string }
    const orc = await mgr.assistant()
    await mgr.updateSettings(orc.id, { permissionPreset: 'auto' })
    const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'inner' } })
    await eventually(() => !!card(orc.id))
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    expect((await call).text).toMatch(/did not approve/)
    expect(existsSync(join(centralu, 'inner'))).toBe(false)
    await rpc('projects.setTrusted', { projectId: held.id, trusted: true })
    expect((await centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'inner' } })).isError).toBeFalsy()
  })

  // The project kept under a link names the same folder: compared as the OS layer compares paths (`isInside`, `canonicalPath`)
  itSymlink('the default location inside an untrusted project kept through a link to it asks first too (#2643)', async () => {
    const link = join(root, 'home-link')
    symlinkSync(home, link, 'junction')
    await rpc('projects.add', { path: link })
    const orc = await mgr.assistant()
    await mgr.updateSettings(orc.id, { permissionPreset: 'auto' })
    const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'inner' } })
    await eventually(() => !!card(orc.id))
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    expect((await call).text).toMatch(/did not approve/)
  })

  it('an empty folder is made and trusted at once, with no card, under every preset (#2643)', async () => {
    const orc = await mgr.assistant()
    for (const preset of ['auto', 'safe', 'normal'] as const) {
      await mgr.updateSettings(orc.id, { permissionPreset: preset })
      // A blank parent is the default location
      const r = await centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: preset, ...(preset === 'normal' ? { parent: '  ' } : {}) } })
      expect(r.isError, preset).toBeFalsy()
      expect(r.text).toContain(JSON.stringify(join(centralu, preset)))
      expect(card(orc.id)).toBeUndefined()
      const listed = (await rpc('projects.list', {})) as { id: string; path: string; trusted: boolean }[]
      const made = listed.find((p) => p.path === join(centralu, preset))
      expect(made?.trusted, preset).toBe(true)
      expect(r.text).toContain(`(p_${made!.id.slice(0, 8)}), an empty folder`)
    }
    expect(events.some((e) => e.type === 'projects_changed')).toBe(true)
  })

  it.each(['auto', 'safe', 'normal'] as const)('%s: create_project follows the caller preset on every call', async (preset) => {
    const orc = await mgr.assistant()
    await mgr.updateSettings(orc.id, { permissionPreset: preset })
    for (const name of ['first', 'second']) {
      // A clone in a parent given is asked as any clone: it is registered untrusted, wherever it is
      const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name, git: away, ...(name === 'second' ? { parent: root } : {}) } })
      if (preset !== 'auto') {
        await eventually(() => !!card(orc.id))
        expect(existsSync(join(centralu, name))).toBe(false)
        mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
      }
      const result = await call
      // Under auto the clone runs with no card, and fails: nothing answers at that address
      expect(result.text).toMatch(preset === 'auto' ? /No project was made/ : /did not approve/)
      expect(existsSync(join(centralu, name))).toBe(false)
      expect(card(orc.id)).toBeUndefined()
    }
  })

  it('raises a card with the full path, makes nothing until the person approves, then makes and registers it', async () => {
    const orc = await mgr.assistant()
    const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'shop', git: away } })
    await eventually(() => !!card(orc.id))
    expect(card(orc.id)!.detail).toEqual({ kind: 'project_create', name: 'shop', path: join(centralu, 'shop'), source: { git: away } })
    expect(mgr.listSessions().find((s) => s.id === orc.id)?.state).toBe('waiting_approval')
    // Nothing exists while the card stands
    expect(existsSync(join(centralu, 'shop'))).toBe(false)
    expect((await rpc('projects.list', {})) as unknown[]).toEqual([])
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'allow')
    // Allowed, the clone ran and failed here; that it clones and registers is clone-project.test.ts's
    expect((await call).text).toMatch(/No project was made/)
    expect(events.some((e) => e.type === 'notice' && e.sessionId === orc.id && /Cloning/.test(e.text))).toBe(true)
  })

  it('makes nothing when the person denies it', async () => {
    const orc = await mgr.assistant()
    const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'shop', git: away } })
    await eventually(() => !!card(orc.id))
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    const r = await call
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/did not approve/)
    expect(existsSync(join(centralu, 'shop'))).toBe(false)
    expect((await rpc('projects.list', {})) as unknown[]).toEqual([])
  })

  it('refuses a taken name before any card, and a name taken while the card stood, after it', async () => {
    mkdirSync(join(centralu, 'old'), { recursive: true })
    const orc = await mgr.assistant()
    const early = await centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'old' } })
    expect(early.isError).toBe(true)
    // The fact, in the tools' words (design §10), never the dialog's sentence
    expect(early.text).toContain(`Nothing was made: something named "old" is already in ${JSON.stringify(centralu)}; give another name.`)
    expect(card(orc.id)).toBeUndefined()

    const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'late', git: away } })
    await eventually(() => !!card(orc.id))
    mkdirSync(join(centralu, 'late'))
    writeFileSync(join(centralu, 'late', 'keep.txt'), 'mine')
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'allow')
    const r = await call
    expect(r.isError).toBe(true)
    expect(r.text).toContain(`Nothing was made: something named "late" is already in ${JSON.stringify(centralu)}; give another name.`)
    expect(readdirSync(join(centralu, 'late'))).toEqual(['keep.txt'])
    expect((await rpc('projects.list', {})) as unknown[]).toEqual([])
  })

  it('refuses an address it does not clone, and a folder that is not a full path, in the tools\' words', async () => {
    const orc = await mgr.assistant()
    const git = await centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'x', git: 'git://host/repo' } })
    expect(git.text).toContain('Nothing was made: the repository address is not one Centralu clones: git:// addresses are not cloned. Give an https://, ssh:// or user@host:path address.')
    const added = await centraluOutcome(mgr, orc.id, { action: 'add_project', args: { path: 'relative/folder' } })
    expect(added.text).toContain('Nothing was added: "relative/folder" is not a full path.')
    expect(card(orc.id)).toBeUndefined()
  })

  it('withdraws the card when the call is stopped, and makes nothing', async () => {
    const orc = await mgr.assistant()
    const stop = new AbortController()
    const tools = (mgr as unknown as { centraluToolsFor(id: string): { createProject: (s: { name: string; source?: { git: string } }, signal?: AbortSignal) => Promise<{ ok: boolean }> } }).centraluToolsFor(orc.id)
    const call = tools.createProject({ name: 'shop', source: { git: away } }, stop.signal)
    await eventually(() => !!card(orc.id))
    stop.abort()
    expect((await call).ok).toBe(false)
    expect(card(orc.id)).toBeUndefined()
    expect(existsSync(join(centralu, 'shop'))).toBe(false)
  })

  it('"always" on the card makes this one folder and remembers nothing', async () => {
    const orc = await mgr.assistant()
    const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'one', git: away } })
    await eventually(() => !!card(orc.id))
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'always')
    await call
    const second = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'two', git: away } })
    // Asked again: nothing was remembered
    await eventually(() => !!card(orc.id))
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    expect((await second).isError).toBe(true)
    expect(existsSync(join(centralu, 'two'))).toBe(false)
  })
})
