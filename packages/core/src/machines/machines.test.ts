import { describe, expect, it } from 'vitest'
import type { HostActivity, MachineInfo, MachineVersions } from '@cc/protocol'
import { MIN_SUPPORTED_VERSION } from '@cc/protocol/client'
import { accessNote, elevatedNote, hostStartNote, logonNote } from './machine-marks.js'
import { autostartRow, awayNote, followHubLead, followHubNote, installNote, isAway, isMirrored, machineAway, MACHINE_STATUS_LABEL, machineProblem, operationNote, changeStops, changeWaits, versionPrompt } from './machines.js'

const machine = (patch: Partial<MachineInfo> = {}): MachineInfo => ({
  id: 'box',
  name: 'Box',
  sshTarget: 'me@box',
  shell: 'posix',
  wslDistro: null,
  command: null,
  status: 'connected',
  error: null,
  versions: null,
  lastConnectedAt: null,
  nextAttemptAt: null,
  localPort: null,
  sameLocalPort: false,
  hostStarted: null,
  install: null,
  operation: null,
  autoReconnect: true,
  otherCredentials: null,
  otherCredentialsMore: 0,
  ownCredentialGone: false,
  credentialFileUnreadable: false,
  autostart: null,
  elevated: null,
  logon: null,
  handover: null,
  reach: { reachable: (patch.status ?? 'connected') === 'connected' },
  ...patch,
})

const WAITS = { reachable: false, waitsForPerson: true } as const

const versions = (patch: Partial<MachineVersions>): MachineVersions => ({
  hub: { version: '0.1.0-beta.12', protocolVersion: 1, dev: false },
  remote: { version: '0.1.0-beta.11', protocolVersion: 1, dev: false },
  older: 'remote',
  compatible: true,
  ...patch,
})

describe('away rows (#82)', () => {
  it('a row of this computer is never away', () => {
    expect(isAway({ machine: null, unreachable: true }, {})).toBe(false)
  })

  it('a row the hub listed from its mirror is not away while its machine says connected (#1611)', () => {
    expect(isAway({ machine: 'box', unreachable: true }, { box: machine() })).toBe(false)
  })

  it('a row of a machine whose link is not up is away, marked or not', () => {
    for (const status of ['unreachable', 'away', 'connecting', 'versions_differ', 'refused', 'disconnected'] as const) {
      expect(machineAway(machine({ status }))).toBe(true)
      expect(isAway({ machine: 'box' }, { box: machine({ status }) })).toBe(true)
      expect(isAway({ machine: 'box', unreachable: true }, { box: machine({ status }) })).toBe(true)
    }
    expect(isAway({ machine: 'box' }, { box: machine() })).toBe(false)
  })

  it('a machine the UI has no row for says nothing, so its rows are not away, whatever mark they carry', () => {
    expect(isAway({ machine: 'box' }, {})).toBe(false)
    expect(isAway({ machine: 'box', unreachable: true }, {})).toBe(false)
  })

  it('the machine badge, the dimming and the tooltip read one word: machineAway is isAway for every state', () => {
    const states = [undefined, ...(['connected', 'unreachable', 'away', 'connecting', 'versions_differ', 'refused', 'starting', 'updating', 'disconnected', 'stopped', 'not_running'] as const)]
    for (const status of states) {
      const machines: Record<string, MachineInfo> = status ? { box: machine({ status }) } : {}
      for (const unreachable of [false, true]) expect(isAway({ machine: 'box', unreachable }, machines)).toBe(machineAway(machines['box']))
    }
  })

  it('a row stands for what the hub last heard only while its machine is away', () => {
    expect(isMirrored({ machine: 'box', unreachable: true }, { box: machine({ status: 'unreachable' }) })).toBe(true)
    expect(isMirrored({ machine: 'box', unreachable: true }, { box: machine() })).toBe(false)
    expect(isMirrored({ machine: 'box' }, { box: machine({ status: 'unreachable' }) })).toBe(false)
    expect(isMirrored({ machine: null, unreachable: true }, {})).toBe(false)
  })
})

