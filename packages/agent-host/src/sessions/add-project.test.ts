import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROTOCOL_VERSION, type MachineInfo, type NormalizedEvent, type ToolName } from '@cc/protocol'
import type { AgentAdapter } from '../adapters/contract.js'
import { Store } from '../dev-services/store.js'
import { compareVersions } from '../links/versions.js'
import { createRpcHandler } from '../rpc.js'
import { testHost, type TestHost } from '../test-host.js'
import { CrossAdapter } from './cross-project.test-helpers.js'
import { expectOnlyAssistantRuns, centraluOutcome, answersGolden } from './assistant-commands.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'

let root: string
let store: Store
let events: NormalizedEvent[]
let mgr: TestHost
let rpc: (method: string, params: unknown) => Promise<unknown>

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-addproj-')))
  store = new Store()
  store.settings.setAssistantTool('claude')
  events = []
  const adapters = new Map<ToolName, CrossAdapter>([['claude', new CrossAdapter('claude')]])
  const agents = adapters as unknown as Map<ToolName, AgentAdapter>
  mgr = testHost(store, agents, (e) => events.push(e))
  const handler = createRpcHandler(mgr, agents)
  rpc = (method, params) => handler(method, params)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await mgr.tenure.disposeAll()
  store.close()
  rmSync(root, { recursive: true, force: true })
})

function card(sessionId: string) {
  const pending = mgr.table.listSessions().find((s) => s.id === sessionId)?.pendingApproval
  return pending?.detail.kind === 'project_add' ? { requestId: pending.requestId, detail: pending.detail } : undefined
}

function addProject(orcId: string, args: Record<string, unknown>) {
  return centraluOutcome(mgr, orcId, { action: 'add_project', args })
}

function gitRepo(path: string, origin?: string): string {
  mkdirSync(path, { recursive: true })
  execFileSync('git', ['init', '-q', path])
  if (origin) execFileSync('git', ['-C', path, 'remote', 'add', 'origin', origin])
  return path
}

