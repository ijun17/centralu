import { describe, expect, it } from 'vitest'
import type { HostActivity, MachineInfo, MachineVersions } from '@cc/protocol'
import { MIN_SUPPORTED_VERSION } from '@cc/protocol/client'
import { autostartRow, awayNote, elevatedNote, followHubLead, followHubNote, hostStartNote, installNote, isAway, isMirrored, logonNote, machineAway, machineReach, MACHINE_STATUS_LABEL, machineProblem, operationNote, changeStops, changeWaits, versionPrompt } from './machines.js'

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
  ...patch,
})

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
    expect(win('refused', null)?.fix).toBe('Restart `centralu.cmd serve` there, then reconnect')
    expect(problem('unreachable', 'Centralu is not installed on Box')?.fix).toBe('Install it there with `npm i -g centralu`, then run `centralu serve` once')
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
      text: "Box runs Centralu 0.1.0-beta.11, older than this computer's 0.1.0-beta.12. Update it, or keep it as it is.",
    })
  })

  it('an older remote is updated from here, unless this computer runs a development build or the machine a command of its own', () => {
    const p = versionPrompt(machine({ status: 'connected', versions: versions({}) }))!
    expect(p.updateHere).toBe(true)
    expect(p.text).toMatch(/Update it, or keep it as it is\.$/)
    const dev = versions({})
    expect(versionPrompt(machine({ status: 'connected', versions: { ...dev, hub: { ...dev.hub, dev: true } } }))!.updateHere).toBe(false)
    const own = versionPrompt(machine({ status: 'connected', versions: versions({}), command: '~/bin/centralu' }))!
    expect(own.updateHere).toBe(false)
    expect(own.text).toMatch(/Update it there, or keep it as it is\.$/)
  })

  it('an older hub: update this computer, no remote command', () => {
    const p = versionPrompt(
      machine({
        status: 'connected',
        versions: versions({ hub: { version: '0.1.0-beta.10', protocolVersion: 1, dev: false }, older: 'hub' }),
      }),
    )
    expect(p).toMatchObject({ older: 'hub', target: '0.1.0-beta.11', remoteCommand: null })
    expect(p?.text).toMatch(/Update this computer/)
  })

  it('across protocols: not compatible, and says which side to update', () => {
    const p = versionPrompt(
      machine({
        status: 'versions_differ',
        versions: versions({ remote: { version: '0.2.0-beta.1', protocolVersion: 2, dev: false }, older: 'hub', compatible: false }),
      }),
    )
    expect(p?.text).toMatch(/cannot talk to each other until this computer is updated/)
  })

  it('held below the minimum supported version on one protocol: says the oldest version this computer works with (#1143)', () => {
    const p = versionPrompt(
      machine({
        status: 'versions_differ',
        versions: versions({ remote: { version: '0.1.0-beta.44', protocolVersion: 1, dev: false }, older: 'remote', compatible: false }),
      }),
    )!
    expect(p).toMatchObject({ updateHere: true })
    expect(p.text).toBe(
      `Box runs Centralu 0.1.0-beta.44, older than ${MIN_SUPPORTED_VERSION}, the oldest this computer works with. They cannot connect until Box is updated.`,
    )
  })

  it('held below the oldest version the computer names: says it of this computer, and offers its update (#3355)', () => {
    const remote = { version: '0.1.0-beta.300', protocolVersion: 1, dev: false, oldest: '0.1.0-beta.250' }
    const p = versionPrompt(machine({ status: 'versions_differ', versions: versions({ remote, older: 'hub', compatible: false }) }))!
    expect(p).toMatchObject({ older: 'hub', updateHere: false, remoteCommand: null })
    expect(p.text).toBe('This computer runs Centralu 0.1.0-beta.12, older than 0.1.0-beta.250, the oldest Box works with. They cannot connect until this computer is updated.')
  })

  it('a window of another build than its host takes the oldest version from the host, not its own', () => {
    const hub = { version: '0.1.0-beta.300', protocolVersion: 1, dev: false, oldest: '0.1.0-beta.250' }
    const p = versionPrompt(machine({ status: 'versions_differ', versions: versions({ hub, remote: { version: '0.1.0-beta.200', protocolVersion: 1, dev: false }, compatible: false }) }))!
    expect(p.text).toBe('Box runs Centralu 0.1.0-beta.200, older than 0.1.0-beta.250, the oldest this computer works with. They cannot connect until Box is updated.')
  })

  it('a connected link on one protocol is offered the update, not held for it (#689)', () => {
    const p = versionPrompt(machine({ status: 'connected', versions: versions({}) }))!
    expect(p).toMatchObject({ older: 'remote', updateHere: true })
    expect(p.text).toMatch(/Update it, or keep it as it is\.$/)
  })

  it('a local build brings the remote to the release it was cut from', () => {
    const v = versions({})
    const p = versionPrompt(machine({ status: 'connected', versions: { ...v, hub: { ...v.hub, version: '0.1.0-beta.13.local.2' }, remote: { ...v.remote, version: '0.1.0-beta.12' } } }))!
    expect(p).toMatchObject({ target: '0.1.0-beta.13', remoteCommand: 'npm i -g centralu@0.1.0-beta.13' })
    expect(p.text).toMatch(/a local build; 0\.1\.0-beta\.13 is what gets installed there/)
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
    expect(p).toEqual({ title: 'Centralu could not be started on Box: centralu serve exited (1)', fix: expect.stringMatching(/centralu serve --detach/) })
  })

  it('says whether it outlives the link, and why not when it does not', () => {
    expect(hostStartNote(machine())).toBeNull()
    expect(hostStartNote(machine({ hostStarted: { how: 'detached', at: 1, note: null } }))).toMatch(/keeps running when this computer disconnects/)
    expect(hostStartNote(machine({ hostStarted: { how: 'detached', at: 1, note: 'Centralu installed its own Node 24.21.0 on Box, because the Node there is old.' } }))).toBe(
      'This computer started Centralu there. It keeps running when this computer disconnects. Centralu installed its own Node 24.21.0 on Box, because the Node there is old.',
    )
    expect(hostStartNote(machine({ hostStarted: { how: 'link_bound', at: 1, note: 'Windows did not start Centralu through WMI.' } }))).toBe(
      'Centralu runs there only while this computer is linked, and stops with the link. Windows did not start Centralu through WMI.',
    )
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
    expect(installNote(machine({ install: { managed: true, current: { version: '2', node: '24' }, previous: { version: '1', node: '24' } } }))).toBe(
      'Installed from this computer: Centralu 2 (1 kept to roll back to)',
    )
    expect(installNote(machine({ install: { managed: false, current: null, previous: null } }))).toBeNull()
  })

  it('names a dev build made there from a commit as one, never as a release (#1036)', () => {
    const dev = { version: '0.3.0-beta.7.local.2', node: '24', source: { kind: 'dev' as const, commit: '0123456789abcdef0123456789abcdef01234567', dirty: false } }
    expect(installNote(machine({ install: { managed: true, current: dev, previous: { version: '0.3.0-beta.7', node: '24' } } }))).toBe(
      'Installed from this computer: Centralu 0.3.0-beta.7.local.2, a dev build of 0123456789 (0.3.0-beta.7 kept to roll back to)',
    )
    expect(installNote(machine({ install: { managed: true, current: { ...dev, source: { ...dev.source, dirty: true } }, previous: null } }))).toBe(
      'Installed from this computer: Centralu 0.3.0-beta.7.local.2, a dev build of 0123456789 with uncommitted changes',
    )
  })
})