describe('a link error in plain words (#82)', () => {
  const problem = (status: MachineInfo['status'], error: string | null) => machineProblem(machine({ status, error }))

  it('a key ssh did not offer: run ssh-add', () => {
    const p = problem('unreachable', 'ssh could not reach me@box: me@box: Permission denied (publickey).')
    expect(p?.fix).toMatch(/ssh-add/)
  })

  it('a host key never seen: ssh once in a terminal', () => {
    const p = problem('unreachable', 'ssh could not reach me@box: Host key verification failed.')
    expect(p?.title).toMatch(/host key/)
    expect(p?.fix).toContain('`ssh me@box`')
  })

  it('no centralu on the remote: install it there', () => {
    const p = problem('unreachable', 'Centralu is not installed on me@box (run `npm i -g centralu` there, then `centralu serve` once)')
    expect(p?.title).toBe('Centralu is not installed on Box')
    expect(p?.fix).toContain('npm i -g centralu')
  })

  it('installed but not serving', () => {
    expect(problem('not_running', 'Centralu is installed on Box, but no `centralu serve` is running there')?.fix).toContain('centralu serve')
  })

  it('a machine that does not answer', () => {
    expect(problem('unreachable', 'ssh could not reach me@box: connect to host box port 22: Operation timed out')?.title).toBe('Box does not answer')
  })

  it('anything else is shown as the host said it', () => {
    expect(problem('unreachable', 'something new')).toEqual({ title: 'something new', fix: null })
  })

  it('names the .cmd shims for a PowerShell machine, and the plain names elsewhere (#688)', () => {
    const win = (status: MachineInfo['status'], error: string | null) => machineProblem(machine({ status, error, shell: 'powershell' }))
    expect(win('unreachable', 'Centralu is not installed on Box')?.fix).toBe('Install it there with `npm.cmd i -g centralu`, then run `centralu.cmd serve` once')
    expect(win('not_running', null)?.fix).toMatch(/^Run `centralu\.cmd serve --detach`/)
    expect(problem('unreachable', 'Centralu is not installed on Box')?.fix).toBe('Install it there with `npm i -g centralu`, then run `centralu serve` once')
  })

  it('a machine that refused the link says what comes next by whether anything is planned, and why behind Details (#3541)', () => {
    const refused = (patch: Partial<MachineInfo>) => machineProblem(machine({ status: 'refused', error: "Box withdrew this computer's credential there", ...patch }))
    const more = "Box withdrew this computer's credential there."
    expect(refused({ reach: { reachable: false } })).toEqual({ title: 'Box refused the link', fix: 'Centralu keeps trying', more })
    expect(refused({ autoReconnect: false, reach: WAITS })).toEqual({ title: 'Box refused the link', fix: 'Auto reconnect is off: press Reconnect', more })
    expect(refused({ reach: WAITS })?.fix).toBe('Press Reconnect')
  })

  it('a connected link has no problem', () => {
    expect(problem('connected', null)).toBeNull()
  })
})

