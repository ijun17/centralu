import { afterEach, describe, expect, it } from 'vitest'
import { centraluOutcome } from '../sessions/assistant-commands.test-helpers.js'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { fakeExe } from '../fake-exe.test-helpers.js'
import { type MachineInfo } from '@cc/protocol'
import { Store } from '../dev-services/store.js'
import { DirectTunnel } from './tunnel.js'
import { folder, runCleanups } from './links-world.test-helpers.js'
import { SLOW, eventually } from '../../../../tooling/test-timing.js'
import { trustedProject } from '../sessions/trusted-project.test-helpers.js'
import { remoteHost, type Hub, hubHost, ui, lineFor, status } from './linked-pair.test-helpers.js'

afterEach(runCleanups)

describe('machines.autostart (#82)', () => {
  async function setup(o: { how?: 'systemd' | 'task' | null; refuse?: string; gate?: Promise<void> } = {}) {
    const remote = await remoteHost()
    const how = o.how === undefined ? 'systemd' : o.how
    let on = false
    const runs: string[] = []
    const exec = async (cmd: string) => {
      const action = /serve --autostart (on|off|status)/.exec(cmd)?.[1]
      runs.push(action ?? cmd)
      if (o.gate && action === 'on') await o.gate
      if (o.refuse && action === 'on') return { code: 1, stderr: '', stdout: `${JSON.stringify({ v: 1, autostart: { ok: false, on, how, linger: null, message: o.refuse } })}\n` }
      if (action === 'on' || action === 'off') on = action === 'on' && how !== null
      return { code: 0, stderr: '', stdout: `${JSON.stringify({ v: 1, autostart: { ok: true, on, how, linger: on ? false : null } })}\n` }
    }
    const tunnel = Object.assign(new DirectTunnel(() => lineFor(remote.port, { autostart: { on, how, linger: on ? false : null } })), { exec })
    const hub = await hubHost(() => lineFor(remote.port), new Store(), true, { tunnelFor: () => tunnel })
    await eventually(() => status(hub) === 'connected')
    return { hub, u: await ui(hub.port), runs, isOn: () => on }
  }

  it('reads it from the connection line at link start, off by default', async () => {
    const { hub, runs } = await setup()
    expect(hub.links.list()[0]!.autostart).toEqual({ on: false, how: 'systemd', linger: null })
    expect(runs).toEqual([])
  })

  it('turns it on and off through the Centralu there, and the row follows what the machine answered', async () => {
    const { hub, u, runs, isOn } = await setup()
    const r = await u.call('machines.autostart', { machineId: 'm1', on: true })
    expect(r).toMatchObject({ autostart: { on: true, how: 'systemd', linger: false }, machine: { id: 'm1', autostart: { on: true, linger: false } } })
    expect(isOn()).toBe(true)
    await eventually(() => u.events().some((e) => e.type === 'machine_status' && e.machine.autostart?.on === true))
    expect((await u.call('machines.autostart', { machineId: 'm1' })).autostart).toEqual({ on: true, how: 'systemd', linger: false })
    expect((await u.call('machines.autostart', { machineId: 'm1', on: false })).autostart).toEqual({ on: false, how: 'systemd', linger: null })
    expect(runs).toEqual(['on', 'status', 'off'])
    expect(hub.links.list()[0]!.autostart?.on).toBe(false)
    expect(status(hub)).toBe('connected')
  })

  it('says on the row while it runs, and a change asked meanwhile is refused naming it (#850)', async () => {
    let release!: () => void
    const { hub, u } = await setup({ gate: new Promise<void>((r) => (release = r)) })
    const turning = u.call('machines.autostart', { machineId: 'm1', on: true })
    await eventually(() => hub.links.list()[0]!.operation !== null, 2000)
    expect(hub.links.list()[0]!.operation).toMatchObject({ kind: 'autostart', step: 'on', target: null })
    await eventually(() => u.events().some((e) => e.type === 'machine_status' && e.machine.operation?.kind === 'autostart'))
    await expect(u.call('machines.autostart', { machineId: 'm1', on: false })).rejects.toThrow('Remote box is busy with autostart; wait until it is done')
    release()
    expect((await turning).autostart.on).toBe(true)
    expect(hub.links.list()[0]!.operation).toBeNull()
    expect((await u.call('machines.autostart', { machineId: 'm1', on: false })).autostart.on).toBe(false)
  })

  it('passes on the machine’s refusal in one sentence, and keeps the row as the machine has it', async () => {
    const { hub, u } = await setup({ how: 'task', refuse: 'Task Scheduler did not take the task: Access is denied.' })
    await expect(u.call('machines.autostart', { machineId: 'm1', on: true })).rejects.toThrow(
      'Centralu on box could not be set to start at boot: Task Scheduler did not take the task: Access is denied.',
    )
    expect(hub.links.list()[0]!.autostart).toEqual({ on: false, how: 'task', linger: null })
    await expect(u.call('machines.autostart', { machineId: 'nope', on: true })).rejects.toThrow(/No linked machine/)
  })

  it('is refused where the hub has no shell on the machine', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => status(hub) === 'connected')
    await expect((await ui(hub.port)).call('machines.autostart', { machineId: 'm1', on: true })).rejects.toThrow(/no shell on Remote box/)
  })
})

