import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import { MIN_SUPPORTED_VERSION, newInputId, PROTOCOL_VERSION, type HostLogon, type MachineInfo, type NormalizedEvent } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { realOs } from '../os/real.js'
import { DirectTunnel, type Tunnel } from './tunnel.js'
import { storeRegistry } from './stored.js'
import { TOKEN, cleanups, folder, proofFrame, runCleanups } from './links-world.test-helpers.js'
import { eventually } from '../../../../tooling/test-timing.js'
import { trustedProject } from '../sessions/trusted-project.test-helpers.js'
import { RELEASE, linksOf, remoteHost, hubHost, withMachine, ui, lineFor, status, seeded } from './linked-pair.test-helpers.js'

afterEach(runCleanups)

describe('a hub linked to another host (#82)', () => {
  it('refuses "always" for a linked machine\'s card the hub could not read, and passes allow on', async () => {
    const remote = await remoteHost()
    await trustedProject(remote.mgr, folder())
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => status(hub) === 'connected')
    const u = await ui(hub.port)
    const projects = await u.call('projects.list')
    const s = await u.call('agents.createSession', { projectId: projects[0].id, cwd: projects[0].path, tool: 'claude' })
    const remoteId = s.id.slice(3)
    const newer = { kind: 'screen_share', from: { id: 'p1', name: 'web' }, text: 'share the screen' }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    remote.server.broadcast({ type: 'approval_request', sessionId: remoteId, requestId: 'r-newer', detail: newer } as unknown as NormalizedEvent)
    remote.server.broadcast({ type: 'approval_request', sessionId: remoteId, requestId: 'r-known', detail: { kind: 'command', command: 'ls', cwd: '/' } } as unknown as NormalizedEvent)
    await eventually(() => u.events().filter((e) => e.type === 'approval_request').length === 2)
    warn.mockRestore()
    expect(u.events().find((e) => e.requestId === 'r-newer')!.detail).toMatchObject({ kind: 'other', about: 'unknown_card' })
    const answered: [string, string][] = []
    const real = remote.mgr.inputs.respondApproval.bind(remote.mgr.inputs)
    remote.mgr.inputs.respondApproval = (id, requestId, decision, ...rest) => {
      answered.push([requestId, decision])
      return real(id, requestId, decision, ...rest)
    }
    await expect(u.call('agents.respondApproval', { sessionId: s.id, requestId: 'r-newer', decision: 'always' })).rejects.toThrow(/cannot be allowed always/)
    await u.call('agents.respondApproval', { sessionId: s.id, requestId: 'r-known', decision: 'always' }).catch(() => {})
    await u.call('agents.respondApproval', { sessionId: s.id, requestId: 'r-newer', decision: 'allow' }).catch(() => {})
    await eventually(() => answered.length === 2)
    expect(answered).toEqual([['r-known', 'always'], ['r-newer', 'allow']])
  })

  it.each(['hub', 'its own'])("a linked session's cards take one answer from the windows of both computers, the first one: %s window first (#3343)", async (first) => {
    const remote = await remoteHost()
    await trustedProject(remote.mgr, folder())
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => status(hub) === 'connected')
    const [far, near] = [await ui(hub.port), await ui(remote.port)]
    const [project] = await far.call('projects.list')
    const s = await far.call('agents.createSession', { projectId: project.id, cwd: project.path, tool: 'claude' })
    const localId = s.id.slice(3)
    const windows = [
      (requestId: string, decision: string) => far.call('agents.respondApproval', { sessionId: s.id, requestId, decision }),
      (requestId: string, decision: string) => near.call('agents.respondApproval', { sessionId: localId, requestId, decision }),
    ]
    const [one, other] = first === 'hub' ? windows : windows.reverse()
    const resolved = (u: typeof far, requestId: string) => u.events().filter((e) => e.type === 'approval_resolved' && e.requestId === requestId).map((e) => e.decision)
    for (const [requestId, decision, later] of [['own-1', 'allow', 'allow'], ['own-2', 'deny', 'allow'], ['own-3', 'allow', 'deny']] as const) {
      const done = remote.mgr.cards.hostCards.askHost(localId, { kind: 'other', raw: 'May I?' }, undefined, { requestId })
      await eventually(() => far.events().some((e) => e.type === 'approval_request' && e.requestId === requestId))
      expect([await one!(requestId, decision), await other!(requestId, later)]).toEqual([{ ok: true, used: true }, { ok: true, used: false }])
      expect(await done).toBe(decision)
      await eventually(() => [far, near].every((u) => resolved(u, requestId).length > 0))
      expect([far, near].map((u) => resolved(u, requestId))).toEqual([[decision], [decision]])
    }
    const stop = new AbortController()
    const withdrawn = remote.mgr.cards.hostCards.askHost(localId, { kind: 'other', raw: 'May I?' }, stop.signal, { requestId: 'own-4' })
    stop.abort()
    for (const answer of windows) await expect(answer('own-4', 'allow')).rejects.toThrow('That approval request is already gone. Your answer was not used.')
    expect(await withdrawn).toBeNull()
  })

  it('works a remote session end to end: lists, create, send, answer, with ids qualified and events under the hub’s numbers', async () => {
    const remote = await remoteHost()
    const remoteProject = await trustedProject(remote.mgr, folder())
    const hub = await hubHost(() => lineFor(remote.port))
    await hub.mgr.projects.creation.addProject(folder())
    await eventually(() => status(hub) === 'connected')
    const u = await ui(hub.port)

    const projects = await u.call('projects.list')
    expect(projects.map((p: any) => [p.id.startsWith('m1.'), p.machine ?? null])).toEqual([
      [false, null],
      [true, 'm1'],
    ])
    expect(projects[1].id).toBe(`m1.${remoteProject.id}`)

    const s = await u.call('agents.createSession', { projectId: projects[1].id, cwd: projects[1].path, tool: 'claude' })
    expect(s).toMatchObject({ id: expect.stringMatching(/^m1\./), projectId: projects[1].id, machine: 'm1' })
    expect(remote.mgr.table.listSessions().map((x) => x.id)).toEqual([s.id.slice(3)])
    expect(hub.mgr.table.listSessions()).toEqual([])

    await u.call('agents.send', { sessionId: s.id, text: 'hello' })
    await eventually(() => u.events().some((e) => e.type === 'message_delta' && e.text === 'echo: hello'))
    await u.call('agents.send', { sessionId: s.id, text: 'a question for you' })
    await eventually(() => u.events().some((e) => e.type === 'question_request'))
    const ask = u.events().find((e) => e.type === 'question_request')!
    expect(ask.sessionId).toBe(s.id)
    await u.call('agents.answerQuestion', { sessionId: s.id, requestId: ask.requestId, answers: [{ question: 'Proceed?', answers: ['Yes'] }] })
    await eventually(() => u.events().some((e) => e.type === 'message_delta' && e.text === 'answered: Yes'))

    const seqs = u.frames.filter((f) => f.kind === 'event').map((f) => f.seq)
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
    expect(new Set(seqs).size).toBe(seqs.length)
    for (const e of u.events()) if ('sessionId' in e && e.sessionId) expect(e.sessionId).toBe(s.id)

    const history = await u.call('messages.load', { sessionId: s.id })
    expect(history.length).toBeGreaterThan(3)
    for (const m of history) {
      expect(m.sessionId).toBe(s.id)
      if (m.payload?.sessionId) expect(m.payload.sessionId).toBe(s.id)
    }
  })

  it('shows neither the remote assistant nor its coordinators, nor passes their events on', async () => {
    const { store } = seeded([
      ['orch', 'orchestrator', false],
      ['coord', 'coordinator', true],
      ['worker1', 'worker', true],
    ])
    const remote = await remoteHost(0, store)
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => status(hub) === 'connected')
    const u = await ui(hub.port)
    expect((await u.call('sessions.list')).map((x: any) => x.id)).toEqual(['m1.worker1'])
    remote.server.broadcast({ type: 'session_title', sessionId: 'orch', title: 'secret plan', auto: true })
    remote.server.broadcast({ type: 'session_title', sessionId: 'worker1', title: 'visible', auto: true })
    await eventually(() => u.events().some((e) => e.type === 'session_title' && e.sessionId === 'm1.worker1'))
    expect(u.events().filter((e) => e.type === 'session_title').map((e) => e.sessionId)).toEqual(['m1.worker1'])
    remote.server.broadcast({ type: 'themes_changed' })
    remote.server.broadcast({ type: 'update_apply_request', requestId: 'r1' })
    remote.server.broadcast({ type: 'update_apply_go', requestId: 'r1', ticket: 't1' })
    remote.server.broadcast({ type: 'assistant_proposals_changed' })
    remote.server.broadcast({ type: 'external_apps_changed' })
    remote.server.broadcast({ type: 'projects_changed' })
    await eventually(() => u.events().some((e) => e.type === 'external_apps_changed'))
    await eventually(() => u.events().some((e) => e.type === 'projects_changed'))
    expect(u.events().some((e) => e.type === 'themes_changed')).toBe(false)
    expect(u.events().some((e) => e.type === 'update_apply_request' || e.type === 'update_apply_go')).toBe(false)
    expect(u.events().some((e) => e.type === 'assistant_proposals_changed')).toBe(false)
  })

  it('shows a project setting another client wrote on the linked machine (#719)', async () => {
    const { store, projectId } = seeded([])
    const remote = await remoteHost(0, store)
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => status(hub) === 'connected')
    const u = await ui(hub.port)
    const other = await ui(remote.port)
    const trustedOnHub = async () => (await u.call('projects.list')).find((p: any) => p.id === `m1.${projectId}`)?.trusted
    expect(await trustedOnHub()).toBe(true)
    await other.call('projects.setTrusted', { projectId, trusted: false })
    await eventually(() => u.events().some((e) => e.type === 'projects_changed'))
    expect(await trustedOnHub()).toBe(false)
    const heard = u.events().filter((e) => e.type === 'projects_changed').length
    await other.call('projects.setCommands', { projectId, commands: [{ command: 'pnpm dev' }] })
    await eventually(() => u.events().filter((e) => e.type === 'projects_changed').length > heard)
    expect((await u.call('projects.list')).find((p: any) => p.id === `m1.${projectId}`)?.commands).toEqual([{ command: 'pnpm dev' }])
  })

  it('relays terminal output under the machine’s prefix', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => status(hub) === 'connected')
    const u = await ui(hub.port)
    remote.server.pushTerminal({ terminalId: 'term-9', data: 'hi' })
    remote.server.pushTerminal({ terminalId: 'run-2', exitCode: 1 })
    await eventually(() => u.frames.filter((f) => f.kind === 'term' || f.kind === 'term_exit').length === 2)
    expect(u.frames.filter((f) => f.kind === 'term' || f.kind === 'term_exit')).toEqual([
      { kind: 'term', terminalId: 'm1.term-9', data: 'hi' },
      { kind: 'term_exit', terminalId: 'm1.run-2', exitCode: 1 },
    ])
  })

  it('answers for a machine that went away from the mirror, keeps its grid panel, and says when it is back', async () => {
    const remoteStore = new Store()
    const remote = await remoteHost(0, remoteStore)
    const p = await trustedProject(remote.mgr, folder())
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => status(hub) === 'connected')
    const u = await ui(hub.port)
    const s = await u.call('agents.createSession', { projectId: `m1.${p.id}`, cwd: p.path, tool: 'claude' })
    expect(s.live).toBe(true)
    await u.call('sessions.list')
    expect(await u.call('grid.set', { panels: [{ kind: 'session', sessionId: s.id }] })).toEqual([{ kind: 'session', sessionId: s.id }])

    await remote.close()
    await eventually(() => status(hub) !== 'connected')
    const listed = await u.call('sessions.list')
    expect(listed).toEqual([expect.objectContaining({ id: s.id, live: true, unreachable: true, machine: 'm1' })])
    expect(await u.call('projects.list')).toEqual([expect.objectContaining({ id: `m1.${p.id}`, unreachable: true })])
    expect(await u.call('grid.get', { tagged: true })).toEqual([{ kind: 'session', sessionId: s.id }])
    const err = await u.call('agents.send', { sessionId: s.id, text: 'x' }).catch((e) => e)
    expect(err).toMatchObject({ retryable: true, data: { machine: 'm1', reason: 'unreachable' } })
    expect(u.events().some((e: any) => e.type === 'machine_status' && e.machine.status === 'unreachable')).toBe(true)

    const resyncsBefore = u.events().filter((e: any) => e.type === 'machine_resync').length
    await remoteHost(remote.port, remoteStore)
    await eventually(() => status(hub) === 'connected')
    await eventually(() => u.events().filter((e: any) => e.type === 'machine_resync').length > resyncsBefore)
    const back = (await u.call('sessions.list')).find((x: any) => x.id === s.id)
    expect(back).toMatchObject({ live: false })
    expect(back.unreachable).toBeUndefined()
  })

  it('a message still on its way there when the link drops is in the read that waits for it once the link is back (#3225)', async () => {
    const remote = await remoteHost()
    const p = await trustedProject(remote.mgr, folder())
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => status(hub) === 'connected')
    const u = await ui(hub.port)
    const s = await u.call('agents.createSession', { projectId: `m1.${p.id}`, cwd: p.path, tool: 'claude' })
    const deliver = remote.mgr.events.deliver.bind(remote.mgr.events)
    let start: (() => void) | undefined
    remote.mgr.events.deliver = async (...given) => {
      await new Promise<void>((r) => (start = r))
      return deliver(...given)
    }
    const as = { id: newInputId(), after: 0 }
    const sent = u.call('agents.send', { sessionId: s.id, text: 'far words', ...as }).catch((e) => e)
    await eventually(() => start !== undefined)
    for (const ws of (remote.server as unknown as { clients: Set<{ terminate(): void }> }).clients) ws.terminate()
    expect(await sent).toMatchObject({ data: { reason: 'dropped' } })
    await eventually(() => status(hub) === 'connected')

    const said = () => u.call('messages.load', { sessionId: s.id, role: 'user' })
    const asked = u.call('agents.sent', { sessionId: s.id, ...as })
    expect(await said()).toEqual([])
    start!()
    expect(await asked).toEqual({ seq: (await said())[0].seq })
  })

  it("moves a handed-off session's grid panel to its successor in the stored grid, on a linked machine as here", async () => {
    const remote = await remoteHost(0, new Store(), { mail: true })
    const p = await trustedProject(remote.mgr, folder())
    const hub = await hubHost(() => lineFor(remote.port), new Store(), true, {}, { mail: true })
    await eventually(() => status(hub) === 'connected')
    const u = await ui(hub.port)
    const there = await u.call('agents.createSession', { projectId: `m1.${p.id}`, cwd: p.path, tool: 'claude' })
    const own = await trustedProject(hub.mgr, folder())
    const here = await u.call('agents.createSession', { projectId: own.id, cwd: own.path, tool: 'claude' })
    await u.call('sessions.list')
    const panels = [{ kind: 'session', sessionId: there.id }, { kind: 'session', sessionId: here.id }]
    expect(await u.call('grid.set', { panels })).toEqual(panels)

    const { heir: thereHeir } = await u.call('agents.handoff', { sessionId: there.id, tool: 'claude', deleteOld: false })
    const { heir: hereHeir } = await u.call('agents.handoff', { sessionId: here.id, tool: 'claude', deleteOld: false })
    expect(thereHeir.id).toMatch(/^m1\./)
    const moved = [{ kind: 'session', sessionId: thereHeir.id }, { kind: 'session', sessionId: hereHeir.id }]
    await eventually(async () => JSON.stringify(await u.call('grid.get', { tagged: true })) === JSON.stringify(moved))
  })

  it("counts a start and a handoff over the link as the person's pick there, and not one an agent asked for (#3388)", async () => {
    const remote = await remoteHost(0, new Store(), { mail: true })
    const p = await trustedProject(remote.mgr, folder())
    const hub = await hubHost(() => lineFor(remote.port), new Store(), true, {}, { mail: true })
    await eventually(() => status(hub) === 'connected')
    const u = await ui(hub.port)
    const create = (tool: string, more: object = {}) => u.call('agents.createSession', { projectId: `m1.${p.id}`, cwd: p.path, tool, ...more })
    const stored = () => [remote.store.projects.listProjects().find((x) => x.id === p.id)!.defaultTool, remote.store.settings.lastPickedTool()]
    expect((await create('codex', { fromHub: { callerPreset: 'ask' } })).starred).not.toBe(true)
    expect(stored()).toEqual([null, null])
    const mine = await create('codex')
    expect(mine.starred).toBe(true)
    expect(stored()).toEqual(['codex', 'codex'])
    await u.call('agents.handoff', { sessionId: mine.id, tool: 'claude', deleteOld: false })
    expect(stored()).toEqual(['claude', 'claude'])
    expect([hub.store.settings.lastPickedTool(), (await u.call('projects.list')).find((x: { id: string }) => x.id === `m1.${p.id}`).defaultTool]).toEqual([null, 'claude'])
  })

  it('keeps the links and the mirror in its store: a restarted hub lists an away machine’s sessions at once', async () => {
    const remote = await remoteHost(0, seeded([['w1', 'worker', true]]).store)
    const hubStore = new Store()
    const first = await hubHost(() => lineFor(remote.port), hubStore)
    await eventually(() => status(first) === 'connected')
    await remote.close()
    await first.links.stop()
    const second = await hubHost(() => lineFor(remote.port), hubStore, false)
    const u = await ui(second.port)
    expect(second.links.list().map((m) => m.id)).toEqual(['m1'])
    expect(await u.call('sessions.list')).toEqual([expect.objectContaining({ id: 'm1.w1', unreachable: true })])
  })

  it('connects to a remote on another app version when the protocol matches, naming the older side so an update is offered; another protocol is held (#689)', async () => {
    const remote = await remoteHost(0, new Store(), { version: MIN_SUPPORTED_VERSION })
    let line = lineFor(remote.port, { version: MIN_SUPPORTED_VERSION })
    const hub = await hubHost(() => line)
    await eventually(() => status(hub) === 'connected')
    const info = hub.links.list()[0]!
    expect(info.versions).toMatchObject({ older: 'remote', compatible: true, remote: { version: MIN_SUPPORTED_VERSION } })
    const u = await ui(hub.port)
    await expect(u.call('sessions.list')).resolves.toEqual([])
    await u.call('machines.acceptVersions', { machineId: 'm1' })
    await eventually(() => status(hub) === 'connected' && hub.links.list()[0]!.versions?.accepted === true)

    line = lineFor(remote.port, { protocolVersion: PROTOCOL_VERSION + 1 })
    await u.call('machines.reconnect', { machineId: 'm1' })
    await eventually(() => hub.links.list()[0]!.versions?.compatible === false)
    expect(status(hub)).toBe('versions_differ')
    expect(hub.links.list()[0]!.error).toMatch(/protocol .* Update this computer to connect$/)
    await expect(u.call('machines.acceptVersions', { machineId: 'm1' })).rejects.toThrow('Remote box runs a version this computer cannot work with. Update this computer first.')
  })

  it('is held by a computer whose own oldest version is newer than this one, also when it only reads, until either side changes (#3355)', async () => {
    const newer = '0.1.0-beta.300'
    const remote = await remoteHost(0, new Store(), { version: newer, oldest: newer })
    let line = lineFor(remote.port, { version: newer })
    let reads = 0
    const hub = await hubHost(() => (reads++, line), new Store(), true, { versionsRetryMs: 30 })
    await eventually(() => status(hub) === 'versions_differ')
    expect(hub.links.list()[0]!.versions).toMatchObject({ older: 'hub', compatible: false, remote: { version: newer, oldest: newer } })
    hub.links.setAutoReconnect('m1', false)
    const read = reads
    await eventually(() => reads > read + 2)
    await eventually(() => status(hub) === 'versions_differ')
    expect(hub.links.list()[0]!.error).toMatch(/Update this computer to connect$/)
    const u = await ui(hub.port)
    await expect(u.call('machines.acceptVersions', { machineId: 'm1' })).rejects.toThrow('Update this computer first.')

    const back = await remoteHost(0, new Store(), { version: RELEASE })
    line = lineFor(back.port)
    hub.links.setAutoReconnect('m1', true)
    await u.call('machines.reconnect', { machineId: 'm1' })
    await eventually(() => status(hub) === 'connected')
    expect(hub.links.list()[0]!.versions?.remote.oldest).toBe(MIN_SUPPORTED_VERSION)
  })

  it('says on the row when the machine’s host runs with administrator rights, as its hello said, and stops saying it once it does not (#702)', async () => {
    let elevated: boolean | null = true
    const remote = await remoteHost(0, new Store(), { elevated: () => elevated })
    const hub = await hubHost(() => lineFor(remote.port, { install: undefined }))
    const u = await ui(hub.port)
    await eventually(() => status(hub) === 'connected')
    expect(hub.links.list()[0]!.elevated).toBe(true)
    await eventually(() => u.events().some((e) => e.type === 'machine_status' && e.machine.status === 'connected'))
    expect(u.events().filter((e) => e.type === 'machine_status').at(-1)!.machine.elevated).toBe(true)
    elevated = false
    await u.call('machines.reconnect', { machineId: 'm1' })
    await eventually(() => hub.links.list()[0]!.elevated === false)
    elevated = null
    await u.call('machines.reconnect', { machineId: 'm1' })
    await eventually(() => hub.links.list()[0]!.elevated === null)
  })

  it('says on the row when the machine’s host runs in a network logon, as its hello said, and stops once it runs in the sign-in (#1224)', async () => {
    let logon: HostLogon | null = 'network'
    const remote = await remoteHost(0, new Store(), { logon: () => logon })
    const hub = await hubHost(() => lineFor(remote.port, { install: undefined }))
    const u = await ui(hub.port)
    await eventually(() => status(hub) === 'connected')
    expect(hub.links.list()[0]!.logon).toBe('network')
    await eventually(() => u.events().some((e) => e.type === 'machine_status' && e.machine.status === 'connected'))
    expect(u.events().filter((e) => e.type === 'machine_status').at(-1)!.machine.logon).toBe('network')
    logon = 'interactive'
    await u.call('machines.reconnect', { machineId: 'm1' })
    await eventually(() => hub.links.list()[0]!.logon === 'interactive')
    logon = null
    await u.call('machines.reconnect', { machineId: 'm1' })
    await eventually(() => hub.links.list()[0]!.logon === null)
  })

  it('keeps the hand-over a machine’s host says, from its hello and its host_handover events, on the row only', async () => {
    let handover: { state: 'waiting' | 'gave_up'; since: number } | null = { state: 'waiting', since: 7 }
    const remote = await remoteHost(0, new Store(), { logon: () => 'network', handover: () => handover })
    const hub = await hubHost(() => lineFor(remote.port, { install: undefined }))
    const u = await ui(hub.port)
    await eventually(() => status(hub) === 'connected')
    expect(hub.links.list()[0]!.handover).toEqual({ state: 'waiting', since: 7 })
    handover = { state: 'gave_up', since: 9 }
    remote.server.broadcast({ type: 'host_handover', handover })
    await eventually(() => hub.links.list()[0]!.handover?.state === 'gave_up')
    await eventually(() => u.events().some((e) => e.type === 'machine_status' && e.machine.handover?.state === 'gave_up'))
    expect(u.events().some((e) => e.type === 'host_handover')).toBe(false)
  })

  it('tells a PowerShell machine’s person to type centralu.cmd and npm.cmd, never the bare names a default execution policy blocks (#688)', async () => {
    const store = new Store()
    storeRegistry(store).add({ id: 'm1', name: 'Remote box', sshTarget: 'box', remote: { shell: 'powershell' }, addedAt: 1, acceptedVersions: null })
    const hub = await hubHost(() => lineFor(1, { hostRunning: false }), store, false)
    await eventually(() => status(hub) === 'not_running')
    expect(hub.links.list()[0]!.error).toMatch(/no `centralu\.cmd serve` is running there/)
    const remote = await remoteHost()
    const rotated = await hubHost(() => lineFor(remote.port, { token: 'rotated-but-serve-keeps-the-old-one' }), store, false, { client: { maxBackoffMs: 20 } })
    await eventually(() => /did not prove/.test(rotated.links.list()[0]!.error ?? ''))
    expect(rotated.links.list()[0]!.error).toBe("Remote box's host did not prove it holds this computer's key: if its token was rotated, restart `centralu.cmd serve` there; asking the machine again")
    const dev = await hubHost(() => lineFor(1), store, false, {
      installer: { runtime: () => ({ node: { version: '24.21.0', archives: {} } }), script: () => '', registry: {} },
      tunnelFor: () => Object.assign(new DirectTunnel(() => lineFor(1)), { exec: async () => ({ code: 0, stderr: '', stdout: '' }) }),
      hub: { version: RELEASE, protocolVersion: PROTOCOL_VERSION, dev: true },
    })
    await expect((await ui(dev.port)).call('machines.install', { machineId: 'm1' })).rejects.toThrow(/\(npm\.cmd i -g centralu\)/)
  })

  it("a token rotated there reads as the host not proving it holds this computer's key, and the hub backs off instead of looping (#2980)", async () => {
    const remote = await remoteHost()
    const asks: number[] = []
    const gaveUp: number[] = []
    const hub = await hubHost(
      () => {
        asks.push(performance.now())
        return lineFor(remote.port, { token: 'rotated-but-serve-keeps-the-old-one' })
      },
      new Store(),
      true,
      {
        log: (l) => void (l.includes('did not prove it holds') && gaveUp.push(performance.now())),
        client: { maxBackoffMs: 20 },
      },
    )
    await eventually(() => status(hub) === 'unreachable' && gaveUp.length > 0)
    expect(status(hub)).toBe('unreachable')
    expect(hub.links.list()[0]!.error).toBe("Remote box's host did not prove it holds this computer's key: if its token was rotated, restart `centralu serve` there; asking the machine again")
    await eventually(() => asks.length >= 4)
    const waits = [1, 2, 3].map((k) => asks[k]! - gaveUp[k - 1]!)
    expect(waits[0]).toBeGreaterThanOrEqual(45)
    expect(waits[1]).toBeGreaterThanOrEqual(95)
    expect(waits[2]).toBeGreaterThanOrEqual(190)
  })

  it('adds and removes a machine through the hub, and removing it takes its sessions and panels away', async () => {
    const remote = await remoteHost(0, seeded([['w1', 'worker', true]]).store)
    const hub = await hubHost(() => lineFor(remote.port), new Store(), false)
    const u = await ui(hub.port)
    await expect(u.call('machines.add', { name: 'x', sshTarget: '-oProxyCommand=evil' })).rejects.toThrow(/Not an ssh target/)
    await expect(u.call('machines.add', { name: 'x', sshTarget: 'box', shell: 'wsl' })).rejects.toThrow(/distro/)
    await expect(u.call('machines.add', { name: 'x', sshTarget: 'box', shell: 'wsl', wslDistro: 'Ubuntu 22.04' })).rejects.toThrow(/Not a WSL distro name: Ubuntu 22.04/)
    await expect(u.call('machines.add', { name: 'x', sshTarget: 'box', dataDir: 'C:\\cc' })).rejects.toThrow(/Not a data folder Centralu can name there: C:\\cc \(an absolute path/)
    await expect(u.call('machines.add', { name: 'x', sshTarget: 'box', shell: 'powershell', dataDir: '/tmp/cc' })).rejects.toThrow(/Not a data folder .*\(a drive path/)
    await expect(u.call('machines.add', { name: 'x', sshTarget: 'box', command: 'node x.mjs', dataDir: '/tmp/cc' })).rejects.toThrow(/sets its data folder in that command/)
    expect(await u.call('machines.list')).toEqual([])
    const added: MachineInfo = await u.call('machines.add', { name: 'Remote box', sshTarget: 'box' })
    expect(added).toMatchObject({ id: 'remote-box', shell: 'posix' })
    await eventually(() => status(hub) === 'connected')
    expect((await u.call('sessions.list')).map((s: any) => s.id)).toEqual(['remote-box.w1'])
    await u.call('grid.set', { panels: [{ kind: 'session', sessionId: 'remote-box.w1' }] })
    await u.call('machines.remove', { machineId: 'remote-box' })
    expect(await u.call('machines.list')).toEqual([])
    expect(await u.call('sessions.list')).toEqual([])
    expect(await u.call('grid.get', { tagged: true })).toEqual([])
    expect(u.events().some((e: any) => e.type === 'machine_resync' && e.machineId === 'remote-box')).toBe(true)
  })

  it('keeps grid panels of a machine’s apps while the hub knows it, refuses a stranger’s, and drops them with the machine', async () => {
    const remote = await remoteHost(0, seeded([['w1', 'worker', true]]).store)
    const hub = await hubHost(() => lineFor(remote.port), new Store(), false)
    const u = await ui(hub.port)
    await u.call('machines.add', { name: 'Remote box', sshTarget: 'box' })
    await eventually(() => status(hub) === 'connected')
    await u.call('projects.list')
    const panels = [
      { kind: 'app', projectId: 'remote-box.p-remote', appId: 'board' },
      { kind: 'app', projectId: null, appId: 'notes', machine: 'remote-box' },
      { kind: 'app', projectId: null, appId: 'notes' },
      { kind: 'app', projectId: 'remote-box.p-gone', appId: 'board' },
      { kind: 'app', projectId: null, appId: 'notes', machine: 'stranger' },
    ]
    const kept = [panels[0], panels[1], panels[2]]
    expect(await u.call('grid.set', { panels })).toEqual(kept)
    expect(await u.call('grid.get', { tagged: true })).toEqual(kept)

    await u.call('machines.remove', { machineId: 'remote-box' })
    expect(await u.call('grid.get', { tagged: true })).toEqual([{ kind: 'app', projectId: null, appId: 'notes' }])
  })

  it('closes what the tunnel opened when the machine is removed while it was opening', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const seen: string[] = []
    const tunnel: Tunnel = {
      open: async () => {
        seen.push('open')
        await gate
        seen.push('opened')
        return { url: 'ws://127.0.0.1:1', token: TOKEN, line: lineFor(1), localPort: 1 }
      },
      onDown() {},
      close: async () => void seen.push('close'),
    }
    const links = linksOf(withMachine(new Store()), { tunnelFor: () => tunnel }, RELEASE)
    cleanups.push(() => links.stop())
    links.start()
    await eventually(() => seen.includes('open'))
    await links.remove('m1')
    release()
    await eventually(() => seen.at(-1) === 'close' && seen.includes('opened'))
    expect(seen).toEqual(['open', 'close', 'opened', 'close'])
  })

  it("gives a new machine an id that is never the label this hub's own sessions go under on its machines", async () => {
    const links = linksOf(new Store(), { tunnelFor: () => new DirectTunnel(() => lineFor(1)), hubSelf: () => ({ id: 'hub-0000000a', name: 'Desk' }) }, RELEASE)
    cleanups.push(() => links.stop())
    expect((await links.add({ name: 'Desk', sshTarget: 'desk' })).id).toBe('desk-2')
  })
})

