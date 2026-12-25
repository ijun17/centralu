import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import type { NormalizedEvent, ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { createRpcHandler } from '../rpc.js'
import { testHost, type TestHost } from '../test-host.js'
import { CrossAdapter } from './cross-project.test-helpers.js'
import { SLOW, eventually } from '../../../../tooling/test-timing.js'
import { itSymlink } from '../link.test-helpers.js'
import { realOs } from '../os/real.js'
import { centraluOutcome, answersGolden } from './assistant-commands.test-helpers.js'

let root: string
let home: string
let centralu: string
let store: Store
let claude: CrossAdapter
let events: NormalizedEvent[]
let mgr: TestHost
let rpc: (method: string, params: unknown) => Promise<unknown>

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-newproj-')))
  home = join(root, 'home')
  mkdirSync(home)
  centralu = join(home, 'Centralu', 'projects')
  store = new Store()
  events = []
  claude = new CrossAdapter('claude')
  const adapters = new Map<ToolName, CrossAdapter>([['claude', claude]])
  const agents = adapters as unknown as Map<ToolName, AgentAdapter>
  mgr = testHost(store, agents, (e) => events.push(e))
  mgr.projects.creation.home.set(() => mgr.projects.projectsHome(process.platform, home, { USERPROFILE: home }))
  const handler = createRpcHandler(mgr, agents)
  rpc = (method, params) => handler(method, params)
})
afterEach(async () => {
  await mgr.tenure.disposeAll()
  store.close()
  rmSync(root, { recursive: true, force: true })
})

function card(sessionId: string) {
  const pending = mgr.table.listSessions().find((s) => s.id === sessionId)?.pendingApproval
  return pending?.detail.kind === 'project_create' ? { requestId: pending.requestId, detail: pending.detail } : undefined
}


async function askAssistant() {
  const made = await mgr.assistantSlot.assistant()
  await mgr.sessionSettings.updateSettings(made.id, { permissionPreset: 'ask' })
  return { ...made, permissionPreset: 'ask' as const }
}

describe('projects.create', () => {
  it('makes an empty folder in ~/Centralu/projects, making it when it is missing, and registers it', async () => {
    const info = (await rpc('projects.create', { name: 'game' })) as { id: string; name: string; path: string }
    expect(info.path).toBe(join(centralu, 'game'))
    expect(info.name).toBe('game')
    expect(readdirSync(info.path)).toEqual([])
    expect(existsSync(join(info.path, '.git'))).toBe(false)
    expect(((await rpc('projects.list', {})) as { id: string }[]).map((p) => p.id)).toEqual([info.id])
    expect(events.some((e) => e.type === 'projects_changed')).toBe(true)
  })

  it('fills the folder before it is registered, and a fill that fails leaves no folder and no project (#2885)', async () => {
    const seen: string[] = []
    const made = await mgr.projects.creation.createProject('db', undefined, undefined, (path) => {
      seen.push(...readdirSync(path), String(store.projects.listProjects().length))
      writeFileSync(join(path, 'centralu.miniapp.json'), '{}')
    })
    expect(seen).toEqual(['0'])
    expect(readdirSync(made.path)).toEqual(['centralu.miniapp.json'])
    await expect(mgr.projects.creation.createProject('broken', undefined, undefined, () => {
      throw new Error('disk full')
    })).rejects.toThrow('disk full')
    expect(existsSync(join(centralu, 'broken'))).toBe(false)
    expect(store.projects.listProjects().map((p) => p.name)).toEqual(['db'])
  })

  it('a quit waits for the folder of a project that could not be filled to be gone (#3164)', async () => {
    const quitting = testHost(store, new Map(), () => {})
    expect(await quitting.projects.deletion.settlePlace('none')).toBe('left')
    const folder = join(root, 'half')
    const files = realOs().files.promises
    const rm = files.rm
    const left: Promise<boolean>[] = []
    const spy = vi.spyOn(files, 'rm').mockImplementation(async (path, o) => {
      left.push(quitting.tenure.disposeAll().then(() => existsSync(folder)))
      let over = false
      void left[0]?.then(() => (over = true))
      for (let turn = 0; turn < 500 && !over; turn++) await new Promise((resolve) => setImmediate(resolve))
      return rm(path, o)
    })
    try {
      const filled = quitting.projects.creation.createProject('half', root, undefined, () => {
        throw new Error('no template')
      })
      await expect(filled).rejects.toThrow('no template')
      expect(await Promise.all(left)).toEqual([false])
    } finally {
      spy.mockRestore()
    }
  })

  it('registers an empty folder as trusted, so its first session reads the project settings (#655)', async () => {
    const info = (await rpc('projects.create', { name: 'game' })) as { id: string; path: string; trusted: boolean }
    expect(info.trusted).toBe(true)
    expect(store.projects.projectRoots().find((p) => p.id === info.id)?.trusted).toBe(true)
    const s = (await rpc('agents.createSession', { projectId: info.id, cwd: info.path, tool: 'claude' })) as { id: string }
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
    mkdirSync(centralu, { recursive: true })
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
    const bare = testHost(store, new Map(), () => {})
    await expect(bare.projects.creation.createProject('x')).rejects.toThrow(/no default location/)
    await bare.tenure.disposeAll()
  })

  it('previews where the folder would go, and why it would be refused, without making anything', async () => {
    expect(await rpc('projects.createPreview', { name: '' })).toEqual({ parent: centralu, path: null, error: null })
    expect(await rpc('projects.createPreview', { name: 'game' })).toEqual({ parent: centralu, path: join(centralu, 'game'), error: null, insideUntrusted: false })
    expect(((await rpc('projects.createPreview', { name: 'a/b' })) as { error: string }).error).toMatch(/one folder/)
    expect(existsSync(centralu)).toBe(false)
  })
})