describe('machines.sshHosts and machines.probe (#514)', () => {
  it('lists the ssh config’s hosts through the hub, each marked with the machines linked through it, and probes one', async () => {
    const remote = await remoteHost()
    const home = folder()
    mkdirSync(join(home, '.ssh'))
    writeFileSync(join(home, '.ssh', 'config'), 'Host *\n  User me\nHost box laptop\n')
    const ssh = fakeExe(
      home,
      'ssh',
      `const a = process.argv.slice(2)
if (a[0] === '-G') { process.stdout.write('user me\\nhostname ' + a[2] + '.lan\\nport 22\\n'); process.exit(0) }
process.stderr.write('sh: powershell: not found\\n')
process.exit(127)
`,
    )
    const hub = await hubHost(() => lineFor(remote.port), new Store(), true, { ssh: { ssh, home } })
    const u = await ui(hub.port)
    expect(await u.call('machines.sshHosts')).toEqual({
      configFile: ['~', '.ssh', 'config'].join(sep),
      notes: [],
      hosts: [
        { alias: 'box', hostName: 'box.lan', user: 'me', port: 22, source: `${['~', '.ssh', 'config'].join(sep)}:3`, linked: [{ machineId: 'm1', name: 'Remote box', shell: 'posix', wslDistro: null }] },
        { alias: 'laptop', hostName: 'laptop.lan', user: 'me', port: 22, source: `${['~', '.ssh', 'config'].join(sep)}:3`, linked: [] },
      ],
    })
    expect(await u.call('machines.probe', { sshTarget: 'laptop' })).toMatchObject({ sshTarget: 'laptop', reachable: true, os: 'posix' })
    await expect(u.call('machines.probe', { sshTarget: '-oProxyCommand=x' })).rejects.toThrow(/Not an ssh target/)
  }, 30_000 * SLOW)
})

