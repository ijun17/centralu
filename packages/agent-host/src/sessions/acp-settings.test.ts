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

const MODELS = ['old', 'new', 'newer']
const EFFORTS = ['low', 'high']
const STANDARD = { model: 'old', effort: 'low' }
const select = (id: string, category: string, currentValue: string, values: string[]) => ({ id, name: id, category, type: 'select', currentValue, options: values.map((value) => ({ value, name: value })) })

describe('a setting changed on a running session of an ACP tool', () => {
  let store: Store
  let host: TestHost
  let events: NormalizedEvent[]
  let peers: FakeAcpPeer[]
  let launched: PermissionPreset[]
  let setModel: PeerScript
  let conversation: { model: string; effort: string }
  let projectId: string
  let id: string

  const agent: PeerScript = (method, params, peer) => {
    if (method === 'initialize') return { result: { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: {} } } }
    if (method === 'session/new' || method === 'session/load') {
      if (method === 'session/new') conversation = { ...STANDARD }
      return { result: { sessionId: 'c1', configOptions: [select('model', 'model', conversation.model, MODELS), select('effort', 'thought_level', conversation.effort, EFFORTS)] } }
    }
    if (method === 'session/set_config_option') {
      const answer = setModel(method, params, peer)
      const value = String(params.value)
      if (answer && 'result' in answer) {
        if (params.configId === 'effort') conversation.effort = value
        else if (value !== conversation.model) conversation = { model: value, effort: 'low' }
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
    const acp = new Acp(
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
    host = testHost(store, new Map<ToolName, AgentAdapter>([['opencode', acp]]), (e) => events.push(e))
    projectId = (await trustedProject(host, cwd)).id
    id = (await host.starts.createSession({ projectId, cwd, tool: 'opencode', permissionPreset: 'auto', model: 'old' })).id
  })
  afterEach(async () => {
    await host.tenure.disposeAll()
    store.close()
  })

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
    await host.launches.refreshToolDefinitions()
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
    await host.launches.refreshToolDefinitions()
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
    await eventually(() => conversation.effort === 'high')
    expect((await change({ model: null, effort: null })).applied).toBe('restarted')
    expect(peers).toHaveLength(2)
    expect(conversation).toEqual(STANDARD)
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
    expect(conversation).toEqual(STANDARD)
    expect(session()).toMatchObject({ model: null, effort: null })
  })

  it('the effort a model pick clears goes with the pick, live; clearing the effort of the same model restarts (#2998)', async () => {
    await change({ model: 'new', effort: 'high' })
    expect((await change({ model: 'newer', effort: null })).applied).toBe('saved')
    await eventually(() => conversation.model === 'newer')
    expect(conversation.effort).toBe('low')
    await change({ effort: 'high' })
    await eventually(() => conversation.effort === 'high')
    expect(peers).toHaveLength(1)
    expect((await change({ model: 'newer', effort: null })).applied).toBe('restarted')
    expect(peers).toHaveLength(2)
    expect(conversation).toEqual({ model: 'newer', effort: 'low' })
  })

  it('an imported conversation opens with the settings it has, and goes to the default once the person picks it', async () => {
    conversation = { model: 'new', effort: 'high' }
    id = (await host.starts.createSession({ projectId, cwd, tool: 'opencode', permissionPreset: 'auto', resumeExternalId: 'c2', importHistory: true })).id
    expect(modelsSet(peers.at(-1)!)).toEqual([])
    expect(session()).toMatchObject({ model: 'new', effort: 'high' })
    expect((await change({ model: null, effort: null })).applied).toBe('restarted')
    expect(conversation).toEqual(STANDARD)
    expect(session()).toMatchObject({ model: null, effort: null })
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
    store.settings.deleteAppSetting(host.launches.launchSettingsKey(id))
    await host.launches.refreshToolDefinitions()
    expect(launched).toEqual(['auto'])
    await host.processes.resumeSession(id)
    await host.launches.refreshToolDefinitions()
    expect(launched).toEqual(['auto', 'auto'])
    expect(session().live).toBe(true)
  })
})