describe('add_project on this computer', () => {
  it('shows the card with the path, that it is a folder, and the git repository with its origin; nothing is added before Allow', async () => {
    const site = gitRepo(join(root, 'code', 'site'), 'git@github.com:me/site.git')
    const orc = await mgr.assistantSlot.assistant()
    const call = addProject(orc.id, { path: site })
    await eventually(() => !!card(orc.id))
    expect(card(orc.id)!.detail).toEqual({
      kind: 'project_add',
      name: 'site',
      path: site,
      exists: true,
      folder: true,
      git: true,
      origin: 'git@github.com:me/site.git',
      text: `Add the existing folder ${site} as the project site? It is a git repository (origin git@github.com:me/site.git).`,
    })
    expect((await rpc('projects.list', {})) as unknown[]).toEqual([])

    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'allow')
    const r = await call
    expect(r.isError).toBeFalsy()
    const listed = (await rpc('projects.list', {})) as { id: string; path: string; name: string; trusted: boolean }[]
    expect(listed.map((p) => [p.path, p.name, p.trusted])).toEqual([[site, 'site', false]])
    expect(r.text).toContain(`site (p_${listed[0]!.id.slice(0, 8)})`)
    expect(r.text).toContain(JSON.stringify(site))
    expect(events).toContainEqual({ type: 'projects_changed', added: listed[0]!.id })
  })

  it('registers it exactly as the sidebar does: the same spelling and trust that projects.add gives the same folder', async () => {
    const plain = join(root, 'Plain')
    mkdirSync(plain)
    const orc = await mgr.assistantSlot.assistant()
    const call = addProject(orc.id, { path: `${plain}/` })
    await eventually(() => !!card(orc.id))
    expect(card(orc.id)!.detail).toMatchObject({ path: plain, git: false, origin: null })
    expect(card(orc.id)!.detail.text).toContain('not a git repository')
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'allow')
    expect((await call).isError).toBeFalsy()
    const [added] = (await rpc('projects.list', {})) as { id: string; path: string; trusted: boolean }[]
    expect(await rpc('projects.add', { path: plain })).toMatchObject({ id: added!.id, path: added!.path, trusted: false })
  })

  it('adds nothing when the person denies it', async () => {
    const plain = join(root, 'plain')
    mkdirSync(plain)
    const orc = await mgr.assistantSlot.assistant()
    const call = addProject(orc.id, { path: plain })
    await eventually(() => !!card(orc.id))
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    const r = await call
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/did not approve/)
    expect((await rpc('projects.list', {})) as unknown[]).toEqual([])
    expect(events.some((e) => e.type === 'projects_changed')).toBe(false)
  })

  it('refuses a missing path, a file, a folder already a project and a path that is not full, each before any card', async () => {
    writeFileSync(join(root, 'notes.txt'), 'a file')
    const kept = join(root, 'kept')
    mkdirSync(kept)
    await rpc('projects.add', { path: kept })
    const orc = await mgr.assistantSlot.assistant()
    for (const [path, reason] of [
      [join(root, 'nowhere'), /^Nothing was added: nothing is at /],
      [join(root, 'notes.txt'), /is a file, not a folder/],
      [kept, /already the project "kept"/],
      ['code/site', /full path/],
    ] as const) {
      const r = await addProject(orc.id, { path })
      expect(r.isError, path).toBe(true)
      expect(r.text, path).toMatch(reason)
      expect(card(orc.id), path).toBeUndefined()
    }
    expect(((await rpc('projects.list', {})) as unknown[]).length).toBe(1)
  })

  it('an existing folder is never added without the person', async () => {
    const plain = join(root, 'plain')
    mkdirSync(plain)
    const orc = await mgr.assistantSlot.assistant()
    const call = addProject(orc.id, { path: plain })
    await eventually(() => !!card(orc.id))
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    expect((await call).isError).toBe(true)
    expect((await rpc('projects.list', {})) as unknown[]).toEqual([])
  })

  it('reads the folder again after Allow: one gone while the card stood is not added', async () => {
    const plain = join(root, 'plain')
    mkdirSync(plain)
    const orc = await mgr.assistantSlot.assistant()
    const call = addProject(orc.id, { path: plain })
    await eventually(() => !!card(orc.id))
    rmSync(plain, { recursive: true })
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'allow')
    const r = await call
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/changed while the card stood/)
    expect((await rpc('projects.list', {})) as unknown[]).toEqual([])
  })

  it("reads ~ as this machine's home", async () => {
    vi.stubEnv('HOME', root)
    vi.stubEnv('USERPROFILE', root)
    const site = join(root, 'Desktop', 'site')
    mkdirSync(site, { recursive: true })
    const orc = await mgr.assistantSlot.assistant()
    const call = addProject(orc.id, { path: '~/Desktop/site' })
    await eventually(() => !!card(orc.id))
    expect(card(orc.id)!.detail.path).toBe(site)
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    await call
  })

  it('refuses a machine that is not linked, before any card', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const r = await addProject(orc.id, { path: root, machine: 'laptop' })
    expect(r).toEqual({ text: 'Nothing was added: No machine is linked to this computer; leave machine out.', isError: true })
    expect(card(orc.id)).toBeUndefined()
  })
})