describe('the version prompt (#82)', () => {
  it('an older remote: the exact command to run there, and nothing about connecting anyway (#3463)', () => {
    const p = versionPrompt(machine({ status: 'connected', versions: versions({}) }))
    expect(p).toEqual({
      older: 'remote', target: '0.1.0-beta.12', remoteCommand: 'npm i -g centralu@0.1.0-beta.12', updateHere: true, centralu: 'centralu',
      text: "Box runs Centralu 0.1.0-beta.11, older than this computer's 0.1.0-beta.12. Updating is optional.", why: null,
    })
  })

  it('an older remote is updated from here, unless this computer runs a development build or the machine a command of its own', () => {
    const p = versionPrompt(machine({ status: 'connected', versions: versions({}) }))!
    expect(p.updateHere).toBe(true)
    const dev = versions({})
    expect(versionPrompt(machine({ status: 'connected', versions: { ...dev, hub: { ...dev.hub, dev: true } } }))!.updateHere).toBe(false)
    const own = versionPrompt(machine({ status: 'connected', versions: versions({}), command: '~/bin/centralu' }))!
    expect(own.updateHere).toBe(false)
  })

  it('an older hub: update this computer, no remote command', () => {
    const p = versionPrompt(
      machine({
        status: 'connected',
        versions: versions({ hub: { version: '0.1.0-beta.10', protocolVersion: 1, dev: false }, older: 'hub' }),
      }),
    )
    expect(p).toMatchObject({ older: 'hub', target: '0.1.0-beta.11', remoteCommand: null })
    expect(p?.text).toBe("Box runs Centralu 0.1.0-beta.11, newer than this computer's 0.1.0-beta.10. Updating is optional.")
  })

  it('across protocols: not compatible, and says which side to update', () => {
    const p = versionPrompt(
      machine({
        status: 'versions_differ',
        versions: versions({ remote: { version: '0.2.0-beta.1', protocolVersion: 2, dev: false }, older: 'hub', compatible: false }),
      }),
    )
    expect(p?.text).toBe('Update this computer to connect: it runs Centralu 0.1.0-beta.12, Box runs 0.2.0-beta.1')
    expect(p?.why?.title).toBe('The two cannot talk to each other: protocol 2 there, 1 here.')
  })

  it('held below the minimum supported version on one protocol: says the oldest version this computer works with (#1143)', () => {
    const p = versionPrompt(
      machine({
        status: 'versions_differ',
        versions: versions({ remote: { version: '0.1.0-beta.44', protocolVersion: 1, dev: false }, older: 'remote', compatible: false }),
      }),
    )!
    expect(p).toMatchObject({ updateHere: true })
    expect(p.text).toBe(`Update Box to connect: it runs Centralu 0.1.0-beta.44, older than ${MIN_SUPPORTED_VERSION}`)
    expect(p.why?.title).toBe(`${MIN_SUPPORTED_VERSION} is the oldest version this computer works with.`)
  })

  it('held below the oldest version the computer names: says it of this computer, and offers its update (#3355)', () => {
    const remote = { version: '0.1.0-beta.300', protocolVersion: 1, dev: false, oldest: '0.1.0-beta.250' }
    const p = versionPrompt(machine({ status: 'versions_differ', versions: versions({ remote, older: 'hub', compatible: false }) }))!
    expect(p).toMatchObject({ older: 'hub', updateHere: false, remoteCommand: null })
    expect(p.text).toBe('Update this computer to connect: it runs Centralu 0.1.0-beta.12, older than 0.1.0-beta.250')
    expect(p.why?.title).toBe('0.1.0-beta.250 is the oldest version Box works with.')
  })

  it('a window of another build than its host takes the oldest version from the host, not its own', () => {
    const hub = { version: '0.1.0-beta.300', protocolVersion: 1, dev: false, oldest: '0.1.0-beta.250' }
    const p = versionPrompt(machine({ status: 'versions_differ', versions: versions({ hub, remote: { version: '0.1.0-beta.200', protocolVersion: 1, dev: false }, compatible: false }) }))!
    expect(p.text).toBe('Update Box to connect: it runs Centralu 0.1.0-beta.200, older than 0.1.0-beta.250')
  })

  it('a connected link on one protocol is offered the update, not held for it (#689)', () => {
    const p = versionPrompt(machine({ status: 'connected', versions: versions({}) }))!
    expect(p).toMatchObject({ older: 'remote', updateHere: true })
    expect(p.text).not.toMatch(/to connect/)
  })

  it('a local build brings the remote to the release it was cut from', () => {
    const v = versions({})
    const p = versionPrompt(machine({ status: 'connected', versions: { ...v, hub: { ...v.hub, version: '0.1.0-beta.13.local.2' }, remote: { ...v.remote, version: '0.1.0-beta.12' } } }))!
    expect(p).toMatchObject({ target: '0.1.0-beta.13', remoteCommand: 'npm i -g centralu@0.1.0-beta.13' })
    expect(p.why?.title).toBe('This computer runs a local build; 0.1.0-beta.13 is what gets installed there.')
  })

  it('names the .cmd shims in the command to run on a PowerShell machine (#688)', () => {
    const win = versionPrompt(machine({ status: 'connected', versions: versions({}), shell: 'powershell', command: '~/bin/centralu' }))!
    expect(win).toMatchObject({ remoteCommand: 'npm.cmd i -g centralu@0.1.0-beta.12', centralu: 'centralu.cmd' })
    expect(versionPrompt(machine({ status: 'connected', versions: versions({}) }))).toMatchObject({ remoteCommand: 'npm i -g centralu@0.1.0-beta.12', centralu: 'centralu' })
  })

  it('no prompt while a connected link has nothing to align', () => {
    expect(versionPrompt(machine({ status: 'connected', versions: versions({ older: null }) }))).toBeNull()
    expect(versionPrompt(machine({ status: 'unreachable', versions: versions({}) }))).toBeNull()
  })
})