describe('a link to a host that can prove it holds the token', () => {
  it('comes up with the real host', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => status(hub) === 'connected')
  })

  it.each([
    { at: 'prove', reason: 'credential file unreadable', shown: 'Remote box cannot read its credential file' },
    { at: 'hello', reason: 'credential withdrawn', shown: "Remote box withdrew this computer's credential there" },
  ])('a refusal at the $at saying $reason asks the machine again once, then reports it and backs off instead of looping (#2980)', async ({ at, reason, shown }) => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((r) => wss.once('listening', () => r()))
    cleanups.push(() => new Promise<void>((r) => wss.close(() => r())))
    const timeline: string[] = []
    const asks: number[] = []
    const refusals: number[] = []
    wss.on('connection', (ws) => {
      timeline.push('socket')
      ws.on('message', (d: unknown) => {
        const f = JSON.parse(String(d)) as { kind: string; nonce?: string }
        if (f.kind !== at) return void ws.send(proofFrame(f.nonce))
        refusals.push(performance.now())
        ws.close(4001, reason)
      })
    })
    const hub = await hubHost(
      () => {
        timeline.push('ask')
        asks.push(performance.now())
        return lineFor((wss.address() as { port: number }).port)
      },
      new Store(),
      true,
      { log: (l) => void ((l.includes(': connecting: ') || l.includes(': refused: ')) && timeline.push(l.split(': ')[1]!)), client: { maxBackoffMs: 100 } },
    )
    await eventually(() => status(hub) === 'refused')
    expect(hub.links.list()[0]!.error).toBe(shown)
    expect(timeline.slice(0, 6)).toEqual(['ask', 'socket', 'connecting', 'ask', 'socket', 'refused'])
    await eventually(() => timeline.filter((t) => t === 'socket').length >= 5)
    expect(asks).toHaveLength(5)
    const waits = [2, 3, 4].map((k) => asks[k]! - refusals[k - 1]!)
    expect(waits[0]).toBeGreaterThanOrEqual(45)
    expect(waits[1]).toBeGreaterThanOrEqual(95)
    expect(waits[2]).toBeGreaterThanOrEqual(190)
  })

  it('never sends the token to whatever else holds the port', async () => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((r) => wss.once('listening', () => r()))
    cleanups.push(() => new Promise<void>((r) => wss.close(() => r())))
    const got: string[] = []
    wss.on('connection', (ws) => ws.on('message', (d: Buffer) => {
      got.push(d.toString())
      const f = JSON.parse(d.toString()) as { kind: string; nonce?: string }
      ws.send(JSON.stringify(f.kind === 'prove' ? { kind: 'proof', nonce: f.nonce, mac: 'A'.repeat(43) } : { kind: 'hello_ok', protocolVersion: PROTOCOL_VERSION, resyncRequired: false, currentSeq: 0 }))
    }))
    const hub = await hubHost(() => lineFor((wss.address() as { port: number }).port))
    await eventually(() => got.length >= 2)
    expect(got.join('\n')).not.toContain(`"${TOKEN}"`)
    expect(got.every((g) => JSON.parse(g).kind === 'prove')).toBe(true)
    expect(status(hub)).not.toBe('connected')
  })
})