describe('the start-at-boot switch', () => {
  it('is offered only where the machine said what it would start it with', () => {
    expect(autostartRow(machine({ autostart: null }))).toBeNull()
    expect(autostartRow(machine({ autostart: { on: false, how: null, linger: null } }))).toBeNull()
    expect(autostartRow(machine({ autostart: { on: false, how: 'systemd', linger: null } }))).toEqual({ label: 'Start Centralu when Box starts', on: false, note: null })
  })

  it('says where it falls short of boot: a user manager that only starts at login, and a Windows sign-in', () => {
    expect(autostartRow(machine({ autostart: { on: true, how: 'systemd', linger: true } }))!.note).toBeNull()
    expect(autostartRow(machine({ autostart: { on: true, how: 'systemd', linger: false } }))!.note).toBe(
      'Until an administrator there runs `sudo loginctl enable-linger $USER` for your account, it starts when you log in to Box, not at boot.',
    )
    expect(autostartRow(machine({ shell: 'powershell', autostart: { on: false, how: 'task', linger: null } }))).toEqual({ label: 'Start Centralu when you sign in to Box', on: false, note: null })
    expect(autostartRow(machine({ shell: 'wsl', autostart: { on: true, how: 'task', linger: null } }))!.note).toBe('Windows starts it at sign-in; with automatic sign-in, that is at boot.')
  })

  it('names the uninstall step that removes it', () => {
    expect(operationNote(machine({ operation: { kind: 'uninstall', step: 'autostart', target: null, at: 1 } }))).toBe('Removing Centralu: removing its start at boot…')
  })
})