describe('a remote host this computer started', () => {
  it('shows no problem while it is being started, and says why when it could not be', () => {
    expect(machineProblem(machine({ status: 'starting' }))).toBeNull()
    expect(MACHINE_STATUS_LABEL.starting).toBe('starting')
    const p = machineProblem(machine({ status: 'not_running', error: 'Centralu could not be started on Box: centralu serve exited (1)' }))
    expect(p).toEqual({ title: 'Centralu on Box is not running', fix: 'Run `centralu serve --detach` there, then reconnect', more: 'Centralu could not be started on Box: centralu serve exited (1). Started with that command, it keeps running after you log out.' })
  })

  it('says whether it outlives the link, and why not when it does not', () => {
    expect(hostStartNote(machine())).toBeNull()
    expect(hostStartNote(machine({ hostStarted: { how: 'detached', at: 1, note: null } }))).toEqual({ label: 'Started from here', quiet: true, title: 'This computer started Centralu there. It keeps running when this computer disconnects.', more: null })
    expect(hostStartNote(machine({ hostStarted: { how: 'detached', at: 1, note: 'Centralu installed its own Node 24.21.0 on Box, because the Node there is old.' } }))?.more).toBe(
      'Centralu installed its own Node 24.21.0 on Box, because the Node there is old.',
    )
    expect(hostStartNote(machine({ hostStarted: { how: 'link_bound', at: 1, note: 'Windows did not start Centralu through WMI.' } }))).toEqual({
      label: 'Stops with the link', quiet: false, title: 'Centralu runs there only while this computer is linked.', more: 'Windows did not start Centralu through WMI.',
    })
  })
})

