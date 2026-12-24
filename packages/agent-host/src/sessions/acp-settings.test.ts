import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { NormalizedEvent, PermissionPreset, ToolName } from '@cc/protocol'
import { AcpAdapter } from '../adapters/acp/adapter.js'
import { FakeAcpPeer, type PeerScript } from '../adapters/acp/fake-peer.test-helpers.js'
import type { AgentAdapter } from '../adapters/contract.js'
import { openCodeProfile } from '../adapters/opencode/index.js'
import { Store } from '../dev-services/store.js'
import { testHost, type TestHost } from '../test-host.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { projectDirs } from './manager.test-helpers.js'
import { trustedProject } from './trusted-project.test-helpers.js'

class Acp extends AcpAdapter {
  readonly tool = 'opencode'
}

class OtherAcp extends AcpAdapter {
  readonly tool = 'grok'
}

const MODELS = ['old', 'new', 'newer']
const EFFORTS = ['low', 'high']
const STANDARD = { model: 'old', effort: 'low' }
const select = (id: string, category: string, currentValue: string, values: string[]) => ({ id, name: id, category, type: 'select', currentValue, options: values.map((value) => ({ value, name: value })) })

describe('a setting changed on a running session of an ACP tool', () => {
  let store: Store
  let host: TestHost
  let nextHost: () => void
  let events: NormalizedEvent[]
  let peers: FakeAcpPeer[]
  let launched: PermissionPreset[]
  let setModel: PeerScript
  let standard: typeof STANDARD
  let conversations: Map<unknown, typeof STANDARD>
  let reportsNew: boolean
  let projectId: string
  let id: string

  const agent: PeerScript = (method, params, peer) => {
    if (method === 'initialize') return { result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: {} } } }
    if (method === 'session/new' || method === 'session/load') {
      const sessionId = method === 'session/new' ? `c${conversations.size + 1}` : params.sessionId
      if (method === 'session/new') conversations.set(sessionId, { ...standard })
      const { model, effort } = conversations.get(sessionId)!
      const configOptions = [select('model', 'model', model, MODELS), select('effort', 'thought_level', effort, EFFORTS)]
      return { result: { sessionId, ...(method === 'session/load' || reportsNew ? { configOptions } : {}) } }
    }
    if (method === 'session/set_config_option') {
      const answer = setModel(method, params, peer)
      const value = String(params.value)
      const conversation = conversations.get(params.sessionId)!
      if (answer && 'result' in answer) {
        if (params.configId === 'effort') conversation.effort = value
        else if (value !== conversation.model) Object.assign(conversation, { model: value, effort: 'low' })
      }
      return answer
    }
    if (method === 'session/prompt') return { hold: true }
    return { result: {} }
  }

  let cwd: string
  const folder = projectDirs()
  beforeEach(async () => {
    store = new Store()
    cwd = folder('cc-acp-settings-')
    events = []
    peers = []
    launched = []
    setModel = () => ({ result: {} })
    standard = STANDARD
    conversations = new Map()
    reportsNew = true
    const adapter = (Tool: typeof Acp | typeof OtherAcp) => new Tool(
      {
        ...openCodeProfile(),
        detect: async () => ({ tool: 'opencode', installed: true, loggedIn: true, detail: 'fake' }),
        installedVersion: async () => null,
        launch: async (opts) => {
          launched.push(opts.permissionPreset)
          return { command: 'opencode', args: ['acp'] }
        },
      },
      () => {
        const peer = new FakeAcpPeer(agent)
        peers.push(peer)
        return peer
      },
    )
    const adapters = new Map<ToolName, AgentAdapter>([['opencode', adapter(Acp)], ['grok', adapter(OtherAcp)]])
    nextHost = () => void (host = testHost(store, adapters, (e) => events.push(e)))
    nextHost()
    projectId = (await trustedProject(host, cwd)).id
    id = (await host.starts.createSession({ projectId, cwd, tool: 'opencode', permissionPreset: 'auto', model: 'old' })).id
  })
  afterEach(async () => {
    await host.tenure.disposeAll()
    store.close()
  })

  const now = (conversation = 'c1') => conversations.get(conversation)!
  const session = () => host.table.listSessions().find((s) => s.id === id)!
  const change = (s: Parameters<TestHost['sessionSettings']['updateSettings']>[1]) => host.sessionSettings.updateSettings(id, s)
  const works = async () => {
    const peer = peers.at(-1)!
    await host.inputs.send(id, 'work')
    await peer.next((m) => m.method === 'session/prompt')
    return peer
  }
  const ends = (peer: FakeAcpPeer) => peer.release('session/prompt', { result: { stopReason: 'end_turn' } })
  const runs = (peer: FakeAcpPeer) =>
    peer.ask('session/request_permission', {
      sessionId: 'c1',
      toolCall: { toolCallId: 't1', title: 'ls', kind: 'execute', rawInput: { command: 'ls' } },
      options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
    })
  const modelsSet = (peer: FakeAcpPeer) => peer.received.flatMap((m) => (m.method === 'session/set_config_option' && (m.params as { configId: string }).configId === 'model' ? [(m.params as { value: string }).value] : []))

  it('a permission changed at rest is what the session runs with from then on, after one restart', async () => {
    expect((await change({ permissionPreset: 'ask' })).applied).toBe('restarted')
    expect(launched).toEqual(['auto', 'ask'])
    const peer = await works()
    void runs(peer)
    await eventually(() => session().state === 'waiting_approval')
    await host.projects.registry.setProjectTrusted(projectId, true)
    expect(launched).toEqual(['auto', 'ask'])
    expect(session().state).toBe('waiting_approval')
  })

  it('a permission and a model changed in a turn are taken up by one restart at its end', async () => {
    const peer = await works()
    expect((await change({ permissionPreset: 'ask' })).applied).toBe('after_turn')
    expect((await change({ model: 'new' })).applied).toBe('after_turn')
    expect(launched).toEqual(['auto'])
    ends(peer)
    await eventually(() => peers.length === 2 && session().live && session().state === 'idle')
    await host.projects.registry.setProjectTrusted(projectId, true)
    expect(launched).toEqual(['auto', 'ask'])
    expect(modelsSet(peers[1]!).at(-1)).toBe('new')
    expect(session()).toMatchObject({ model: 'new', permissionPreset: 'ask', live: true })
  })

  it('a model change alone reaches the running process, at rest and in a turn', async () => {
    expect((await change({ model: 'new' })).applied).toBe('saved')
    const peer = await works()
    expect((await change({ model: 'newer' })).applied).toBe('saved')
    ends(peer)
    await eventually(() => session().state === 'waiting_input')
    await peer.next((m) => m.method === 'session/set_config_option' && (m.params as { value: string }).value === 'newer')
    expect(modelsSet(peer)).toEqual(['old', 'new', 'newer'])
    expect((await change({ verbosity: null })).applied).toBe('saved')
    expect(launched).toEqual(['auto'])
  })

  it('the default picked at rest restarts the session, and the tool runs its default again (#2998)', async () => {
    await change({ model: 'new', effort: 'high' })
    await eventually(() => now().effort === 'high')
    expect((await change({ model: null, effort: null })).applied).toBe('restarted')
    expect(peers).toHaveLength(2)
    expect(now()).toEqual(STANDARD)
    expect(session()).toMatchObject({ model: null, effort: null, live: true })
    expect((await change({ verbosity: null })).applied).toBe('saved')
    expect(peers).toHaveLength(2)
  })

  it('the default picked in a turn restarts the session at its end, once (#2998)', async () => {
    await change({ model: 'new', effort: 'high' })
    const peer = await works()
    expect((await change({ model: null })).applied).toBe('after_turn')
    expect((await change({ effort: null })).applied).toBe('after_turn')
    expect(peers).toHaveLength(1)
    ends(peer)
    await eventually(() => peers.length === 2 && session().live && session().state === 'idle')
    expect(now()).toEqual(STANDARD)
    expect(session()).toMatchObject({ model: null, effort: null })
  })

  it('the effort a model pick clears goes with the pick, live; clearing the effort of the same model restarts (#2998)', async () => {
    await change({ model: 'new', effort: 'high' })
    expect((await change({ model: 'newer', effort: null })).applied).toBe('saved')
    await eventually(() => now().model === 'newer')
    expect(now().effort).toBe('low')
    await change({ effort: 'high' })
    await eventually(() => now().effort === 'high')
    expect(peers).toHaveLength(1)
    expect((await change({ model: 'newer', effort: null })).applied).toBe('restarted')
    expect(peers).toHaveLength(2)
    expect(now()).toEqual({ model: 'newer', effort: 'low' })
  })

  it('an effort cleared in a turn is left to the restart at its end: the running process is not moved off the picked model', async () => {
    await change({ model: 'new', effort: 'high' })
    const peer = await works()
    expect((await change({ model: 'new', effort: null })).applied).toBe('after_turn')
    await change({ model: 'newer' })
    await eventually(() => now().model === 'newer')
    expect(modelsSet(peer)).toEqual(['old', 'new', 'new', 'newer'])
    ends(peer)
    await eventually(() => peers.length === 2 && session().live && session().state === 'idle')
    expect(session()).toMatchObject({ model: 'newer', effort: null })
  })

  it('an untouched session keeps its model after another opened with a new default, and goes back to it from a pick', async () => {
    standard = { model: 'new', effort: 'high' }
    id = (await host.starts.createSession({ projectId, cwd, tool: 'opencode', permissionPreset: 'auto' })).id
    standard = STANDARD
    await host.starts.createSession({ projectId, cwd, tool: 'opencode', permissionPreset: 'auto' })
    await host.tenure.disposeAll()
    nextHost()
    await host.processes.resumeSession(id)
    expect(modelsSet(peers.at(-1)!)).toEqual([])
    expect(now('c2')).toEqual({ model: 'new', effort: 'high' })
    await change({ model: 'newer' })
    await eventually(() => now('c2').model === 'newer')
    expect((await change({ model: null, effort: null })).applied).toBe('restarted')
    expect(now('c2')).toEqual({ model: 'new', effort: 'high' })
  })

  it('the default picked while the session has no process is what its next start runs', async () => {
    await change({ model: 'new', effort: 'high' })
    await eventually(() => now().effort === 'high')
    await host.tenure.disposeAll()
    nextHost()
    await change({ model: null, effort: null })
    await host.processes.resumeSession(id)
    expect(now()).toEqual(STANDARD)
  })

  it('a conversation whose opening Centralu never saw is sent nothing for the default: one from an older build, and an imported one', async () => {
    const picked = { model: 'new', effort: 'high' }
    await change(picked)
    await eventually(() => now().effort === 'high')
    store.settings.deleteAppSetting(`opened_with:${id}`)
    expect((await change({ model: null, effort: null })).applied).toBe('restarted')
    expect(modelsSet(peers.at(-1)!)).toEqual([])
    expect(now()).toEqual(picked)

    conversations.set('elsewhere', { ...picked })
    id = (await host.starts.createSession({ projectId, cwd, tool: 'opencode', permissionPreset: 'auto', resumeExternalId: 'elsewhere', importHistory: true })).id
    expect(session()).toMatchObject(picked)
    expect((await change({ model: null, effort: null })).applied).toBe('restarted')
    expect(modelsSet(peers.at(-1)!)).toEqual([])
    expect(now('elsewhere')).toEqual(picked)
  })

  it.each([true, false])("a session switched to another tool is never sent what the first one opened with (the new one says what it opens with: %s)", async (says) => {
    standard = { model: 'new', effort: 'high' }
    reportsNew = says
    await host.processes.switchTool(id, 'grok')
    await host.processes.resumeSession(id)
    await change({ model: 'newer' })
    await eventually(() => now('c2').model === 'newer')
    expect((await change({ model: null, effort: null })).applied).toBe('restarted')
    expect(modelsSet(peers.at(-1)!)).toEqual(says ? ['new'] : [])
  })

  it('a model the tool refuses is put back on the record, and the next change of permission restarts with the one in use', async () => {
    setModel = () => ({ error: { code: -32602, message: 'no such model' } })
    await change({ model: 'new' })
    await eventually(() => session().model === 'old')
    expect((await change({ verbosity: null })).applied).toBe('saved')
    expect(launched).toEqual(['auto'])
    setModel = () => ({ result: {} })
    await change({ permissionPreset: 'ask' })
    expect(modelsSet(peers[1]!)).toEqual(['old'])
  })

  it('a model still being set when a permission change restarts the session is what the new process starts with', async () => {
    setModel = () => ({ hold: true })
    await change({ model: 'new' })
    await peers[0]!.next((m) => m.method === 'session/set_config_option' && (m.params as { value: string }).value === 'new')
    setModel = () => ({ result: {} })
    expect((await change({ permissionPreset: 'ask' })).applied).toBe('restarted')
    expect(modelsSet(peers[1]!).at(-1)).toBe('new')
    expect(session().model).toBe('new')
  })

  it.each(['at rest', 'in a turn'])('a project that is no longer trusted %s ends as a start there would: no process, and the reason is said', async (when) => {
    const peer = when === 'in a turn' ? await works() : null
    await host.projects.registry.setProjectTrusted(projectId, false)
    if (peer) ends(peer)
    await eventually(() => !session().live)
    expect(peers).toHaveLength(1)
    expect(events.filter((e) => e.type === 'notice' && e.text.startsWith('Stopped the agent: this project is no longer trusted.'))).toHaveLength(1)
    await expect(host.inputs.send(id, 'hello')).rejects.toThrow(/trust/i)
    expect(peers).toHaveLength(1)
  })

  it('a session whose launch settings were never recorded starts once, and is not restarted for that', async () => {
    await host.tenure.disposeAll()
    nextHost()
    store.settings.deleteAppSetting(host.launches.launchSettingsKey(id))
    await host.projects.registry.setProjectTrusted(projectId, true)
    expect(launched).toEqual(['auto'])
    await host.processes.resumeSession(id)
    await host.projects.registry.setProjectTrusted(projectId, true)
    expect(launched).toEqual(['auto', 'auto'])
    expect(session().live).toBe(true)
  })
})