describe('add_project and list_machines on a linked machine (#1220)', () => {
  const addCard = (hub: Hub, orcId: string) => {
    const pending = hub.mgr.table.listSessions().find((s) => s.id === orcId)?.pendingApproval
    return pending?.detail.kind === 'project_add' ? { requestId: pending.requestId, detail: pending.detail } : undefined
  }
  const addProject = (hub: Hub, orcId: string, args: Record<string, unknown>) => centraluOutcome(hub.mgr, orcId, { action: 'add_project', args })

  async function linked(o: { without?: readonly string[] } = {}) {
    const remote = await remoteHost(0, new Store(), o.without ? { without: o.without } : {})
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => status(hub) === 'connected')
    const orc = await hub.mgr.assistantSlot.assistant()
    return { remote, hub, orc, u: await ui(hub.port) }
  }

  it("shows the facts that machine read on the card, and on Allow registers the folder there as its Add project does", async () => {
    const { remote, hub, orc, u } = await linked()
    const site = join(folder(), 'site')
    mkdirSync(site)
    execFileSync('git', ['init', '-q', site])
    execFileSync('git', ['-C', site, 'remote', 'add', 'origin', 'https://example.com/me/site.git'])
    const call = addProject(hub, orc.id, { path: site, machine: 'remote box' })
    await eventually(() => !!addCard(hub, orc.id))
    expect(addCard(hub, orc.id)!.detail).toEqual({
      kind: 'project_add',
      name: 'site',
      path: site,
      machine: 'Remote box',
      exists: true,
      folder: true,
      git: true,
      origin: 'https://example.com/me/site.git',
      text: `Add the existing folder ${site} on Remote box as the project site? It is a git repository (origin https://example.com/me/site.git).`,
    })
    expect(remote.store.projects.listProjects()).toEqual([])
    expect(hub.store.projects.listProjects()).toEqual([])

    hub.mgr.inputs.respondApproval(orc.id, addCard(hub, orc.id)!.requestId, 'allow')
    const r = await call
    expect(r.isError).toBeFalsy()
    const [kept] = remote.store.projects.listProjects()
    expect(kept).toMatchObject({ path: site, name: 'site', trusted: false })
    expect(hub.store.projects.listProjects()).toEqual([])
    expect(r.text).toContain(`the project site (p_${kept!.id.slice(0, 8)}) on Remote box.`)
    expect(r.text).toContain('on Remote box')
    await eventually(() => u.events().some((e) => e.type === 'projects_changed' && e.added === `m1.${kept!.id}`))
    expect((await u.call('projects.list')).map((p: { id: string }) => p.id)).toContain(`m1.${kept!.id}`)
  })

  it('adds nothing there when the person denies it', async () => {
    const { remote, hub, orc } = await linked()
    const plain = folder()
    const call = addProject(hub, orc.id, { path: plain, machine: 'm1' })
    await eventually(() => !!addCard(hub, orc.id))
    expect(addCard(hub, orc.id)!.detail).toMatchObject({ machine: 'Remote box', git: false, origin: null })
    hub.mgr.inputs.respondApproval(orc.id, addCard(hub, orc.id)!.requestId, 'deny')
    expect((await call).isError).toBe(true)
    expect(remote.store.projects.listProjects()).toEqual([])
  })

  it("refuses a missing path, a file and a folder already a project there, each before any card", async () => {
    const { remote, hub, orc } = await linked()
    const dir = folder()
    writeFileSync(join(dir, 'notes.txt'), 'a file')
    const kept = await remote.mgr.projects.creation.addProject(join(dir))
    for (const [path, reason] of [
      [join(dir, 'nowhere'), /^Nothing was added: nothing is at .* on Remote box/],
      [join(dir, 'notes.txt'), /is a file, not a folder/],
      [dir, /already the project "/],
    ] as const) {
      const r = await addProject(hub, orc.id, { path, machine: 'Remote box' })
      expect(r.isError, path).toBe(true)
      expect(r.text, path).toMatch(reason)
      expect(addCard(hub, orc.id), path).toBeUndefined()
      if (path === dir) expect(r.text).toContain(`[m1.${kept.id}]`)
    }
    expect(remote.store.projects.listProjects().length).toBe(1)
  })

  it('reads the folder there again after Allow: one made a project while the card stood is not reported as added', async () => {
    const { remote, hub, orc } = await linked()
    const site = folder()
    const call = addProject(hub, orc.id, { path: site, machine: 'Remote box' })
    await eventually(() => !!addCard(hub, orc.id))
    const meanwhile = await remote.mgr.projects.creation.addProject(site)
    hub.mgr.inputs.respondApproval(orc.id, addCard(hub, orc.id)!.requestId, 'allow')
    const r = await call
    expect(r.isError).toBe(true)
    expect(r.text).toMatch(/already the project .* changed while the card stood/)
    expect(r.text).toContain(`[m1.${meanwhile.id}]`)
    expect(remote.store.projects.listProjects().length).toBe(1)
  })

  it('lists the machines machines.list answers, one line each', async () => {
    const { hub, orc, u } = await linked()
    const listed: MachineInfo[] = await u.call('machines.list')
    const r = await hub.mgr.assistantSlot.runCentraluTool(orc.id, 'centralu', { action: 'list_machines', args: {} })
    const lines = r.text.split('\n').filter((l) => l.startsWith('- '))
    expect(lines).toEqual(listed.map((m) => `- ${JSON.stringify(m.name)} [${m.id}]: ${m.status}; macOS or Linux, Unix shell; auto reconnect on`))
    expect(lines).toEqual(['- "Remote box" [m1]: connected; macOS or Linux, Unix shell; auto reconnect on'])
  })
})