describe('the update prompt and the install rows', () => {
  it('names what stops there, from the remote’s own count, and says unknown as anything running', () => {
    expect(changeStops('update', 'Box', { working: 2, approvals: 1, questions: 0, background: 0, terminals: 1, commandRuns: 0 })).toBe(
      'Updating stops Centralu on Box while it switches, and with it 2 working sessions, 1 session waiting on an approval and 1 terminal. Sessions resume on the new version, and Centralu continues each turn it cut off.',
    )
    expect(changeStops('update', 'Box', { working: 0, approvals: 0, questions: 0, background: 0, terminals: 0, commandRuns: 0 })).toBe(
      'Nothing is running on Box. Updating stops Centralu there and starts the new version.',
    )
    expect(changeStops('update', 'Box', null)).toMatch(/^Updating stops Centralu on Box while it switches: any agent working there stops/)
    const one = { working: 1, approvals: 0, questions: 0, background: 0, terminals: 0, commandRuns: 0 }
    expect(changeStops('rollback', 'Box', one)).toBe(
      'Rolling back stops Centralu on Box while it switches, and with it 1 working session. Sessions resume on the older version, and Centralu continues each turn it cut off.',
    )
    expect(changeStops('uninstall', 'Box', one)).toBe('Uninstalling stops Centralu on Box, and with it 1 working session. A turn in progress is lost.')
    expect(changeStops('uninstall', 'Box', { ...one, working: 0 })).toBe('Nothing is running on Box. Uninstalling stops Centralu there.')
  })

  it('says the step while an operation runs, and what this computer installed', () => {
    expect(operationNote(machine({ operation: { kind: 'update', step: 'stop', target: '0.1.0-beta.14', at: 1 } }))).toBe('Updating to 0.1.0-beta.14: stopping Centralu there…')
    expect(operationNote(machine({ operation: { kind: 'update', step: 'roll_back', target: '0.1.0-beta.14', at: 1 } }))).toMatch(/putting the old version back/)
    expect(operationNote(machine({}))).toBeNull()
    expect(operationNote(machine({ operation: { kind: 'autostart', step: 'on', target: null, at: 1 } }))).toBe('Turning on its start at boot…')
    expect(operationNote(machine({ operation: { kind: 'autostart', step: 'off', target: null, at: 1 } }))).toBe('Turning off its start at boot…')
    expect(installNote(machine({ install: { managed: true, current: { version: '2', node: '24' }, previous: { version: '1', node: '24' } } }))).toEqual({ text: 'Centralu 2', dev: null })
    expect(installNote(machine({ install: { managed: false, current: null, previous: null } }))).toBeNull()
  })

  it('names a dev build made there from a commit as one, never as a release (#1036)', () => {
    const dev = { version: '0.3.0-beta.7.local.2', node: '24', source: { kind: 'dev' as const, commit: '0123456789abcdef0123456789abcdef01234567', dirty: false } }
    expect(installNote(machine({ install: { managed: true, current: dev, previous: { version: '0.3.0-beta.7', node: '24' } } }))).toEqual({ text: 'Centralu 0.3.0-beta.7.local.2', dev: { label: 'Dev build', quiet: true, title: 'Built from commit 0123456789.', more: null } })
    expect(installNote(machine({ install: { managed: true, current: { ...dev, source: { ...dev.source, dirty: true } }, previous: null } }))?.dev?.title).toBe('Built from commit 0123456789, with uncommitted changes.')
  })
})

describe('the start-at-boot switch', () => {
  it('is offered only where the machine said what it would start it with', () => {
    expect(autostartRow(machine({ autostart: null }))).toBeNull()
    expect(autostartRow(machine({ autostart: { on: false, how: null, linger: null } }))).toBeNull()
    expect(autostartRow(machine({ autostart: { on: false, how: 'systemd', linger: null } }))).toEqual({ label: 'Start Centralu when Box starts', on: false, note: null, why: null })
  })

  it('says where it falls short of boot: a user manager that only starts at login, and a Windows sign-in', () => {
    expect(autostartRow(machine({ autostart: { on: true, how: 'systemd', linger: true } }))!.note).toBeNull()
    expect(autostartRow(machine({ autostart: { on: true, how: 'systemd', linger: false } }))).toMatchObject({
      note: 'Starts at login, not at boot, until `sudo loginctl enable-linger $USER` is run',
      why: { title: 'An administrator of Box runs it for your account.' },
    })
    expect(autostartRow(machine({ shell: 'powershell', autostart: { on: false, how: 'task', linger: null } }))).toEqual({ label: 'Start Centralu when you sign in to Box', on: false, note: null, why: null })
    expect(autostartRow(machine({ shell: 'wsl', autostart: { on: true, how: 'task', linger: null } }))!.note).toBe('Windows starts it at sign-in; with automatic sign-in, that is at boot')
  })

  it('names the uninstall step that removes it', () => {
    expect(operationNote(machine({ operation: { kind: 'uninstall', step: 'autostart', target: null, at: 1 } }))).toBe('Removing Centralu: removing its start at boot…')
  })
})

describe('a machine whose host runs with administrator rights (#702)', () => {
  it('is a mark that says why, with the way out, for Windows and elsewhere, and nothing when the host did not say', () => {
    expect(elevatedNote(machine({ name: 'Win', shell: 'powershell', elevated: true }))).toEqual({
      label: 'Administrator',
      quiet: false,
      title: 'Agents there run with administrator rights: Windows gives them to an administrator who signs in over ssh.',
      more: 'To run them as an ordinary user, link Win through a standard account with its own ssh key.',
    })
    expect(elevatedNote(machine({ elevated: true }))).toMatchObject({ label: 'Root', title: 'Agents there run with administrator rights: Centralu runs as root.' })
    expect(elevatedNote(machine({ elevated: false }))).toBeNull()
    expect(elevatedNote(machine({ elevated: null }))).toBeNull()
  })
})