describe('create_project (the Assistant)', () => {
  const away = 'https://127.0.0.1:1/shop.git'

  it('an empty folder in a parent inside an untrusted project asks first, under every preset (#2643)', async () => {
    const outer = join(root, 'cloned')
    mkdirSync(outer)
    const kept = (await rpc('projects.add', { path: outer })) as { id: string; trusted: boolean }
    expect(kept.trusted).toBe(false)
    const orc = await askAssistant()
    for (const preset of ['auto', 'ask'] as const) {
      await mgr.sessionSettings.updateSettings(orc.id, { permissionPreset: preset })
      const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: preset, parent: outer } })
      await eventually(() => !!card(orc.id))
      expect(card(orc.id)!.detail, preset).toEqual({ kind: 'project_create', name: preset, path: join(outer, preset) })
      mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
      expect((await call).text).toMatch(/did not approve/)
      expect(existsSync(join(outer, preset))).toBe(false)
    }
  })

  itSymlink('a parent that names an untrusted project another way, or a share, asks first too, auto included (#3163)', async () => {
    const outer = join(root, 'cloned')
    mkdirSync(join(outer, 'deep'), { recursive: true })
    await rpc('projects.add', { path: outer })
    const link = join(root, 'cloned-link')
    symlinkSync(join(outer, 'deep'), link, 'junction')
    const macLongSpelling = `/System/Volumes/Data${outer}`
    const shareOfAnotherFolder = `\\\\localhost\\${home[0]}$${home.slice(2)}`
    const orc = await askAssistant()
    await mgr.sessionSettings.updateSettings(orc.id, { permissionPreset: 'auto' })
    for (const parent of [link, macLongSpelling, shareOfAnotherFolder].filter((p) => existsSync(p))) {
      const call = mgr.projects.creation.createProjectWhere(orc.id, { name: 'inner', parent })
      await eventually(() => !!card(orc.id))
      mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
      expect((await call).ok, parent).toBe(false)
      expect(existsSync(join(parent, 'inner')), parent).toBe(false)
    }
  })

  it('an empty folder in any other parent is made and trusted with no card under auto, and asks first under ask (#3163)', async () => {
    const parent = join(root, 'work')
    mkdirSync(parent)
    const orc = await askAssistant()
    await mgr.sessionSettings.updateSettings(orc.id, { permissionPreset: 'auto' })
    const r = await centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'auto', parent } })
    expect(card(orc.id)).toBeUndefined()
    expect(r.isError, r.text).toBeFalsy()
    const listed = (await rpc('projects.list', {})) as { path: string; trusted: boolean }[]
    expect(listed.find((p) => p.path === join(parent, 'auto'))?.trusted).toBe(true)
    await mgr.sessionSettings.updateSettings(orc.id, { permissionPreset: 'ask' })
    const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'ask', parent } })
    await eventually(() => !!card(orc.id))
    expect(card(orc.id)!.detail).toEqual({ kind: 'project_create', name: 'ask', path: join(parent, 'ask') })
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    expect((await call).text).toMatch(/did not approve/)
    expect(existsSync(join(parent, 'ask'))).toBe(false)
  })

  it('the default location inside an untrusted project asks first, auto included; trusted, it does not (#2643)', async () => {
    const held = (await rpc('projects.add', { path: home })) as { id: string }
    const orc = await askAssistant()
    await mgr.sessionSettings.updateSettings(orc.id, { permissionPreset: 'auto' })
    const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'inner' } })
    await eventually(() => !!card(orc.id))
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    expect((await call).text).toMatch(/did not approve/)
    expect(existsSync(join(centralu, 'inner'))).toBe(false)
    await rpc('projects.setTrusted', { projectId: held.id, trusted: true })
    expect((await centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'inner' } })).isError).toBeFalsy()
  })

  itSymlink('the default location inside an untrusted project kept through a link to it asks first too (#2643)', async () => {
    const link = join(root, 'home-link')
    symlinkSync(home, link, 'junction')
    await rpc('projects.add', { path: link })
    const orc = await askAssistant()
    await mgr.sessionSettings.updateSettings(orc.id, { permissionPreset: 'auto' })
    const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'inner' } })
    await eventually(() => !!card(orc.id))
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    expect((await call).text).toMatch(/did not approve/)
  })

  it('an empty folder is made and trusted at once, with no card, under every preset (#2643)', async () => {
    const orc = await askAssistant()
    for (const preset of ['auto', 'ask'] as const) {
      await mgr.sessionSettings.updateSettings(orc.id, { permissionPreset: preset })
      const r = await centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: preset, ...(preset === 'ask' ? { parent: '  ' } : {}) } })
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

  it.each(['auto', 'ask'] as const)('%s: create_project follows the caller preset on every call', async (preset) => {
    const orc = await askAssistant()
    await mgr.sessionSettings.updateSettings(orc.id, { permissionPreset: preset })
    for (const name of ['first', 'second']) {
      const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name, git: away, ...(name === 'second' ? { parent: root } : {}) } })
      if (preset !== 'auto') {
        await eventually(() => !!card(orc.id))
        expect(existsSync(join(centralu, name))).toBe(false)
        mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
      }
      const result = await call
      expect(result.text).toMatch(preset === 'auto' ? /^Nothing was made: / : /did not approve/)
      expect(existsSync(join(centralu, name))).toBe(false)
      expect(card(orc.id)).toBeUndefined()
    }
  })

  it('raises a card with the full path, makes nothing until the person approves, then makes and registers it', async () => {
    const orc = await askAssistant()
    const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'shop', git: away } })
    await eventually(() => !!card(orc.id))
    expect(card(orc.id)!.detail).toEqual({ kind: 'project_create', name: 'shop', path: join(centralu, 'shop'), source: { git: away } })
    expect(mgr.table.listSessions().find((s) => s.id === orc.id)?.state).toBe('waiting_approval')
    expect(existsSync(join(centralu, 'shop'))).toBe(false)
    expect((await rpc('projects.list', {})) as unknown[]).toEqual([])
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'allow')
    expect((await call).text).toMatch(/^Nothing was made: /)
    expect(events.some((e) => e.type === 'notice' && e.sessionId === orc.id && /Cloning/.test(e.text))).toBe(true)
  })

  it('makes nothing when the person denies it', async () => {
    const orc = await askAssistant()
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
    const orc = await askAssistant()
    const early = await centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'old' } })
    expect(early).toEqual({ text: `Nothing was made: Something named "old" is already in ${centralu} — choose another name.`, isError: true })
    expect(card(orc.id)).toBeUndefined()

    const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'late', git: away } })
    await eventually(() => !!card(orc.id))
    mkdirSync(join(centralu, 'late'))
    writeFileSync(join(centralu, 'late', 'keep.txt'), 'mine')
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'allow')
    const r = await call
    expect(r).toEqual({ text: `Nothing was made: Something named "late" is already in ${centralu} — choose another name.`, isError: true })
    expect(readdirSync(join(centralu, 'late'))).toEqual(['keep.txt'])
    expect((await rpc('projects.list', {})) as unknown[]).toEqual([])
  })

  it("refuses an address it does not clone, and a folder that is not a full path, in the window's own sentence", async () => {
    const orc = await askAssistant()
    const git = await centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'x', git: 'git://host/repo' } })
    expect(git.text).toBe('Nothing was made: git:// addresses are not cloned — only https://, ssh:// and user@host:path.')
    const added = await centraluOutcome(mgr, orc.id, { action: 'add_project', args: { path: 'relative/folder' } })
    expect(added.text).toBe('Nothing was added: Give the folder\'s full path: "relative/folder" is not one.')
    expect(card(orc.id)).toBeUndefined()
  })

  it('withdraws the card when the call is stopped, and makes nothing', async () => {
    const orc = await askAssistant()
    const stop = new AbortController()
    const call = mgr.projects.creation.createProjectWhere(orc.id, { name: 'shop', source: { git: away } }, stop.signal)
    await eventually(() => !!card(orc.id))
    stop.abort()
    expect((await call).ok).toBe(false)
    expect(card(orc.id)).toBeUndefined()
    expect(existsSync(join(centralu, 'shop'))).toBe(false)
  })

  it('"always" on the card makes this one folder and remembers nothing', async () => {
    const orc = await askAssistant()
    const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'one', git: away } })
    await eventually(() => !!card(orc.id))
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'always')
    await call
    const second = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'two', git: away } })
    await eventually(() => !!card(orc.id))
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    expect((await second).isError).toBe(true)
    expect(existsSync(join(centralu, 'two'))).toBe(false)
  })
})