describe('a machine whose host runs with administrator rights (#702)', () => {
  it('says so in one sentence with the way out, for Windows and elsewhere, and nothing when the host did not say', () => {
    expect(elevatedNote(machine({ name: 'Win', shell: 'powershell', elevated: true }))).toEqual({
      title: 'Agents on Win run with administrator rights: Windows gives an administrator who signs in over ssh a full, elevated token.',
      fix: 'To run them as an ordinary user, link Win through a standard account with its own ssh key.',
    })
    expect(elevatedNote(machine({ elevated: true }))?.title).toBe('Agents on Box run with administrator rights: its host runs as root.')
    expect(elevatedNote(machine({ elevated: false }))).toBeNull()
    expect(elevatedNote(machine({ elevated: null }))).toBeNull()
  })
})

describe('a machine whose host runs outside the Windows sign-in (#1224)', () => {
  it('says that Git there cannot use the credentials saved in Windows, with the way out, and nothing otherwise', () => {
    expect(logonNote(machine({ name: 'Win', shell: 'powershell', logon: 'network' }))).toEqual({
      title: 'Centralu runs on Win without your Windows sign-in, so Git there cannot use the credentials saved in Windows.',
      fix: 'Sign in on Win: Centralu moves into your sign-in once its agents are idle. A repository with an SSH remote works either way.',
    })
    expect(logonNote(machine({ logon: 'interactive' }))).toBeNull()
    expect(logonNote(machine({ logon: 'batch' }))).toBeNull()
    expect(logonNote(machine({ logon: null }))).toBeNull()
  })

  it('says it waits for the host’s work to end, or that it gave up, as the hand-over said (#1224)', () => {
    expect(logonNote(machine({ name: 'Win', logon: 'network', handover: { state: 'waiting', since: 1 } }))?.fix).toBe(
      'It moves into your sign-in on Win once its agents, terminals and commands there are idle. A repository with an SSH remote works either way.',
    )
    expect(logonNote(machine({ name: 'Win', logon: 'network', handover: { state: 'gave_up', since: 1 } }))?.fix).toBe(
      'It could not move into your sign-in on Win: its agents, terminals or commands stayed busy for 30 minutes. It tries again at your next sign-in there. A repository with an SSH remote works either way.',
    )
    expect(logonNote(machine({ logon: 'interactive', handover: { state: 'gave_up', since: 1 } }))).toBeNull()
  })
})