describe('a machine whose host runs outside the Windows sign-in (#1224)', () => {
  it('says that Git there cannot use the credentials saved in Windows, with the way out, and nothing otherwise', () => {
    expect(logonNote(machine({ name: 'Win', shell: 'powershell', logon: 'network' }))).toEqual({
      label: 'No Windows sign-in',
      quiet: false,
      title: 'Centralu runs there without your Windows sign-in, so Git cannot use the credentials saved in Windows. SSH remotes work.',
      more: 'Sign in on Win: Centralu moves into your sign-in once its agents are idle.',
    })
    expect(logonNote(machine({ logon: 'interactive' }))).toBeNull()
    expect(logonNote(machine({ logon: 'batch' }))).toBeNull()
    expect(logonNote(machine({ logon: null }))).toBeNull()
  })

  it('says it waits for the host’s work to end, or that it gave up, as the hand-over said (#1224)', () => {
    expect(logonNote(machine({ name: 'Win', logon: 'network', handover: { state: 'waiting', since: 1 } }))?.more).toBe(
      'It moves into your sign-in once its agents, terminals and commands there are idle.',
    )
    expect(logonNote(machine({ name: 'Win', logon: 'network', handover: { state: 'gave_up', since: 1 } }))?.more).toBe(
      'It tries again to move into your sign-in at your next one there: its agents, terminals or commands stayed busy for 30 minutes.',
    )
    expect(logonNote(machine({ logon: 'interactive', handover: { state: 'gave_up', since: 1 } }))).toBeNull()
  })
})

describe('a machine that is away, stopped or disconnected (#1143, #1341)', () => {
  it('does not promise that Centralu keeps trying: the person presses Connect', () => {
    const away = machine({ status: 'unreachable', error: null, autoReconnect: false, reach: WAITS })
    expect(machineProblem(away)).toEqual({ title: 'Box is away', fix: 'Auto reconnect is off: press Reconnect' })
    expect(machineProblem({ ...away, error: 'ssh: connect to host box port 22: Operation timed out' })).toMatchObject({
      fix: 'Auto reconnect is off: press Reconnect', more: 'It may be asleep, off or on another network.',
    })
  })

  it('keeps saying that Centralu keeps trying while the switch is on, and for a host that does not say', () => {
    expect(machineProblem(machine({ status: 'unreachable', error: null }))?.fix).toBe('Centralu keeps trying')
    const { autoReconnect: _, ...older } = machine({ status: 'unreachable', error: null })
    expect(machineProblem(older)?.fix).toBe('Centralu keeps trying')
  })

  it('says stopped, with Start as the fix and the host’s words as the reason', () => {
    expect(MACHINE_STATUS_LABEL.stopped).toBe('stopped')
    expect(machineProblem(machine({ status: 'stopped', error: 'Centralu was stopped on Box by quitting Centralu there' }))).toEqual({
      title: 'Centralu is stopped on Box',
      fix: 'Press Start to start it there',
      more: 'Centralu was stopped on Box by quitting Centralu there.',
    })
    expect(machineProblem(machine({ status: 'stopped', error: null }))?.title).toBe('Centralu is stopped on Box')
  })

  it('is disconnected without a problem to fix, and the row says so', () => {
    expect(machineProblem(machine({ status: 'disconnected' }))).toBeNull()
    expect(MACHINE_STATUS_LABEL.disconnected).toBe('disconnected')
  })
})