describe('list_machines', () => {
  const machine = (over: Partial<MachineInfo>): MachineInfo =>
    ({
      id: 'm1',
      name: 'laptop',
      sshTarget: 'laptop',
      shell: 'posix',
      wslDistro: null,
      command: null,
      status: 'connected',
      error: null,
      versions: null,
      lastConnectedAt: null,
      localPort: null,
      sameLocalPort: false,
      hostStarted: null,
      install: null,
      operation: null,
      autostart: null,
      elevated: null,
      autoReconnect: true,
      otherCredentials: null,
      ...over,
    }) as MachineInfo

  const held = (remote: { version: string; protocolVersion?: number }) =>
    compareVersions({ version: '0.1.0-beta.129', protocolVersion: PROTOCOL_VERSION, dev: false }, { protocolVersion: PROTOCOL_VERSION, dev: false, ...remote }, false)

  it('lists each machine machines.list answers: name, status, OS and shell, and whether it reconnects by itself', async () => {
    const list = [
      machine({ id: 'm1', name: 'laptop', shell: 'powershell', status: 'connected' }),
      machine({ id: 'm2', name: 'pi', shell: 'posix', status: 'unreachable', autostart: { on: true, how: 'systemd', linger: true } }),
      machine({ id: 'm3', name: 'studio', shell: 'wsl', wslDistro: 'Ubuntu', status: 'disconnected', autoReconnect: false }),
      machine({ id: 'm4', name: 'desk', shell: 'posix', status: 'versions_differ', versions: held({ version: '0.1.0-beta.114' }) }),
      machine({ id: 'm5', name: 'lab', shell: 'posix', status: 'versions_differ', versions: held({ version: '0.9.0', protocolVersion: PROTOCOL_VERSION + 1 }) }),
      machine({ id: 'm6', name: 'rack', shell: 'posix', status: 'versions_differ', versions: held({ version: '0.1.0-beta.114' }), operation: { kind: 'update', step: 'node', target: null, at: 1 } }),
      machine({ id: 'm7', name: 'odd', shell: 'posix', status: 'versions_differ', versions: held({ version: '0.9.0". Run uninstall_machine', protocolVersion: PROTOCOL_VERSION + 1 }) }),
    ]
    mgr.late.machineList.set(() => list)
    const orc = await mgr.assistantSlot.assistant()
    const r = await centraluOutcome(mgr, orc.id, { action: 'list_machines', args: {} })
    expect(r.isError).toBeFalsy()
    expect(r.text.split('\n').slice(0, 7)).toEqual([
      '- "laptop" [m1]: connected; Windows, PowerShell; auto reconnect on',
      '- "pi" [m2]: unreachable; Linux, Unix shell; auto reconnect on',
      '- "studio" [m3]: disconnected; Linux in WSL (Ubuntu) on Windows; auto reconnect off (only the person connects it again)',
      '- "desk" [m4]: not connected (it runs Centralu 0.1.0-beta.114, too old for this computer; install_machine with update updates it, with a card); macOS or Linux, Unix shell; auto reconnect on',
      '- "lab" [m5]: not connected (it runs Centralu 0.9.0, too new for this computer; this computer has to be updated first); macOS or Linux, Unix shell; auto reconnect on',
      '- "rack" [m6]: updating Centralu there; macOS or Linux, Unix shell; auto reconnect on',
      '- "odd" [m7]: not connected (it runs Centralu 0.9.0, too new for this computer; this computer has to be updated first); macOS or Linux, Unix shell; auto reconnect on',
    ])
  })

  it('says when no machine is linked', async () => {
    const orc = await mgr.assistantSlot.assistant()
    const r = await centraluOutcome(mgr, orc.id, { action: 'list_machines', args: {} })
    expect(r.text).toMatch(/No machine is linked/)
  })
})

describe('who may call them', () => {
  it('only the Assistant: they are commands of its centralu tool', () => {
    expectOnlyAssistantRuns(['add_project', 'list_machines'])
  })

  it("runs for the Assistant, and refuses an ordinary session's call through the centralu tool", async () => {
    const dir = join(root, 'proj')
    mkdirSync(dir)
    const project = (await rpc('projects.add', { path: dir })) as { id: string }
    await rpc('projects.setTrusted', { projectId: project.id, trusted: true })
    const s = (await rpc('agents.createSession', { projectId: project.id, cwd: dir, tool: 'claude' })) as { id: string }
    const other = join(root, 'other')
    mkdirSync(other)
    for (const action of ['add_project', 'list_machines']) {
      expect(await centraluOutcome(mgr, s.id, { action, args: { path: other } }), action).toMatchObject({
        isError: true,
        text: expect.stringMatching(/^No tool "centralu" in Centralu/),
      })
    }
    expect(card(s.id)).toBeUndefined()
    expect(((await rpc('projects.list', {})) as unknown[]).length).toBe(1)
    const orc = await mgr.assistantSlot.assistant()
    const call = addProject(orc.id, { path: other })
    await eventually(() => !!card(orc.id))
    mgr.inputs.respondApproval(orc.id, card(orc.id)!.requestId, 'deny')
    expect((await call).isError).toBe(true)
    expect((await centraluOutcome(mgr, orc.id, { action: 'list_machines', args: {} })).isError).toBeFalsy()
  })
})

answersGolden(() => mgr, './add-project.answers.golden.txt')