describe('a machine that is away, stopped or disconnected (#1143, #1341)', () => {
  it('does not promise that Centralu keeps trying: the person presses Connect', () => {
    const away = machine({ status: 'unreachable', error: null, autoReconnect: false })
    expect(machineProblem(away)).toEqual({ title: 'Box is away', fix: 'Auto reconnect is off: press Connect to try again' })
    expect(machineProblem({ ...away, error: 'ssh: connect to host box port 22: Operation timed out' })?.fix).toBe(
      'It may be asleep, off or on another network. Auto reconnect is off: press Connect to try again',
    )
  })

  it('keeps saying that Centralu keeps trying while the switch is on, and for a host that does not say', () => {
    expect(machineProblem(machine({ status: 'unreachable', error: null }))?.fix).toBe('Centralu keeps trying')
    const { autoReconnect: _, ...older } = machine({ status: 'unreachable', error: null })
    expect(machineProblem(older)?.fix).toBe('Centralu keeps trying')
  })

  it('says stopped, in the host’s words, with Start as the fix', () => {
    expect(MACHINE_STATUS_LABEL.stopped).toBe('stopped')
    expect(machineProblem(machine({ status: 'stopped', error: 'Centralu was stopped on Box by quitting Centralu there' }))).toEqual({
      title: 'Centralu was stopped on Box by quitting Centralu there',
      fix: 'Press Start to start it there',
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
    expect(operationNote({ operation: { kind: 'update', step: 'wait_open', target: '0.2.0', at: 1, count: 1 } })).toBe('Updating to 0.2.0: waiting for 1 open terminal or command there (Cancel, then Update, closes it)…')
    expect(operationNote({ operation: { kind: 'update', step: 'wait_open', target: '0.2.0', at: 1, count: 3 } })).toBe('Updating to 0.2.0: waiting for 3 open terminals or commands there (Cancel, then Update, closes them)…')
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
    expect(p).toEqual({ title: 'Box is not reachable: asleep, off or off the network', fix: null })
    expect(p?.title).not.toMatch(/ssh|timed out/i)
  })

  it('says to press Connect when Auto reconnect is off', () => {
    expect(machineProblem(machine({ status: 'away', error: 'x', autoReconnect: false }))?.fix).toBe('Auto reconnect is off: press Connect to try again')
  })

  it('still names a real failure by what it is', () => {
    expect(machineProblem(machine({ status: 'unreachable', error: 'ssh could not reach Box: me@box: Permission denied (publickey).' }))?.title).toMatch(/did not accept your ssh key/)
  })

  it('tells when it was last connected and when the next attempt is due, in minutes', () => {
    const now = 10_000_000
    const away = { status: 'away' as const }
    expect(awayNote({ ...away, lastConnectedAt: now - 39 * 60_000, nextAttemptAt: now + 3 * 60_000 - 1 }, now)).toEqual({ lastConnected: '39m ago', next: 'in 3 min' })
    expect(awayNote({ ...away, lastConnectedAt: now - 5 * 3_600_000, nextAttemptAt: now + 20_000 }, now)).toEqual({ lastConnected: '5h ago', next: 'in under a minute' })
    expect(awayNote({ ...away, lastConnectedAt: now - 3 * 86_400_000, nextAttemptAt: null }, now)).toEqual({ lastConnected: '3d ago', next: null })
    expect(awayNote({ ...away, lastConnectedAt: null, nextAttemptAt: now - 1 }, now)).toEqual({ lastConnected: null, next: null })
  })
})

describe("a machine's reach (R5)", () => {
  const now = 10_000_000
  const away = (reach?: MachineInfo['reach'], autoReconnect = true) => machine({ status: 'away', error: 'x', autoReconnect, lastConnectedAt: now - 60_000, nextAttemptAt: now + 60_000, ...(reach ? { reach } : {}) })

  it('is the fact the hub says, over the status', () => {
    expect(machineAway(machine({ status: 'connected', reach: { reachable: false } }))).toBe(true)
    expect(machineAway(machine({ status: 'connected', reach: { reachable: true } }))).toBe(false)
    expect(machineReach(machine({ status: 'away', reach: { reachable: false, attempt: 'an attempt to connect it is still under way' } }))).toEqual({ reachable: false, attempt: 'an attempt to connect it is still under way' })
  })

  it('offers Connect and says no next attempt only where nothing here connects it', () => {
    expect(machineProblem(away({ reachable: false, waitsForPerson: true }, false))?.fix).toBe('Auto reconnect is off: press Connect to try again')
    expect(awayNote(away({ reachable: false, waitsForPerson: true }, false), now).next).toBeNull()
    expect(machineProblem(away({ reachable: false, attempt: 'an attempt to connect it is still under way' }, false))?.fix).toBeNull()
    expect(awayNote(away({ reachable: false }), now).next).toBe('in under a minute')
  })

  it('is read from the status where an older hub says none', () => {
    expect(machineReach(machine({ status: 'connected' }))).toEqual({ reachable: true })
    expect(machineReach(away(undefined, false))).toEqual({ reachable: false, waitsForPerson: true })
    expect(machineProblem(away(undefined, false))?.fix).toBe('Auto reconnect is off: press Connect to try again')
    expect(machineReach(away())).toEqual({ reachable: false })
  })
})

describe("linked machines following this computer's version (#1508)", () => {
  it('says so in Settings only while automatic updates are on', () => {
    expect(followHubLead(true)).toBe(
      "While automatic updates are on, linked machines follow this computer's version: each one on an older release is updated once no session there is in a turn.",
    )
    expect(followHubLead(false)).toBeNull()
  })

  it('says why the update of its own did not go through, and whether it tries once more', () => {
    expect(followHubNote({ followHub: null })).toBeNull()
    expect(followHubNote({})).toBeNull()
    expect(followHubNote({ followHub: { version: '0.2.0', failed: 'The registry did not answer.', retryAt: 5 } })).toBe(
      'Updating it to 0.2.0 by itself did not go through: The registry did not answer. This computer tries once more in a few minutes.',
    )
    expect(followHubNote({ followHub: { version: '0.2.0', failed: 'Cancelled', retryAt: null } })).toBe(
      'Updating it to 0.2.0 by itself did not go through: Cancelled. This computer does not try again for this version; Update it here.',
    )
  })
})