describe('the update prompt when sessions are in a turn', () => {
  const act = (o: Partial<HostActivity>): HostActivity => ({ working: 0, approvals: 0, questions: 0, background: 0, terminals: 0, commandRuns: 0, ...o })

  it('says the update waits for them and stops nothing before, with what stops after', () => {
    const text = changeWaits('update', 'Box', act({ working: 2, approvals: 1, terminals: 4 }))
    expect(text).toBe(
      '3 sessions on Box are in a turn. Update installs beside Centralu there and waits until they are done; nothing is stopped before that. Then it stops Centralu there while it switches: its terminals and running commands end with it, and sessions resume on the new version.',
    )
  })

  it('says the same of a rollback and an uninstall, each with what comes after it', () => {
    expect(changeWaits('rollback', 'Box', act({ working: 1 }))).toBe(
      '1 session on Box is in a turn. Roll back waits until it is done; nothing is stopped before that. Then it stops Centralu there while it switches: its terminals and running commands end with it, and sessions resume on the older version.',
    )
    expect(changeWaits('uninstall', 'Box', act({ working: 2 }))).toBe(
      '2 sessions on Box are in a turn. Uninstall waits until they are done; nothing is stopped before that. Then it stops Centralu there: its terminals and running commands end with it.',
    )
  })

  it('says it in the singular for one session, counting background work as a turn', () => {
    expect(changeWaits('update', 'Box', act({ background: 1 }))).toMatch(/^1 session on Box is in a turn\..* waits until it is done;/)
  })

  it('says nothing when none is in a turn (terminals and commands alone wait for nobody) or the machine cannot say', () => {
    expect(changeWaits('update', 'Box', act({ terminals: 3, commandRuns: 2 }))).toBeNull()
    expect(changeWaits('update', 'Box', act({}))).toBeNull()
    expect(changeWaits('update', 'Box', null)).toBeNull()
    expect(changeWaits('update', 'Box', undefined)).toBeNull()
  })

  it('names the step of the wait on the row', () => {
    expect(operationNote({ operation: { kind: 'update', step: 'wait_idle', target: '0.2.0', at: 1 } })).toBe('Updating to 0.2.0: waiting for its sessions to finish…')
    expect(operationNote({ operation: { kind: 'update', step: 'wait_idle', target: '0.2.0', at: 1, count: 2 } })).toBe('Updating to 0.2.0: waiting for 2 sessions in a turn…')
    expect(operationNote({ operation: { kind: 'update', step: 'wait_idle', target: '0.2.0', at: 1, count: 1 } })).toBe('Updating to 0.2.0: waiting for 1 session in a turn…')
    expect(operationNote({ operation: { kind: 'update', step: 'wait_open', target: '0.2.0', at: 1, count: 1 } })).toBe('Updating to 0.2.0: waiting for 1 open terminal or command there…')
    expect(operationNote({ operation: { kind: 'update', step: 'wait_open', target: '0.2.0', at: 1, count: 3 } })).toBe('Updating to 0.2.0: waiting for 3 open terminals or commands there…')
    expect(operationNote({ operation: { kind: 'update', step: 'wait_unread', target: '0.2.0', at: 1 } })).toBe('Updating to 0.2.0: waiting: it cannot read what runs there now…')
  })
})

describe('a machine that is away', () => {
  it('has a label of its own, apart from a link that failed', () => {
    expect(MACHINE_STATUS_LABEL.away).toBe('away')
    expect(MACHINE_STATUS_LABEL.unreachable).toBe('away')
  })

  it('says it is asleep, off or off the network, not what ssh said; the row says when it tries again', () => {
    const p = machineProblem(machine({ status: 'away', error: 'ssh could not reach Box: ssh: connect to host box port 22: Operation timed out' }))
    expect(p).toEqual({ title: 'Box is asleep, off or off the network', fix: null })
    expect(p?.title).not.toMatch(/ssh|timed out/i)
  })

  it('says to press Reconnect when Auto reconnect is off', () => {
    expect(machineProblem(machine({ status: 'away', error: 'x', autoReconnect: false, reach: WAITS }))?.fix).toBe('Auto reconnect is off: press Reconnect')
  })

  it('still names a real failure by what it is', () => {
    expect(machineProblem(machine({ status: 'unreachable', error: 'ssh could not reach Box: me@box: Permission denied (publickey).' }))?.title).toMatch(/did not accept your ssh key/)
  })

  it('tells when it was last connected and when the next attempt is due, in minutes', () => {
    const now = 10_000_000
    const away = { reach: { reachable: false as const } }
    expect(awayNote({ ...away, lastConnectedAt: now - 39 * 60_000, nextAttemptAt: now + 3 * 60_000 - 1 }, now)).toEqual({ lastConnected: '39m ago', next: 'in 3 min' })
    expect(awayNote({ ...away, lastConnectedAt: now - 5 * 3_600_000, nextAttemptAt: now + 20_000 }, now)).toEqual({ lastConnected: '5h ago', next: 'in under a minute' })
    expect(awayNote({ ...away, lastConnectedAt: now - 3 * 86_400_000, nextAttemptAt: null }, now)).toEqual({ lastConnected: '3d ago', next: null })
    expect(awayNote({ ...away, lastConnectedAt: null, nextAttemptAt: now - 1 }, now)).toEqual({ lastConnected: null, next: null })
  })
})

