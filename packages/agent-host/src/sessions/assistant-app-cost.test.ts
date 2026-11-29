import type { ExternalAppInfo } from '@cc/protocol'
import { afterEach, describe, expect, it } from 'vitest'
import type { AttachedApp } from '../adapters/contract.js'
import type { Seat } from '../apps/contract.js'
import type { AppRef, ExternalApps } from '../apps/external/runtime.js'
import { AppAccess } from './app-access.js'
import { SessionAppsHub, type AppSessionKey } from './session-apps.js'
import { servedDefinitions, type ToolServingCapabilities } from './tool-cost.js'
import { SEATS } from './tool-profiles.js'

/**
 * What a session's tool list costs as it gets more apps (#1205, #2231). Since #1141 every trusted project's root app was its
 * own MCP server in the Assistant, so the list grew with each one, used or not; #1205 made the Assistant attach the one it
 * needs. Since #2231 no session carries an app's tools at all: it reaches every app through Centralu's one `app` tool, so
 * its list is Centralu's definitions whatever the number of apps it has, attached or given, on Claude and on Codex.
 *
 * Each root app here is the one create_app makes (packages/agent-host/app-template/server.mjs): the agent sees `show`
 * and `increment` (`reset` is the screen's alone), and the host adds `run_status`. Counted as the model is sent them
 * (`definitionChars`, the same count as tool-cost.ts). The before and after figures are in docs/tool-cost.md §16.
 */

const TEMPLATE_TOOLS = [
  {
    name: 'show',
    title: 'Show the count',
    description: 'Open the screen and return the current count.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'increment',
    title: 'Increment',
    description: 'Add to the count (default 1) and return the new count.',
    inputSchema: { type: 'object', properties: { by: { type: 'integer', default: 1, description: 'How much to add' } } },
    annotations: { readOnlyHint: false },
  },
]

type FakeApp = Pick<ExternalAppInfo, 'appId' | 'projectId' | 'root' | 'status' | 'name' | 'description' | 'shared'>

/** Only what the hub and AppAccess read of the runtime: the list, the known tools, and its change signal */
function fakeRuntime(apps: FakeApp[]): ExternalApps {
  return {
    list: () => apps as ExternalAppInfo[],
    knownTools: (_ref: AppRef) => TEMPLATE_TOOLS,
    tools: async () => TEMPLATE_TOOLS,
    onAppsChanged: () => () => {},
  } as unknown as ExternalApps
}

const rootApp = (n: number, status: FakeApp['status'] = 'stopped'): FakeApp => ({
  appId: `app${n}`,
  projectId: `p${n}`,
  root: true,
  status,
  name: `App ${n}`,
  description: 'A counter',
})

const ORCH: AppSessionKey = { id: 'orc', kind: 'orchestrator', projectId: null }
const CLAUDE: ToolServingCapabilities = { toolDeferral: true, instructionChannel: 'server' }
const CODEX: ToolServingCapabilities = { toolDeferral: false, instructionChannel: 'developer' }

type World = { hub: SessionAppsHub; access: AppAccess; apps: FakeApp[]; projects: { id: string; name: string; trusted: boolean }[] }
let worlds: World[] = []

/** A hub and AppAccess over `rootApps` trusted projects that are apps, plus `extra` apps as given */
function world(rootApps: number, extra: FakeApp[] = []): World {
  const apps = [...Array.from({ length: rootApps }, (_, i) => rootApp(i + 1)), ...extra]
  const projects = apps.filter((a) => a.projectId !== null).map((a) => ({ id: a.projectId!, name: `Project ${a.projectId}`, trusted: a.status !== 'untrusted' }))
  const settings = new Map<string, string>()
  const holder: { access?: AppAccess } = {}
  const hub = new SessionAppsHub(fakeRuntime(apps), {
    onDemand: { attached: (id) => holder.access?.attached(id) ?? [], allowed: (s, a) => holder.access?.allowed(s, a) ?? false },
  })
  const access = (holder.access = new AppAccess({
    hub,
    store: {
      settings: { appSetting: (k) => settings.get(k) ?? null, setAppSetting: (k, v) => void settings.set(k, v), deleteAppSetting: (k) => void settings.delete(k) },
      permissions: { getProjectConsent: () => null },
    },
    session: (id) => (id === ORCH.id ? ORCH : null),
    // The Assistant has no project for the trust gate to read (#1205)
    trustGate: () => {
      throw new Error('the Assistant passed the project-trust gate')
    },
    projects: () => projects,
    ensureAccess: async () => ({ ok: false, error: 'no card in this test' }),
  }))
  const w = { hub, access, apps, projects }
  worlds.push(w)
  return w
}

afterEach(() => {
  for (const w of worlds) {
    w.access.dispose()
    w.hub.dispose()
  }
  worlds = []
})

/**
 * A seat's whole served tool list on one CLI: Centralu's definitions, which are what the adapter sends since #2231 (no app is a
 * server of the session). `apps` is what the seat has, counted to show it adds nothing.
 */