describe('places.make', () => {
  const HUB = { id: 'hub-1', name: 'Mac' }
  const LINK = 7
  const spec = { project: { id: 'p-hub', name: 'shop' }, git: 'https://github.com/me/shop.git', branch: 'centralu/fix-login-1a2b' }
  let worktrees: string
  let placeStore: Store
  let host: TestHost
  let placeClaude: CrossAdapter
  let call: ReturnType<typeof createRpcHandler>
  type Made = { id: string; name: string; path: string; trusted: boolean; placeOf?: unknown; base: string }
  const git = (cwd: string, args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe', encoding: 'utf8' })

  beforeEach(() => {
    worktrees = join(root, 'worktrees')
    const source = join(root, 'source')
    mkdirSync(source)
    git(source, ['init', '-q', '-b', 'main'])
    writeFileSync(join(source, 'README.md'), 'shop\n')
    git(source, ['add', 'README.md'])
    git(source, ['commit', '-q', '-m', 'one'])
    placeStore = new Store()
    placeClaude = new CrossAdapter('claude')
    const adapters = new Map<ToolName, AgentAdapter>([['claude', placeClaude]])
    host = testHost(placeStore, adapters, () => {}, undefined, { worktreeRoot: worktrees })
    host.projects.creation.clonePlace = async (_git, into) => void git(root, ['clone', '-q', '--', source, into])
    call = createRpcHandler(host, adapters, { hubs: { offer: () => {}, on: (client) => (client === LINK ? HUB : undefined) } })
  })
  afterEach(async () => {
    await host.tenure.disposeAll()
    placeStore.close()
  })

  it("makes a clone on a new branch in the worktrees folder, named as the hub's project, trusted, recorded as made from it", async () => {
    const info = (await call('places.make', spec, { client: LINK })) as Made
    expect(info.name).toBe('shop')
    expect(info.path.startsWith(join(worktrees, 'places'))).toBe(true)
    expect(basename(info.path)).toBe('shop')
    expect(info.trusted).toBe(true)
    expect(info.placeOf).toEqual({ hubId: 'hub-1', projectId: 'p-hub', hubName: 'Mac' })
    expect(info.base).toMatch(/^main at [0-9a-f]{7,}$/)
    expect(execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: info.path, encoding: 'utf8' }).trim()).toBe(spec.branch)
    expect(readdirSync(info.path)).toContain('README.md')
    expect(await call('projects.list', {})).toEqual([expect.objectContaining({ id: info.id, placeOf: { hubId: 'hub-1', projectId: 'p-hub', hubName: 'Mac' } })])
  })

  it('makes a new place each time, never one made before', async () => {
    const one = (await call('places.make', spec, { client: LINK })) as Made
    const two = (await call('places.make', spec, { client: LINK })) as Made
    expect(two.id).not.toBe(one.id)
    expect(two.path).not.toBe(one.path)
  })

  it('is refused on a connection no hub offered itself on, and makes nothing', async () => {
    await expect(call('places.make', spec, { client: 8 })).rejects.toThrow('Only a linked computer makes a place here')
    await expect(call('places.make', spec)).rejects.toThrow('Only a linked computer makes a place here')
    expect(existsSync(worktrees)).toBe(false)
    expect(placeStore.projects.listProjects()).toEqual([])
  })

  it('leaves nothing behind when the clone fails: no folder, no project, no record', async () => {
    host.projects.creation.clonePlace = async () => {
      throw new Error('There is no repository at github.com/me/shop (or it is private and needs a sign-in).')
    }
    await expect(call('places.make', spec, { client: LINK })).rejects.toThrow('There is no repository')
    expect(readdirSync(join(worktrees, 'places'))).toEqual([])
    expect(placeStore.projects.listProjects()).toEqual([])
    expect(placeStore.projects.unfinishedPlaces()).toEqual([])
  })

  it('is removed as the next host starts when a host stopped while making it; a place whose project was deleted keeps its folder', async () => {
    const kept = (await call('places.make', spec, { client: LINK })) as Made
    writeFileSync(join(kept.path, 'notes.md'), 'not committed\n')
    const deleted = (await call('places.make', spec, { client: LINK })) as Made
    await call('projects.delete', { projectId: deleted.id })
    const stopped = randomUUID()
    placeStore.projects.beginPlace(stopped, { hub: HUB, project: spec.project })
    mkdirSync(join(worktrees, 'places', stopped, 'shop'), { recursive: true })
    writeFileSync(join(worktrees, 'places', stopped, 'shop', 'README.md'), '')
    const older = randomUUID()
    placeStore.settings.setAppSetting(`place_of:${older}`, JSON.stringify({ hub: HUB, project: spec.project }))
    mkdirSync(join(worktrees, 'places', older, 'shop'), { recursive: true })
    const next = testHost(placeStore, new Map(), () => {}, undefined, { worktreeRoot: worktrees })
    try {
      expect(existsSync(join(worktrees, 'places', stopped))).toBe(true)
      await eventually(() => !existsSync(join(worktrees, 'places', stopped)) && placeStore.projects.unfinishedPlaces().length === 0)
      await next.tenure.tidy()
      expect(existsSync(kept.path)).toBe(true)
      expect(existsSync(deleted.path)).toBe(true)
      expect(existsSync(join(worktrees, 'places', older, 'shop'))).toBe(true)
    } finally {
      await next.tenure.disposeAll()
    }
  })

  it('one begun while the clean-up at a start runs is not taken for one the last host left', async () => {
    const next = testHost(placeStore, new Map(), () => {}, undefined, { worktreeRoot: worktrees })
    const begun = randomUUID()
    try {
      placeStore.projects.beginPlace(begun, { hub: HUB, project: spec.project })
      mkdirSync(join(worktrees, 'places', begun, 'shop'), { recursive: true })
      await next.tenure.tidy()
      expect(existsSync(join(worktrees, 'places', begun, 'shop'))).toBe(true)
      expect(placeStore.projects.unfinishedPlaces()).toEqual([begun])
    } finally {
      await next.tenure.disposeAll()
    }
  })

  it('one made while the clean-up at a start runs is not settled before its session comes', async () => {
    const next = testHost(placeStore, new Map(), () => {}, undefined, { worktreeRoot: worktrees })
    try {
      const made = (await call('places.make', spec, { client: LINK })) as Made
      await next.tenure.tidy()
      expect(existsSync(join(made.path, 'README.md'))).toBe(true)
      expect(placeStore.projects.listProjects().map((p) => p.id)).toEqual([made.id])
    } finally {
      await next.tenure.disposeAll()
    }
  }, 30_000 * SLOW)

  it('one left part way that cannot be removed keeps none of the others', async () => {
    const [held, free] = [randomUUID(), randomUUID()]
    for (const id of [held, free]) {
      placeStore.projects.beginPlace(id, { hub: HUB, project: spec.project })
      mkdirSync(join(worktrees, 'places', id, 'shop'), { recursive: true })
    }
    const files = realOs().files.promises
    const rm = files.rm
    const spy = vi.spyOn(files, 'rm').mockImplementation(async (path, opts) => {
      if (String(path).includes(held)) throw new Error('EBUSY')
      return rm(path, opts)
    })
    const next = testHost(placeStore, new Map(), () => {}, undefined, { worktreeRoot: worktrees })
    try {
      await next.tenure.tidy()
      expect(placeStore.projects.unfinishedPlaces()).toEqual([held])
    } finally {
      await next.tenure.disposeAll()
      spy.mockRestore()
    }
  })

  it('refuses a branch that is not one, and an address it does not clone, before making anything', async () => {
    await expect(call('places.make', { ...spec, branch: 'no..dots' }, { client: LINK })).rejects.toThrow('is not a branch name')
    await expect(call('places.make', { ...spec, git: 'ext::sh -c touch% /tmp/x' }, { client: LINK })).rejects.toThrow()
    expect(existsSync(worktrees)).toBe(false)
  })

  it('keeps its record only for a place, and deletes it with the project', async () => {
    const info = (await call('places.make', spec, { client: LINK })) as Made
    placeStore.projects.addProject({ id: 'own', path: join(root, 'own'), name: 'own' })
    expect(placeStore.projects.placeOf('own')).toBeUndefined()
    expect(placeStore.projects.placeOf(info.id)).toEqual({ hubId: 'hub-1', projectId: 'p-hub', hubName: 'Mac' })
    await call('projects.delete', { projectId: info.id })
    expect(placeStore.projects.placeOf(info.id)).toBeUndefined()
    expect(placeStore.settings.appSetting(`place_of:${info.id}`)).toBeNull()
  })

  const sessionIn = async (place: Made) => ((await call('agents.createSession', { projectId: place.id, cwd: place.path, tool: 'claude' })) as { id: string }).id
  const archive = (sessionId: string) => call('agents.deleteSession', { sessionId })
  const settled = (place: Made) => host.projects.deletion.settlePlace(place.id)

  it('goes, folder, project and record, when its last session is archived and nothing in it is unsaved (#2677 D2)', async () => {
    const place = (await call('places.make', spec, { client: LINK })) as Made
    const [one, two] = [await sessionIn(place), await sessionIn(place)]
    await archive(one)
    await settled(place)
    expect(existsSync(place.path)).toBe(true)
    await archive(two)
    await eventually(() => readdirSync(join(worktrees, 'places')).length === 0 && placeStore.projects.listProjects().length === 0)
    expect(placeStore.settings.appSetting(`place_of:${place.id}`)).toBeNull()
  })

  it('stays while the process of a start that was given up on may still come up in it', async () => {
    const place = (await call('places.make', spec, { client: LINK })) as Made
    const before = await sessionIn(place)
    const create = placeClaude.createSession.bind(placeClaude)
    let answer = () => {}
    const starting = vi.spyOn(placeClaude, 'createSession').mockImplementationOnce(async (...a) => {
      await new Promise<void>((r) => (answer = r))
      return create(...a)
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const failed = expect(sessionIn(place)).rejects.toThrow(/did not finish within 150 seconds/)
      await vi.waitFor(() => expect(starting).toHaveBeenCalled())
      await vi.advanceTimersByTimeAsync(150_000)
      await failed
    } finally {
      vi.useRealTimers()
    }
    await archive(before)
    expect(await settled(place)).toBe('left')
    expect(existsSync(place.path)).toBe(true)
    answer()
    await eventually(() => host.table.starting.size === 0)
    expect(await settled(place)).toBe('gone')
  })

  it('stays when a session came into its folder after the round had read which folders are in use', async () => {
    const place = (await call('places.make', spec, { client: LINK })) as Made
    host.table.starting.set('came', { projectId: 'other', cwd: place.path } as never)
    expect(await host.projects.deletion.settlePlace(place.id, [])).toBe('left')
    expect(existsSync(place.path)).toBe(true)
    host.table.starting.delete('came')
    expect(await settled(place)).toBe('gone')
  })

  it('goes while a window watches folders in its clone, which on Windows holds the folder too (#2932)', async () => {
    const place = (await call('places.make', spec, { client: LINK })) as Made
    expect(await call('fs.watch', { projectId: place.id, paths: [''] }, { client: 9 })).toEqual({ watched: 1 })
    await archive(await sessionIn(place))
    await eventually(() => readdirSync(join(worktrees, 'places')).length === 0 && placeStore.projects.listProjects().length === 0)
  }, 30_000 * SLOW)

  it('goes whole when its paths are longer than Windows allows by default (#2915)', async () => {
    const place = (await call('places.make', spec, { client: LINK })) as Made
    writeFileSync(join(place.path, '.git', 'info', 'exclude'), 'node_modules\n')
    const deep = join(place.path, 'node_modules', ...Array.from({ length: 12 }, (_, i) => `package-with-a-long-name-${i}`))
    mkdirSync(deep, { recursive: true })
    writeFileSync(join(deep, 'index.js'), '')
    expect(deep.length).toBeGreaterThan(300)
    await archive(await sessionIn(place))
    await eventually(() => readdirSync(join(worktrees, 'places')).length === 0 && placeStore.projects.listProjects().length === 0)
  })

  it('stays whole when it cannot be moved aside, as with a process still running in it, for the next start to try again', async () => {
    const place = (await call('places.make', spec, { client: LINK })) as Made
    mkdirSync(join(worktrees, 'places', `.gone-${place.id}`, 'left'), { recursive: true })
    await archive(await sessionIn(place))
    await settled(place)
    expect([existsSync(join(place.path, 'README.md')), placeStore.projects.placeOf(place.id)]).toEqual([true, { hubId: HUB.id, projectId: 'p-hub', hubName: HUB.name }])
    expect(placeStore.projects.listProjects().map((p) => p.id)).toEqual([place.id])
  }, 30_000 * SLOW)

  it('is kept as a place, its record and trust as they were, when its clone holds uncommitted files, commits on any branch no remote has, a stash or a worktree (#2920)', async () => {
    const made = async () => (await call('places.make', spec, { client: LINK })) as Made
    const [dirty, committed, stashed, detached, worktreed] = [await made(), await made(), await made(), await made(), await made()]
    git(detached.path, ['switch', '-q', '--detach'])
    writeFileSync(join(detached.path, 'fix.md'), 'committed, on no branch\n')
    git(detached.path, ['add', 'fix.md'])
    git(detached.path, ['commit', '-q', '-m', 'fix'])
    git(worktreed.path, ['worktree', 'add', '-q', '-b', 'wt', join(root, 'wt')])
    writeFileSync(join(dirty.path, 'notes.md'), 'not committed\n')
    git(committed.path, ['switch', '-q', '-c', 'other'])
    writeFileSync(join(committed.path, 'fix.md'), 'committed, not pushed\n')
    git(committed.path, ['add', 'fix.md'])
    git(committed.path, ['commit', '-q', '-m', 'fix'])
    git(committed.path, ['switch', '-q', spec.branch])
    writeFileSync(join(stashed.path, 'README.md'), 'changed\n')
    git(stashed.path, ['stash', '-q'])
    for (const place of [dirty, committed, stashed, detached, worktreed]) {
      await archive(await sessionIn(place))
      expect(await settled(place)).toBe('kept')
      expect(existsSync(place.path)).toBe(true)
      expect(placeStore.projects.listProjects()).toContainEqual(expect.objectContaining({ id: place.id, trusted: true }))
    }
    expect(await call('projects.list', {})).toEqual(Array.from({ length: 5 }, () => expect.objectContaining({ placeOf: { hubId: HUB.id, projectId: 'p-hub', hubName: HUB.name } })))
  }, 30_000 * SLOW)

  it('goes once the reason to keep it has gone: as any later session is archived, or at the next start (#2920)', async () => {
    const worktreed = (await call('places.make', spec, { client: LINK })) as Made
    const dirty = (await call('places.make', spec, { client: LINK })) as Made
    const other = (await call('places.make', spec, { client: LINK })) as Made
    git(worktreed.path, ['worktree', 'add', '-q', '-b', 'wt', join(root, 'wt')])
    writeFileSync(join(dirty.path, 'notes.md'), 'not committed\n')
    await archive(await sessionIn(worktreed))
    await archive(await sessionIn(dirty))
    expect([await settled(worktreed), await settled(dirty)]).toEqual(['kept', 'kept'])
    git(worktreed.path, ['worktree', 'remove', join(root, 'wt')])
    await archive(await sessionIn(other))
    await eventually(() => !placeStore.projects.listProjects().some((p) => p.id === worktreed.id || p.id === other.id))
    expect(existsSync(join(worktrees, 'places', worktreed.id))).toBe(false)
    rmSync(join(dirty.path, 'notes.md'))
    const next = testHost(placeStore, new Map(), () => {}, undefined, { worktreeRoot: worktrees })
    try {
      await eventually(() => readdirSync(join(worktrees, 'places')).length === 0 && placeStore.projects.listProjects().length === 0)
    } finally {
      await next.tenure.disposeAll()
    }
  }, 30_000 * SLOW)

  it("takes back as a place, and settles, one an earlier build let go of, inside this machine's own places folder only (#2920)", async () => {
    const forgotten = (await call('places.make', spec, { client: LINK })) as Made
    const kept = (await call('places.make', spec, { client: LINK })) as Made
    writeFileSync(join(kept.path, 'notes.md'), 'not committed\n')
    placeStore.projects.forgetPlace(forgotten.id)
    placeStore.projects.forgetPlace(kept.id)
    const elsewhere = { id: randomUUID(), path: '' }
    elsewhere.path = join(root, 'places', elsewhere.id, 'shop')
    git(root, ['clone', '-q', '--', forgotten.path, elsewhere.path])
    placeStore.projects.addProject({ ...elsewhere, name: 'shop', trusted: true })
    const next = testHost(placeStore, new Map(), () => {}, undefined, { worktreeRoot: worktrees })
    try {
      await eventually(() => !existsSync(join(worktrees, 'places', forgotten.id)) && !placeStore.projects.listProjects().some((p) => p.id === forgotten.id))
      await next.tenure.tidy()
      expect(placeStore.projects.listProjects().map((p) => p.id).sort()).toEqual([kept.id, elsewhere.id].sort())
      expect([existsSync(kept.path), existsSync(elsewhere.path)]).toEqual([true, true])
    } finally {
      await next.tenure.disposeAll()
    }
  }, 30_000 * SLOW)

  it('settles at the next start a place no session is in, and leaves alone a project that is not a place or whose folder is not its own', async () => {
    const place = (await call('places.make', spec, { client: LINK })) as Made
    const own = join(root, 'own')
    git(root, ['clone', '-q', '--', place.path, own])
    placeStore.projects.addProject({ id: 'own', path: own, name: 'own', trusted: true })
    await archive(await sessionIn({ ...place, id: 'own', path: own }))
    await host.projects.deletion.settlePlace('own')
    expect(placeStore.projects.listProjects().map((p) => p.id)).toContain('own')
    const moved = { id: randomUUID(), path: join(root, 'moved') }
    git(root, ['clone', '-q', '--', place.path, moved.path])
    placeStore.projects.addPlace({ ...moved, name: 'shop' }, { hub: HUB, project: spec.project })
    const aside = join(worktrees, 'places', `.gone-${randomUUID()}`)
    mkdirSync(join(aside, 'shop'), { recursive: true })
    const next = testHost(placeStore, new Map(), () => {}, undefined, { worktreeRoot: worktrees })
    try {
      await eventually(() => !existsSync(place.path) && !placeStore.projects.listProjects().some((p) => p.id === place.id))
      expect(existsSync(aside)).toBe(false)
      expect(placeStore.projects.listProjects().map((p) => p.id).sort()).toEqual(['own', moved.id].sort())
      expect([existsSync(own), existsSync(moved.path), placeStore.projects.placeOf(moved.id)]).toEqual([true, true, { hubId: HUB.id, projectId: 'p-hub', hubName: HUB.name }])
    } finally {
      await next.tenure.disposeAll()
    }
  })
})

answersGolden(() => mgr, './create-project.answers.golden.txt')