describe("a machine's reach (R5)", () => {
  const now = 10_000_000
  const away = (reach: MachineInfo['reach'], autoReconnect = true) => machine({ status: 'away', error: 'x', autoReconnect, lastConnectedAt: now - 60_000, nextAttemptAt: now + 60_000, reach })

  it('is the fact the hub says, over the status', () => {
    expect(machineAway(machine({ status: 'connected', reach: { reachable: false } }))).toBe(true)
    expect(machineAway(machine({ status: 'connected', reach: { reachable: true } }))).toBe(false)
  })

  it('offers Connect and says no next attempt only where nothing here connects it', () => {
    expect(machineProblem(away(WAITS, false))?.fix).toBe('Auto reconnect is off: press Reconnect')
    expect(awayNote(away(WAITS, false), now).next).toBeNull()
    expect(machineProblem(away({ reachable: false, attempt: 'an attempt to connect it is still under way' }, false))?.fix).toBeNull()
    expect(awayNote(away({ reachable: false }), now).next).toBe('in under a minute')
  })
})

describe("linked machines following this computer's version (#1508)", () => {
  it('says so in Settings only while automatic updates are on', () => {
    expect(followHubLead(true)).toEqual({
      text: "Automatic updates keep linked machines on this computer's version.",
      more: 'Each one on an older release is updated once no session there is in a turn.',
    })
    expect(followHubLead(false)).toBeNull()
  })

  it('says why the update of its own did not go through, and whether it tries once more', () => {
    expect(followHubNote({ followHub: null })).toBeNull()
    expect(followHubNote({})).toBeNull()
    expect(followHubNote({ followHub: { version: '0.2.0', failed: 'The registry did not answer.', retryAt: 5 } })).toEqual({
      text: 'The automatic update to 0.2.0 failed: one more try in a few minutes', why: { title: 'The registry did not answer.', more: null },
    })
    expect(followHubNote({ followHub: { version: '0.2.0', failed: 'Cancelled', retryAt: null } })).toEqual({
      text: 'The automatic update to 0.2.0 failed: update it here', why: { title: 'Cancelled.', more: 'This computer does not try again for this version.' },
    })
  })
})

describe('what stands behind a mark on a card (#3534)', () => {
  it('marks a full access that is not an ordinary one, and says what is special about it', () => {
    const access = { hubsName: false, replaced: false }
    expect(accessNote(access)).toBeNull()
    expect(accessNote({ ...access, replaced: true })).toMatchObject({ label: 'Replacement', title: 'It replaced an earlier one of that name.' })
    expect(accessNote({ ...access, hubsName: true, replaced: true })).toMatchObject({ label: 'Not made here', more: 'If you do not know it, press Revoke.' })
    expect(accessNote({ ...access, gone: true })).toMatchObject({ label: 'Withdrawn', title: 'It was used, then withdrawn.', more: null })
    expect(accessNote({ ...access, hubsName: true, gone: true })).toMatchObject({ label: 'Withdrawn', title: 'It was used, then withdrawn.', more: "It has this computer's name, but this computer did not make it." })
  })
})