function cost(seat: Seat, apps: readonly AttachedApp[], capabilities: ToolServingCapabilities) {
  const served = servedDefinitions(seat, capabilities)
  return {
    apps: apps.length,
    tools: served.length,
    chars: served.filter((d) => d.resident).reduce((n, d) => n + d.chars, 0) + served.filter((d) => !d.resident).reduce((n, d) => n + d.name.length, 0),
  }
}

describe("the Assistant's tool list as root apps are trusted (#1205)", () => {
  it('stays the same size with 0, 3 and 10 apps it has, on Claude and on Codex, for the Assistant and a project session alike (#2231)', async () => {
    for (const capabilities of [CLAUDE, CODEX]) {
      const sizes: { assistant: ReturnType<typeof cost>; worker: ReturnType<typeof cost> }[] = []
      for (const n of [0, 3, 10]) {
        const { hub, access } = world(n)
        const live = hub.attach(ORCH)
        for (let i = 1; i <= n; i++) expect(await access.attach(ORCH.id, `Project p${i}/app${i}`)).toMatchObject({ ok: true })
        sizes.push({ assistant: cost(SEATS.assistant, live.current(), capabilities), worker: cost(SEATS.worker, live.current(), capabilities) })
      }
      expect(sizes.map((s) => s.assistant.apps)).toEqual([0, 3, 10])
      const strip = ({ apps: _a, ...rest }: ReturnType<typeof cost>) => rest
      expect(sizes.map((s) => [strip(s.assistant), strip(s.worker)]), capabilities.instructionChannel).toEqual([0, 1, 2].map(() => [strip(sizes[0]!.assistant), strip(sizes[0]!.worker)]))
      expect(servedDefinitions(SEATS.assistant, capabilities).map((d) => d.name).filter((n) => n.startsWith('mcp__app-'))).toEqual([])
    }
  })

  it('keeps the user-folder apps attached as before: an MCP server the person approved for the Assistant is one (A-7)', () => {
    const user: FakeApp = { appId: 'browser', projectId: null, status: 'stopped', name: 'Browser', description: 'An approved MCP server' }
    expect(world(10, [user]).hub.attach(ORCH).current().map((a) => a.server)).toEqual(['app-browser'])
  })

  it("reaches a trusted project's root app by finding and attaching it, under its stable app-<id> name, and only then pays for it", async () => {
    const { hub, access } = world(10)
    const live = hub.attach(ORCH)
    expect(live.current()).toEqual([])
    const found = access.find(ORCH.id, 'app3')
    expect(found.ok && found.apps.map((a) => a.ref)).toEqual(['Project p3/app3'])
    expect(await access.attach(ORCH.id, 'Project p3/app3')).toMatchObject({ ok: true, server: 'app-app3', tools: ['show', 'increment'] })
    expect(live.current().map((a) => a.server)).toEqual(['app-app3'])
    expect((await live.tools('app-app3')).map((t) => t.name)).toEqual(['show', 'increment', 'run_status'])
    expect(hub.reach(ORCH, { projectId: 'p3', appId: 'app3' })).toEqual({ reachable: true })
    // Detached, it costs nothing again, and the same name comes back when it is attached again
    expect(access.detach(ORCH.id, 'Project p3/app3')).toMatchObject({ ok: true, server: 'app-app3' })
    expect(live.current()).toEqual([])
    expect(await access.attach(ORCH.id, 'app3')).toMatchObject({ ok: true, server: 'app-app3' })
  })

  it("is refused an untrusted project's root app: not listed, not attached, not callable", async () => {
    const { hub, access } = world(2, [rootApp(9, 'untrusted')])
    const live = hub.attach(ORCH)
    const found = access.find(ORCH.id)
    expect(found.ok && found.apps.map((a) => a.ref)).toEqual(['Project p1/app1', 'Project p2/app2'])
    expect(await access.attach(ORCH.id, 'Project p9/app9')).toMatchObject({ ok: false, error: expect.stringContaining('not trusted') })
    expect(live.current()).toEqual([])
    expect((await live.call('app-app9', 'show', {})).isError).toBe(true)
    expect(hub.reach(ORCH, { projectId: 'p9', appId: 'app9' })).toMatchObject({ reachable: false, reason: 'untrusted' })
  })

  // #1252: the reason names what the person can fix, trusting the project again
  it("says a root app it attached is untrusted once its project loses trust, and refuses its calls", async () => {
    const { hub, access, apps } = world(3)
    const live = hub.attach(ORCH)
    expect(await access.attach(ORCH.id, 'Project p2/app2')).toMatchObject({ ok: true, server: 'app-app2' })
    apps[1]!.status = 'untrusted'
    expect(hub.reach(ORCH, { projectId: 'p2', appId: 'app2' })).toEqual({ reachable: false, reason: 'untrusted' })
    expect(live.current()).toEqual([])
    expect((await live.call('app-app2', 'show', {})).isError).toBe(true)
  })

  it("never offers the Assistant a project's inner app, shared or not: its scope is the user folder and the root apps", () => {
    const inner: FakeApp = { appId: 'board', projectId: 'p1', status: 'stopped', shared: true, name: 'Board', description: '' }
    const { access } = world(1, [inner])
    const found = access.find(ORCH.id)
    expect(found.ok && found.apps.map((a) => a.ref)).toEqual(['Project p1/app1'])
  })
})