describe('the machine commands on a real hub (#1219)', () => {
  const machineCard = (hub: Hub, orcId: string) => {
    const pending = hub.mgr.table.listSessions().find((s) => s.id === orcId)?.pendingApproval
    return pending?.detail.kind === 'other' && pending.detail.about === 'machine_change' ? pending : undefined
  }
  const run = (hub: Hub, orcId: string, command: string, args: Record<string, unknown>) => centraluOutcome(hub.mgr, orcId, { action: command, args })

  it('reconnects a machine whose switch is on, and turns the switch off, with no card, as the row does', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => status(hub) === 'connected')
    const orc = await hub.mgr.assistantSlot.assistant()
    expect((await run(hub, orc.id, 'reconnect_machine', { machine: 'm1' })).isError).toBeFalsy()
    const r = await run(hub, orc.id, 'set_machine_auto_reconnect', { machine: 'remote box', on: false })
    expect(r.isError).toBeFalsy()
    expect(hub.links.list()[0]!.autoReconnect).toBe(false)
    expect(r.text).toContain('auto reconnect off')
    expect(machineCard(hub, orc.id)).toBeUndefined()
  })

  it('asks before it undoes what the person chose: a machine they disconnected or turned off, and Auto reconnect turned back on (#1341)', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => status(hub) === 'connected')
    const orc = await hub.mgr.assistantSlot.assistant()
    await run(hub, orc.id, 'set_machine_auto_reconnect', { machine: 'remote box', on: false })
    await hub.links.disconnect('m1')
    expect(status(hub)).toBe('disconnected')

    const denied = run(hub, orc.id, 'reconnect_machine', { machine: 'remote box' })
    await eventually(() => !!machineCard(hub, orc.id))
    hub.mgr.inputs.respondApproval(orc.id, machineCard(hub, orc.id)!.requestId, 'deny')
    expect((await denied).isError).toBe(true)
    expect(status(hub)).toBe('disconnected')

    const allowed = run(hub, orc.id, 'reconnect_machine', { machine: 'remote box' })
    await eventually(() => !!machineCard(hub, orc.id))
    hub.mgr.inputs.respondApproval(orc.id, machineCard(hub, orc.id)!.requestId, 'allow')
    expect((await allowed).isError).toBeFalsy()
    await eventually(() => status(hub) === 'connected')

    const on = run(hub, orc.id, 'set_machine_auto_reconnect', { machine: 'remote box', on: true })
    await eventually(() => !!machineCard(hub, orc.id))
    expect(hub.links.list()[0]!.autoReconnect).toBe(false)
    hub.mgr.inputs.respondApproval(orc.id, machineCard(hub, orc.id)!.requestId, 'allow')
    expect((await on).isError).toBeFalsy()
    expect(hub.links.list()[0]!.autoReconnect).toBe(true)
  })

  it("removes a machine only after the card, and its projects leave the hub's list", async () => {
    const remote = await remoteHost()
    await trustedProject(remote.mgr, folder())
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => status(hub) === 'connected')
    const u = await ui(hub.port)
    expect((await u.call('projects.list')).length).toBe(1)
    const here = await hub.mgr.projects.creation.addProject(folder())
    const orc = await hub.mgr.assistantSlot.assistant()
    const call = run(hub, orc.id, 'remove_machine', { machine: 'Remote box' })
    await eventually(() => !!machineCard(hub, orc.id))
    expect(hub.links.list().length).toBe(1)
    hub.mgr.inputs.respondApproval(orc.id, machineCard(hub, orc.id)!.requestId, 'allow')
    expect((await call).isError).toBeFalsy()
    expect(hub.links.list()).toEqual([])
    expect((await u.call('projects.list')).map((p: { id: string }) => p.id)).toEqual([here.id])
    expect(remote.store.projects.listProjects().length).toBe(1)
  })

  it('disconnects the real link with no card, reads what an update would stop, and refuses what has nothing to act on before any card (#1219)', async () => {
    const remote = await remoteHost(0, new Store(), { activity: () => ({ working: 1, approvals: 0, questions: 0, background: 0, terminals: 0, commandRuns: 0 }) })
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => status(hub) === 'connected')
    const orc = await hub.mgr.assistantSlot.assistant()
    const activity = await run(hub, orc.id, 'machine_activity', { machine: 'Remote box' })
    expect(activity.isError).toBeFalsy()
    expect(activity.text).toBe('On Remote box, an update or a restart would stop: 1 sessions working.')
    for (const command of ['rollback_machine', 'uninstall_machine']) {
      const r = await run(hub, orc.id, command, { machine: 'Remote box' })
      expect(r.isError, command).toBe(true)
      expect(machineCard(hub, orc.id), command).toBeUndefined()
    }
    expect(status(hub)).toBe('connected')
    const r = await run(hub, orc.id, 'disconnect_machine', { machine: 'Remote box' })
    expect(r.isError).toBeFalsy()
    expect(status(hub)).toBe('disconnected')
    expect(machineCard(hub, orc.id)).toBeUndefined()
    const back = run(hub, orc.id, 'reconnect_machine', { machine: 'Remote box' })
    await eventually(() => !!machineCard(hub, orc.id))
    hub.mgr.inputs.respondApproval(orc.id, machineCard(hub, orc.id)!.requestId, 'deny')
    expect((await back).isError).toBe(true)
    expect(status(hub)).toBe('disconnected')
  })

  it('refuses an install this computer cannot make before any card', async () => {
    const remote = await remoteHost()
    const hub = await hubHost(() => lineFor(remote.port))
    await eventually(() => status(hub) === 'connected')
    const orc = await hub.mgr.assistantSlot.assistant()
    const r = await run(hub, orc.id, 'install_machine', { machine: 'Remote box', action: 'update' })
    expect(r).toEqual({ text: 'Nothing changed: This computer cannot install on Remote box.', isError: true })
    expect(machineCard(hub, orc.id)).toBeUndefined()
  })
})
