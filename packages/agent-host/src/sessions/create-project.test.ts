import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import type { NormalizedEvent, ToolName, TrashedSession } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { createRpcHandler } from '../rpc.js'
import { testHost, type TestHost } from '../test-host.js'
import { CrossAdapter } from './cross-project.test-helpers.js'
import { sharedRepo } from '../shared-repo.test-helpers.js'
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
  store.settings.setAssistantTool('claude')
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

  it('an empty folder in a parent inside an untrusted project asks first (#2643)', async () => {
    const outer = join(root, 'cloned')
    mkdirSync(outer)
    const kept = (await rpc('projects.add', { path: outer })) as { id: string; trusted: boolean }
    expect(kept.trusted).toBe(false)
    const orc = await mgr.assistantSlot.assistant()
    const make = () => centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'inner', parent: outer } })
    const refused = make()
    await eventually(() => !!card(orc.id))
    expect(card(orc.id)!.detail).toEqual({ kind: 'project_create', name: 'inner', path: join(outer, 'inner') })
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    expect((await refused).text).toMatch(/did not approve/)
    expect(existsSync(join(outer, 'inner'))).toBe(false)
    const allowed = make()
    await eventually(() => !!card(orc.id))
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'always')
    expect((await allowed).isError).toBeFalsy()
    expect(existsSync(join(outer, 'inner'))).toBe(true)
  })

  itSymlink('a parent that names an untrusted project another way, or a share, asks first too (#3163)', async () => {
    const outer = join(root, 'cloned')
    mkdirSync(join(outer, 'deep'), { recursive: true })
    await rpc('projects.add', { path: outer })
    const link = join(root, 'cloned-link')
    symlinkSync(join(outer, 'deep'), link, 'junction')
    const macLongSpelling = `/System/Volumes/Data${outer}`
    const shareOfAnotherFolder = `\\\\localhost\\${home[0]}$${home.slice(2)}`
    const orc = await mgr.assistantSlot.assistant()
    for (const parent of [link, macLongSpelling, shareOfAnotherFolder].filter((p) => existsSync(p))) {
      const call = mgr.projects.creation.createProjectWhere(orc.id, { name: 'inner', parent })
      await eventually(() => !!card(orc.id))
      mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
      expect((await call).ok, parent).toBe(false)
      expect(existsSync(join(parent, 'inner')), parent).toBe(false)
    }
  })

  it('an empty folder in any other parent is made and trusted with no card (#3163)', async () => {
    const parent = join(root, 'work')
    mkdirSync(parent)
    const orc = await mgr.assistantSlot.assistant()
    const r = await centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'shop', parent } })
    expect(card(orc.id)).toBeUndefined()
    expect(r.isError, r.text).toBeFalsy()
    const listed = (await rpc('projects.list', {})) as { path: string; trusted: boolean }[]
    expect(listed.find((p) => p.path === join(parent, 'shop'))?.trusted).toBe(true)
  })

  it('the default location inside an untrusted project asks first; trusted, it does not (#2643)', async () => {
    const held = (await rpc('projects.add', { path: home })) as { id: string }
    const orc = await mgr.assistantSlot.assistant()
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
    const orc = await mgr.assistantSlot.assistant()
    const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'inner' } })
    await eventually(() => !!card(orc.id))
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    expect((await call).text).toMatch(/did not approve/)
  })

  it('an empty folder is made and trusted at once, with no card (#2643)', async () => {
    const orc = await mgr.assistantSlot.assistant()
    for (const name of ['plain', 'blank-parent']) {
      const r = await centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name, ...(name === 'blank-parent' ? { parent: '  ' } : {}) } })
      expect(r.isError, name).toBeFalsy()
      expect(r.text).toContain(JSON.stringify(join(centralu, name)))
      expect(card(orc.id)).toBeUndefined()
      const listed = (await rpc('projects.list', {})) as { id: string; path: string; trusted: boolean }[]
      const made = listed.find((p) => p.path === join(centralu, name))
      expect(made?.trusted, name).toBe(true)
      expect(r.text).toContain(`(p_${made!.id.slice(0, 8)}), an empty folder`)
    }
    expect(events.some((e) => e.type === 'projects_changed')).toBe(true)
  })

  it('refuses a taken name before any card, and leaves a folder that took it while the card stood', async () => {
    mkdirSync(join(centralu, 'old'), { recursive: true })
    const orc = await mgr.assistantSlot.assistant()
    const early = await centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'old' } })
    expect(early).toEqual({ text: `Nothing was made: Something named "old" is already in ${centralu} — choose another name.`, isError: true })
    expect(card(orc.id)).toBeUndefined()

    const outer = join(root, 'cloned')
    mkdirSync(outer)
    await rpc('projects.add', { path: outer })
    const call = centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'late', parent: outer } })
    await eventually(() => !!card(orc.id))
    mkdirSync(join(outer, 'late'))
    writeFileSync(join(outer, 'late', 'keep.txt'), 'mine')
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'allow')
    const r = await call
    expect(r).toEqual({ text: `Nothing was made: Something named "late" is already in ${outer} — choose another name.`, isError: true })
    expect(readdirSync(join(outer, 'late'))).toEqual(['keep.txt'])
    expect((await rpc('projects.list', {})) as unknown[]).toHaveLength(1)
  })

  it("refuses an address it does not clone, and a folder that is not a full path, in the window's own sentence", async () => {
    const orc = await mgr.assistantSlot.assistant()
    const git = await centraluOutcome(mgr, orc.id, { action: 'create_project', args: { name: 'x', git: 'git://host/repo' } })
    expect(git.text).toBe('Nothing was made: git:// addresses are not cloned — only https://, ssh:// and user@host:path.')
    const added = await centraluOutcome(mgr, orc.id, { action: 'add_project', args: { path: 'relative/folder' } })
    expect(added.text).toBe('Nothing was added: Give the folder\'s full path: "relative/folder" is not one.')
    expect(card(orc.id)).toBeUndefined()
  })

  it('withdraws the card when the call is stopped, and makes nothing; a clone stopped before it began is not begun', async () => {
    const outer = join(root, 'cloned')
    mkdirSync(outer)
    await rpc('projects.add', { path: outer })
    const orc = await mgr.assistantSlot.assistant()
    const stop = new AbortController()
    const call = mgr.projects.creation.createProjectWhere(orc.id, { name: 'shop', parent: outer }, stop.signal)
    await eventually(() => !!card(orc.id))
    stop.abort()
    expect((await call).ok).toBe(false)
    expect(card(orc.id)).toBeUndefined()
    expect(existsSync(join(outer, 'shop'))).toBe(false)
    events.length = 0
    expect(await mgr.projects.creation.createProjectWhere(orc.id, { name: 'shop', source: { git: away } }, stop.signal)).toEqual({ ok: false, error: expect.stringContaining('withdrawn') })
    expect(events.some((e) => e.type === 'notice')).toBe(false)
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

  const source = sharedRepo((dir) => {
    git(dir, ['init', '-q', '-b', 'main'])
    writeFileSync(join(dir, 'README.md'), 'shop\n')
    git(dir, ['add', 'README.md'])
    git(dir, ['commit', '-q', '-m', 'one'])
  })

  beforeEach(() => {
    worktrees = join(root, 'worktrees')
    placeStore = new Store()
    placeClaude = new CrossAdapter('claude')
    const adapters = new Map<ToolName, AgentAdapter>([['claude', placeClaude]])
    host = testHost(placeStore, adapters, () => {}, undefined, { worktreeRoot: worktrees })
    host.projects.creation.clonePlace = async (_git, into) => void git(root, ['clone', '-q', '--', source(), into])
    call = createRpcHandler(host, adapters, { hubs: { offer: () => {}, on: (client) => (client === LINK ? HUB : undefined) } })
  })
  afterEach(async () => {
    await host.tenure.disposeAll()
    placeStore.close()
  })

  const nextHost = (adapters = new Map<ToolName, AgentAdapter>()) => {
    const mark = join(worktrees, 'places', `.gone-${randomUUID()}`)
    mkdirSync(mark, { recursive: true })
    const next = testHost(placeStore, adapters, () => {}, undefined, { worktreeRoot: worktrees })
    return { next, swept: () => eventually(() => !existsSync(mark)) }
  }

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

  it('keeps the default branch as its trunk only when that is a branch name, and is made either way', async () => {
    const make = async (more: { trunk?: string } = {}) => {
      const { id, path } = await host.projects.creation.makePlace(HUB, { ...spec, ...more })
      return { id, path, trunk: host.projects.registry.trunkOf(id) }
    }
    expect((await make()).trunk).toBe('main')
    expect((await make({ trunk: '-n0' })).trunk).toBeNull()
    const own = join(root, 'source')
    cpSync(source(), own, { recursive: true })
    host.projects.creation.clonePlace = async (_git, into) => void git(root, ['clone', '-q', '--', own, into])
    git(own, ['tag', 'main'])
    expect((await make()).trunk).toBe('main')
    git(own, ['update-ref', 'refs/heads/-n0', 'main'])
    git(own, ['symbolic-ref', 'HEAD', 'refs/heads/-n0'])
    const odd = await make()
    expect(odd.trunk).toBeNull()
    const started = (await call('agents.createSession', { projectId: odd.id, cwd: odd.path, tool: 'claude', worktree: true })) as { worktree: { path: string } }
    expect(existsSync(join(started.worktree.path, 'README.md'))).toBe(true)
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

  it('leaves no project behind when its settings cannot be written', async () => {
    vi.spyOn(placeStore.projects, 'setWorktreeSetup').mockImplementation(() => {
      throw new Error('disk full')
    })
    const settings = { defaultTool: 'claude', defaultModels: {}, worktreeSetup: null } as const
    await expect(host.projects.creation.makePlace(HUB, { ...spec, settings })).rejects.toThrow('disk full')
    expect(readdirSync(join(worktrees, 'places'))).toEqual([])
    expect(placeStore.projects.listProjects()).toEqual([])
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
    const { next, swept } = nextHost()
    try {
      expect(existsSync(join(worktrees, 'places', stopped))).toBe(true)
      await eventually(() => !existsSync(join(worktrees, 'places', stopped)) && placeStore.projects.unfinishedPlaces().length === 0)
      await swept()
      expect(existsSync(kept.path)).toBe(true)
      expect(existsSync(deleted.path)).toBe(true)
      expect(existsSync(join(worktrees, 'places', older, 'shop'))).toBe(true)
    } finally {
      await next.tenure.disposeAll()
    }
  })

  it('one begun while the clean-up at a start runs is not taken for one the last host left', async () => {
    const { next, swept } = nextHost()
    const begun = randomUUID()
    try {
      placeStore.projects.beginPlace(begun, { hub: HUB, project: spec.project })
      mkdirSync(join(worktrees, 'places', begun, 'shop'), { recursive: true })
      await swept()
      expect(existsSync(join(worktrees, 'places', begun, 'shop'))).toBe(true)
      expect(placeStore.projects.unfinishedPlaces()).toEqual([begun])
    } finally {
      await next.tenure.disposeAll()
    }
  })

  it('one made while the clean-up at a start runs is left to its session', async () => {
    const { next, swept } = nextHost()
    try {
      const made = (await call('places.make', spec, { client: LINK })) as Made
      await swept()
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
    const { next, swept } = nextHost()
    try {
      await swept()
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
  const treeSession = async (place: Made) => (await call('agents.createSession', { projectId: place.id, cwd: place.path, tool: 'claude', worktree: true })) as { id: string; worktree: { path: string } }
  const archive = (sessionId: string, chosen = {}) => call('agents.deleteSession', { sessionId, ...chosen })
  const made = async () => (await call('places.make', spec, { client: LINK })) as Made
  const gone = async (place: Made) => {
    await eventually(() => !readdirSync(join(worktrees, 'places')).some((name) => name.endsWith(place.id)) && !placeStore.projects.listProjects().some((p) => p.id === place.id))
    return true
  }
  const inArchive = async (sessionId: string) => ((await call('trash.list', {})) as { sessions: TrashedSession[] }).sessions.find((s) => s.id === sessionId)

  it("goes, folder, project and record, as its last session is archived, and the archive entry still says the person's project (#3468)", async () => {
    const place = await made()
    const [one, two] = [await sessionIn(place), await sessionIn(place)]
    host.sessionSettings.rename(two, 'second')
    expect(await archive(one)).toEqual({ ok: true, folder: 'stayed', reason: 'it is in use by “second”' })
    expect(existsSync(place.path)).toBe(true)
    expect((await inArchive(one))?.worktree).toBeNull()

    expect(await archive(two)).toEqual({ ok: true, folder: 'deleted' })
    expect(await gone(place)).toBe(true)
    expect(placeStore.settings.appSetting(`place_of:${place.id}`)).toBeNull()
    expect(await inArchive(two)).toMatchObject({ project: { name: 'shop', exists: true }, worktree: null })
  })

  const startIn = (place: Made) =>
    host.starts.createSession({ projectId: place.id, cwd: place.path, tool: 'claude', fromHub: {}, startedByHub: { id: 'hub-1', name: 'Mac' }, inWorktree: { path: place.path, branch: spec.branch, base: 'main' } })

  it.each([
    ['when no session is in it', false],
    ['with what its setup wrote, when that start made it', true],
  ])('goes once a start that was given up on has answered, %s', async (_when, ofPlace) => {
    const place = await made()
    if (ofPlace) writeFileSync(join(place.path, 'setup.txt'), 'ran\n')
    const create = placeClaude.createSession.bind(placeClaude)
    let answer = () => {}
    const starting = vi.spyOn(placeClaude, 'createSession').mockImplementationOnce(async (...a) => {
      await new Promise<void>((r) => (answer = r))
      return create(...a)
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const failed = expect(ofPlace ? startIn(place) : sessionIn(place)).rejects.toThrow(/did not finish within 150 seconds/)
      await vi.waitFor(() => expect(starting).toHaveBeenCalled())
      await vi.advanceTimersByTimeAsync(150_000)
      await failed
    } finally {
      vi.useRealTimers()
    }
    expect(existsSync(place.path)).toBe(true)
    answer()
    await eventually(() => !existsSync(place.path))
    expect(await gone(place)).toBe(true)
  })

  it('goes with a start in it that failed, unless something in it would be lost', async () => {
    const [clean, dirty] = [await made(), await made()]
    writeFileSync(join(dirty.path, 'notes.md'), 'not committed\n')
    for (const place of [clean, dirty]) {
      vi.spyOn(placeClaude, 'createSession').mockRejectedValueOnce(new Error('no login'))
      await expect(sessionIn(place)).rejects.toThrow('no login')
    }
    expect([await gone(clean), existsSync(join(dirty.path, 'notes.md'))]).toEqual([true, true])
  })

  it('goes while a window watches folders in its clone, which on Windows holds the folder too (#2932)', async () => {
    const place = (await call('places.make', spec, { client: LINK })) as Made
    expect(await call('fs.watch', { projectId: place.id, paths: [''] }, { client: 9 })).toEqual({ watched: 1 })
    await archive(await sessionIn(place))
    expect(await gone(place)).toBe(true)
  }, 30_000 * SLOW)

  it('goes whole when its paths are longer than Windows allows by default (#2915)', async () => {
    const place = (await call('places.make', spec, { client: LINK })) as Made
    writeFileSync(join(place.path, '.git', 'info', 'exclude'), 'node_modules\n')
    const deep = join(place.path, 'node_modules', ...Array.from({ length: 12 }, (_, i) => `package-with-a-long-name-${i}`))
    mkdirSync(deep, { recursive: true })
    writeFileSync(join(deep, 'index.js'), '')
    expect(deep.length).toBeGreaterThan(300)
    await archive(await sessionIn(place))
    expect(await gone(place)).toBe(true)
  })

  it('stays whole when it cannot be moved aside, and the answer says so', async () => {
    const place = await made()
    mkdirSync(join(worktrees, 'places', `.gone-${place.id}`, 'left'), { recursive: true })
    expect(await archive(await sessionIn(place))).toEqual({ ok: true, folder: 'stayed', reason: 'a program or an open file there still holds it' })
    expect([existsSync(join(place.path, 'README.md')), placeStore.projects.placeOf(place.id)]).toEqual([true, { hubId: HUB.id, projectId: 'p-hub', hubName: HUB.name }])
    expect(placeStore.projects.listProjects().map((p) => p.id)).toEqual([place.id])
  }, 30_000 * SLOW)

  const commit = (cwd: string, name: string) => {
    writeFileSync(join(cwd, name), 'committed, not pushed\n')
    git(cwd, ['add', name])
    git(cwd, ['commit', '-q', '-m', name])
  }
  const LOSSES: [string, (path: string) => void, object, string][] = [
    ['uncommitted files', (path) => writeFileSync(join(path, 'notes.md'), 'not committed\n'), { dirty: true, changedFiles: 1 }, 'it holds 1 uncommitted file'],
    ['commits on another branch', (path) => (git(path, ['switch', '-q', '-c', 'other']), commit(path, 'fix.md'), git(path, ['switch', '-q', spec.branch])), { dirty: false, commits: { count: 1, on: 'no_remote' } }, 'it has 1 commit that no remote has'],
    ['a stash', (path) => (writeFileSync(join(path, 'README.md'), 'changed\n'), git(path, ['stash', '-q'])), { dirty: false, commits: { on: 'no_remote' } }, 'that no remote has'],
    ['commits on no branch and files', (path) => (git(path, ['switch', '-q', '--detach']), commit(path, 'a.md'), commit(path, 'b.md'), writeFileSync(join(path, 'c.md'), '')), { dirty: true, changedFiles: 1, commits: { count: 2, on: 'no_remote' } }, 'it holds 1 uncommitted file and has 2 commits that no remote has'],
  ]
  it.each(LOSSES)('with %s: the dialog is told, it stays when nobody was asked, with its trust, and goes when the box was ticked (#3468)', async (_what, change, told, reason) => {
    const place = await made()
    const [one, two] = [await sessionIn(place), await sessionIn(place)]
    await archive(one, { worktree: 'keep' })
    change(place.path)
    expect(await call('agents.worktreeStatus', { sessionId: two })).toMatchObject({ path: place.path, ...told })

    expect(await archive(two)).toEqual({ ok: true, folder: 'stayed', reason: expect.stringContaining(reason) })
    expect(existsSync(place.path)).toBe(true)
    expect(placeStore.projects.listProjects()).toContainEqual(expect.objectContaining({ id: place.id, trusted: true }))
    expect((await inArchive(two))?.worktree).toEqual({ path: place.path, branch: '', remove: false })

    expect(await call('trash.deleteWorktree', { sessionId: two })).toEqual({ ok: true, folder: 'deleted' })
    expect(await gone(place)).toBe(true)
    expect((await inArchive(two))?.worktree).toBeNull()
  }, 30_000 * SLOW)

  it('stays, ticked or not, while a worktree of its clone is still there, and says where', async () => {
    const place = await made()
    const wt = join(root, 'wt')
    git(place.path, ['worktree', 'add', '-q', '-b', 'wt', wt])
    const s = await sessionIn(place)
    expect(await archive(s, { worktree: 'delete' })).toEqual({ ok: true, folder: 'stayed', reason: expect.stringMatching(/^a worktree of it is at .*wt$/) })
    git(place.path, ['worktree', 'remove', wt])
    await call('trash.purge', { sessionId: s })
    expect(await gone(place)).toBe(true)
  })

  it('with a file saved late that cannot be moved back: the answer says where it is now, the next start leaves it, and the next try puts it back', async () => {
    const place = await made()
    const s = await sessionIn(place)
    const { deletion } = host.projects
    const move = deletion.moveAside.bind(deletion)
    vi.spyOn(deletion, 'moveAside').mockImplementationOnce((id, path, lost) => {
      writeFileSync(join(path, 'shop', 'late.txt'), 'only here')
      return move(id, path, async (at) => {
        const why = await lost(at)
        vi.spyOn(realOs().files.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('held'), { code: 'EPERM' }))
        return why
      })
    })
    const aside = join(worktrees, 'places', `.aside-${place.id}`)
    expect(await archive(s)).toEqual({ ok: true, folder: 'stayed', reason: `it holds 1 uncommitted file; its files are at ${aside}, as they could not be moved back` })
    const { next, swept } = nextHost()
    try {
      await swept()
      await next.worktree.removeUnstarted()
      expect(readFileSync(join(aside, 'shop', 'late.txt'), 'utf8')).toBe('only here')
    } finally {
      await next.tenure.disposeAll()
    }
    mkdirSync(place.path, { recursive: true })
    writeFileSync(join(place.path, 'made-again.txt'), '')
    await expect(call('trash.purge', { sessionId: s })).rejects.toThrow(`its files are at ${aside}, as they could not be moved back`)
    rmSync(join(worktrees, 'places', place.id), { recursive: true })
    await expect(call('trash.purge', { sessionId: s })).rejects.toThrow('it holds 1 uncommitted file')
    expect(readFileSync(join(place.path, 'late.txt'), 'utf8')).toBe('only here')
    expect((await inArchive(s))?.worktree).toMatchObject({ path: place.path })
  })

  it('refuses to delete an entry for good while its clone holds unsaved work and a session is open in a worktree of its own', async () => {
    const place = await made()
    const one = await sessionIn(place)
    const tree = await treeSession(place)
    writeFileSync(join(place.path, 'notes.md'), 'not committed\n')
    expect(await archive(one)).toEqual({ ok: true, folder: 'stayed', reason: expect.stringContaining('a worktree of it is at') })
    expect((await inArchive(one))?.worktree).toMatchObject({ path: place.path })
    await expect(call('trash.purge', { sessionId: one })).rejects.toThrow('a worktree of it is at')
    renameSync(tree.worktree.path, join(root, 'moved'))
    host.sessionSettings.rename(tree.id, 'tree')
    await expect(call('trash.purge', { sessionId: one })).rejects.toThrow('“tree” is a session of it')
  })

  it('kept by an unticked box stays, clean, also at the next start (#3468)', async () => {
    const place = await made()
    expect(await archive(await sessionIn(place), { worktree: 'keep' })).toEqual({ ok: true })
    const { next, swept } = nextHost()
    try {
      await swept()
      expect(existsSync(place.path)).toBe(true)
    } finally {
      await next.tenure.disposeAll()
    }
  })

  it('stays when nobody was asked and a file lies beside its clone', async () => {
    const place = await made()
    writeFileSync(join(place.path, '..', 'notes.txt'), 'only here')
    expect(await archive(await sessionIn(place))).toEqual({ ok: true, folder: 'stayed', reason: 'it may hold uncommitted changes (they could not be read)' })
    expect(existsSync(join(place.path, '..', 'notes.txt'))).toBe(true)
  })

  it('goes at the next start when its session never came, unless something in it would be lost or an archived session kept it', async () => {
    const [never, dirty, kept] = [await made(), await made(), await made()]
    writeFileSync(join(dirty.path, 'notes.md'), 'not committed\n')
    await archive(await sessionIn(kept), { worktree: 'keep' })
    const { next } = nextHost()
    try {
      await next.worktree.removeUnstarted()
      expect([await gone(never), existsSync(dirty.path), existsSync(kept.path)]).toEqual([true, true, true])
    } finally {
      await next.tenure.disposeAll()
    }
  }, 30_000 * SLOW)

  describe('the clean-up at the start of the host, for clones no session has', () => {
    const cleanUp = async (meanwhile: (next: TestHost) => void | Promise<void> = () => {}) => {
      const { next } = nextHost()
      try {
        await meanwhile(next)
        await next.worktree.removeUnstarted()
      } finally {
        await next.tenure.disposeAll()
      }
    }
    const stands = (place: Made) => existsSync(join(place.path, 'README.md')) && placeStore.projects.listProjects().some((p) => p.id === place.id)

    it.each([
      ['session', () => vi.spyOn(placeStore.sessions, 'folders')],
      ['project', () => vi.spyOn(placeStore.projects, 'listProjects')],
    ] as const)('leaves a clone whose %s list could not be read, and goes on to the next', async (_which, list) => {
      const [unread, next] = [await made(), await made()]
      await cleanUp(() => void list().mockImplementationOnce(() => { throw new Error('database is locked') }))
      expect([stands(unread), await gone(next)]).toEqual([true, true])
    })

    it('leaves a clone whose open session works in a worktree of its own that was moved away, and the session', async () => {
      const [place, never] = [await made(), await made()]
      const s = await treeSession(place)
      renameSync(s.worktree.path, join(root, 'moved'))
      await cleanUp()
      expect([stands(place), placeStore.trash.isTrashed(s.id), await gone(never)]).toEqual([true, false, true])
    })

    it('leaves a clone kept by an archived session that worked elsewhere: a worktree of its own, or a way to it that is gone', async () => {
      const [tree, linked, never] = [await made(), await made(), await made()]
      const s = await treeSession(tree)
      await archive(s.id, { worktree: 'keep' })
      renameSync(s.worktree.path, join(root, 'moved'))
      const way = join(root, 'way')
      symlinkSync(linked.path, way, 'junction')
      await archive((await host.starts.createSession({ projectId: linked.id, cwd: way, tool: 'claude' })).id, { worktree: 'keep' })
      unlinkSync(way)
      await cleanUp()
      expect([stands(tree), stands(linked), await gone(never)]).toEqual([true, true, true])
    })

    it('leaves a clone with a file saved after its losses were counted', async () => {
      const [place, never] = [await made(), await made()]
      await cleanUp((next) => {
        const { deletion } = next.projects
        const move = deletion.moveAside.bind(deletion)
        vi.spyOn(deletion, 'moveAside').mockImplementationOnce(async (...a) => (writeFileSync(join(place.path, 'late.txt'), ''), move(...a)))
      })
      expect([stands(place), existsSync(join(place.path, 'late.txt')), await gone(never)]).toEqual([true, true, true])
    })

    it('leaves a clone being made while it runs, and one finished since the host started', async () => {
      const never = await made()
      const clone = host.projects.creation.clonePlace
      let goOn = () => {}
      const cloning = new Promise<void>((started) => {
        host.projects.creation.clonePlace = async (...a) => {
          await clone(...a)
          started()
          await new Promise<void>((r) => (goOn = r))
        }
      })
      let half: Promise<Made> | undefined
      let finished: Made | undefined
      await cleanUp(async () => {
        half = made()
        await cloning
        host.projects.creation.clonePlace = clone
        finished = await made()
      })
      goOn()
      expect([stands((await half) as Made), stands(finished as Made), await gone(never)]).toEqual([true, true, true])
    })

    it('leaves a clone whose session is just starting', async () => {
      const place = await made()
      let answer = () => {}
      const create = placeClaude.createSession.bind(placeClaude)
      const starting = vi.spyOn(placeClaude, 'createSession').mockImplementationOnce(async (...a) => {
        await new Promise<void>((r) => (answer = r))
        return create(...a)
      })
      const next = nextHost(new Map([['claude', placeClaude]])).next
      try {
        const session = next.starts.createSession({ projectId: place.id, cwd: place.path, tool: 'claude' })
        await vi.waitFor(() => expect(starting).toHaveBeenCalled())
        await next.worktree.removeUnstarted()
        expect(stands(place)).toBe(true)
        answer()
        await session
      } finally {
        await next.tenure.disposeAll()
      }
    })

    it.each([
      ...LOSSES.map(([what, change]) => [what, change] as const),
      ['a file beside its clone', (path: string) => writeFileSync(join(path, '..', 'notes.txt'), 'only here')] as const,
      ['a git folder that cannot be read', (path: string) => writeFileSync(join(path, '.git', 'HEAD'), 'broken\n')] as const,
      ['a change git was told not to show', (path: string) => (git(path, ['update-index', '--skip-worktree', 'README.md']), writeFileSync(join(path, 'README.md'), 'changed\n'))] as const,
    ])('leaves a clone with %s', async (_what, change) => {
      const [place, never] = [await made(), await made()]
      change(place.path)
      await cleanUp()
      expect([stands(place), await gone(never)]).toEqual([true, true])
    })
  })

  it("leaves alone a project that is not a place, or whose folder is not in this machine's own places folder", async () => {
    const place = await made()
    const own = join(root, 'own')
    const elsewhere = join(root, 'places', randomUUID(), 'shop')
    for (const [id, path] of [['own', own], [randomUUID(), elsewhere]] as const) {
      git(root, ['clone', '-q', '--', place.path, path])
      placeStore.projects.addProject({ id, path, name: 'own', trusted: true })
      expect(await archive(await sessionIn({ ...place, id, path }), { worktree: 'delete' })).toEqual({ ok: true })
      expect(existsSync(path)).toBe(true)
    }
  })
})

answersGolden(() => mgr, './create-project.answers.golden.txt')