describe('a secret for a linked computer (#3014, #3104)', () => {
  const MARKER = 'marker-value-3014'

  async function behindRelay(toHub: (frame: Record<string, unknown>) => Record<string, unknown>, cutAt?: string) {
    vi.stubEnv('CC_DATA_DIR', folder())
    const logged: string[] = []
    for (const to of ['log', 'warn', 'error'] as const) vi.spyOn(console, to).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(' ')))
    cleanups.push(async () => void vi.restoreAllMocks())
    const remote = await remoteHost()
    await trustedProject(remote.mgr, folder())
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((r) => wss.once('listening', () => r()))
    cleanups.push(() => new Promise<void>((r) => wss.close(() => r())))
    const fromHub: string[] = []
    wss.on('connection', (ws) => {
      const host = new WebSocket(`ws://127.0.0.1:${remote.port}`)
      const early: string[] = []
      host.on('open', () => early.splice(0).forEach((d) => host.send(d)))
      host.on('message', (d: Buffer) => ws.send(JSON.stringify(toHub(JSON.parse(d.toString()) as Record<string, unknown>))))
      host.on('close', () => ws.close())
      ws.on('close', () => host.close())
      ws.on('message', (d: Buffer) => {
        const text = d.toString()
        fromHub.push(text)
        if (cutAt && text.includes(cutAt)) return ws.terminate()
        if (host.readyState === WebSocket.OPEN) host.send(text)
        else early.push(text)
      })
    })
    const hub = await hubHost(() => lineFor((wss.address() as { port: number }).port))
    await eventually(() => status(hub) === 'connected')
    const u = await ui(hub.port)
    const [project] = await u.call('projects.list')
    const session = await u.call('agents.createSession', { projectId: project.id, cwd: project.path, tool: 'claude' })
    const save = () => u.call('secrets.save', { sessionId: session.id, file: 'ab'.repeat(16), value: `${MARKER}\r\n` })
    const signIn = (key: string) => u.call('agents.signInWithKey', { tool: 'claude', machine: hub.links.list()[0]!.id, key })
    return { save, signIn, logged, fromHub }
  }

  it('is written there, byte for byte, and the window gets its path there', async () => {
    const { save, logged } = await behindRelay((f) => f)
    const { path } = await save()
    expect(await realOs().files.promises.readFile(path, 'utf8')).toBe(`${MARKER}\r\n`)
    expect(logged.join('\n')).not.toContain(MARKER)
  })

  it('is not sent to an older one: the refusal names the computer and says what to do', async () => {
    const { save, logged, fromHub } = await behindRelay(({ takesSecrets: _, ...f }) => f)
    await expect(save()).rejects.toThrow('Remote box runs an older Centralu that cannot take a secret. Update it, then send again. Nothing was sent.')
    expect(fromHub.join('\n')).not.toMatch(/secrets\.save|marker-value/)
    expect(logged.join('\n')).not.toContain(MARKER)
  })

  it('an API key goes to the tool there, and never to one that would not take it', async () => {
    const now = await behindRelay((f) => f)
    await expect(now.signIn(MARKER)).rejects.toThrow(/signed in from a terminal/)
    expect(now.fromHub.join('\n')).toContain('agents.signInWithKey')
    expect(now.logged.join('\n')).not.toContain(MARKER)
    const older = await behindRelay(({ takesSignInKey: _, ...f }) => f)
    await expect(older.signIn(MARKER)).rejects.toThrow('Remote box runs an older Centralu that cannot take an API key. Update it, then save it again. Nothing was sent.')
    expect(older.fromHub.join('\n')).not.toMatch(/signInWithKey|marker-value/)
    expect(older.logged.join('\n')).not.toContain(MARKER)
  })

  it('whose link breaks while it is on its way fails without its value in the reason or the log', async () => {
    const { save, logged, fromHub } = await behindRelay((f) => f, '"secrets.save"')
    const why = await save().then(() => null, (e: unknown) => e)
    expect(why).not.toBeNull()
    expect(fromHub.join('\n')).toContain(MARKER)
    expect(`${String(why)} ${JSON.stringify(why)} ${logged.join('\n')}`).not.toContain(MARKER)
  })
})
