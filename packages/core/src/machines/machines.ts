import { releaseOf, versionHold, turnsRunning, type HostActivity, type MachineInfo, type MachineReach, type MachineStatus, type StoppingChange } from '@cc/protocol/client'

type Placed = { machine?: string | null; unreachable?: boolean }

type Reached = Pick<MachineInfo, 'status'> & Partial<Pick<MachineInfo, 'reach' | 'autoReconnect'>>

export function machineReach(m: Reached): MachineReach {
  if (m.reach) return m.reach
  return m.status === 'connected' ? { reachable: true } : { reachable: false, ...(m.autoReconnect === false ? { waitsForPerson: true as const } : {}) }
}

const waitsForPerson = (m: Reached): boolean => {
  const r = machineReach(m)
  return !r.reachable && r.waitsForPerson === true
}

export function machineAway(machine: Reached | undefined): boolean {
  return machine !== undefined && !machineReach(machine).reachable
}

export function isAway(row: Placed | undefined, machines: Readonly<Record<string, MachineInfo>>): boolean {
  return !!row?.machine && machineAway(machines[row.machine])
}

export function isMirrored(row: Placed | undefined, machines: Readonly<Record<string, MachineInfo>>): boolean {
  return row?.unreachable === true && isAway(row, machines)
}

export const MACHINE_STATUS_LABEL: Record<MachineStatus, string> = {
  connected: 'connected',
  connecting: 'connecting',
  unreachable: 'away',
  away: 'away',
  not_running: 'not running',
  versions_differ: 'version mismatch',
  refused: 'refused',
  starting: 'starting',
  updating: 'updating',
  disconnected: 'disconnected',
  stopped: 'stopped',
}

export type MachineProblem = {
  title: string
  fix: string | null
}

export function machineProblem(m: Pick<MachineInfo, 'status' | 'error' | 'name' | 'sshTarget'> & Partial<Pick<MachineInfo, 'shell' | 'autoReconnect' | 'reach'>>): MachineProblem | null {
  if (m.status === 'connected' || m.status === 'disconnected') return null
  const e = m.error ?? ''
  if ((m.status === 'connecting' || m.status === 'starting') && !e) return null
  if (m.status === 'versions_differ') return { title: e || `${m.name} runs another version of Centralu`, fix: null }
  if (m.status === 'away') return { title: `${m.name} is not reachable: asleep, off or off the network`, fix: waitsForPerson(m) ? tries(m) : null }
  if (m.status === 'stopped') return { title: e || `Centralu is stopped on ${m.name}`, fix: 'Press Start to start it there' }
  if (m.status === 'not_running') {
    return {
      title: e || `Centralu is installed on ${m.name}, but it is not serving`,
      fix: `Run \`${shims(m).centralu} serve --detach\` on ${m.name} (it keeps running after you log out), then reconnect`,
    }
  }
  if (/not installed on/i.test(e)) {
    return { title: `Centralu is not installed on ${m.name}`, fix: `Install it there with \`${shims(m).npm} i -g centralu\`, then run \`${shims(m).centralu} serve\` once` }
  }
  if (/Permission denied/i.test(e)) {
    return {
      title: `${m.name} did not accept your ssh key`,
      fix: `Your key is probably not loaded: run \`ssh-add\` in a terminal (or add the key to ~/.ssh/config), then reconnect`,
    }
  }
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(e)) {
    return {
      title: `${m.name}'s host key changed since you last connected`,
      fix: `If you expected that, remove the old key with \`ssh-keygen -R <host>\`, then run \`ssh ${m.sshTarget}\` once in a terminal`,
    }
  }
  if (/Host key verification failed|host key for .* is not known|No .*host key is known/i.test(e)) {
    return {
      title: `This computer does not know ${m.name}'s host key yet`,
      fix: `Run \`ssh ${m.sshTarget}\` once in a terminal and answer yes, then reconnect`,
    }
  }
  if (/Could not resolve hostname|Name or service not known|nodename nor servname/i.test(e)) {
    return { title: `The name ${m.sshTarget} does not resolve to a machine`, fix: 'Check the ssh target: a host alias from ~/.ssh/config, or user@host' }
  }
  if (/Connection refused/i.test(e)) {
    return { title: `${m.name} refused the ssh connection`, fix: 'Its ssh server may be off: turn on Remote Login (macOS) or the OpenSSH server there' }
  }
  if (/timed out|No route to host|Network is unreachable|Host is down/i.test(e)) {
    return { title: `${m.name} does not answer`, fix: `It may be asleep, off or on another network. ${tries(m)}` }
  }
  if (m.status === 'refused') return { title: e || `${m.name} refused the link`, fix: `Restart \`${shims(m).centralu} serve\` there, then reconnect` }
  return e ? { title: e, fix: null } : { title: `${m.name} is away`, fix: tries(m) }
}

function tries(m: Partial<Pick<MachineInfo, 'autoReconnect'>>): string {
  return m.autoReconnect === false ? 'Auto reconnect is off: press Connect to try again' : 'Centralu keeps trying'
}

export function formatAgo(when: number, now: number): string {
  const min = Math.floor((now - when) / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min}m ago`
  const hour = Math.floor(min / 60)
  if (hour < 24) return `${hour}h ago`
  const day = Math.floor(hour / 24)
  return day < 30 ? `${day}d ago` : `${Math.floor(day / 30)}mo ago`
}

export function awayNote(m: Reached & Pick<MachineInfo, 'lastConnectedAt' | 'nextAttemptAt'>, now: number): { lastConnected: string | null; next: string | null } {
  const inMin = (ms: number) => {
    const min = Math.ceil(ms / 60_000)
    return min <= 1 ? 'in under a minute' : `in ${min} min`
  }
  return {
    lastConnected: m.lastConnectedAt ? formatAgo(m.lastConnectedAt, now) : null,
    next: m.nextAttemptAt && m.nextAttemptAt > now && !waitsForPerson(m) ? inMin(m.nextAttemptAt - now) : null,
  }
}

export function hostStartNote(m: Pick<MachineInfo, 'hostStarted' | 'status'>): string | null {
  const s = m.hostStarted
  if (!s) return null
  if (s.how === 'detached') return `This computer started Centralu there. It keeps running when this computer disconnects.${s.note ? ` ${s.note}` : ''}`
  return `Centralu runs there only while this computer is linked, and stops with the link.${s.note ? ` ${s.note}` : ''}`
}

export function elevatedNote(m: Pick<MachineInfo, 'elevated' | 'name' | 'shell'>): { title: string; fix: string } | null {
  if (m.elevated !== true) return null
  const windows = m.shell === 'powershell' || m.shell === 'wsl'
  return {
    title: `Agents on ${m.name} run with administrator rights: ${windows ? 'Windows gives an administrator who signs in over ssh a full, elevated token' : 'its host runs as root'}.`,
    fix: `To run them as an ordinary user, link ${m.name} through a standard account with its own ssh key.`,
  }
}

export function logonNote(m: Pick<MachineInfo, 'logon' | 'name'> & Partial<Pick<MachineInfo, 'handover'>>): { title: string; fix: string } | null {
  if (m.logon !== 'network') return null
  const title = `Centralu runs on ${m.name} without your Windows sign-in, so Git there cannot use the credentials saved in Windows.`
  const ssh = 'A repository with an SSH remote works either way.'
  if (m.handover?.state === 'waiting') return { title, fix: `It moves into your sign-in on ${m.name} once its agents, terminals and commands there are idle. ${ssh}` }
  if (m.handover?.state === 'gave_up') {
    return { title, fix: `It could not move into your sign-in on ${m.name}: its agents, terminals or commands stayed busy for 30 minutes. It tries again at your next sign-in there. ${ssh}` }
  }
  return { title, fix: `Sign in on ${m.name}: Centralu moves into your sign-in once its agents are idle. ${ssh}` }
}

export type VersionPrompt = {
  older: 'hub' | 'remote' | null
  target: string | null
  remoteCommand: string | null
  updateHere: boolean
  text: string
  centralu: string
}

export function versionPrompt(m: Pick<MachineInfo, 'name' | 'status' | 'versions'> & Partial<Pick<MachineInfo, 'command' | 'shell'>>): VersionPrompt | null {
  const v = m.versions
  if (!v) return null
  if (m.status !== 'versions_differ' && !(m.status === 'connected' && v.compatible && v.older)) return null
  const hub = v.hub.version
  const hubRelease = releaseOf(hub)
  const remote = v.remote.version
  const target = v.older === 'hub' ? remote : v.older === 'remote' ? hubRelease : null
  const remoteCommand = v.older === 'remote' ? `${shims(m).npm} i -g centralu@${hubRelease}` : null
  const updateHere = v.older === 'remote' && !v.hub.dev && !m.command
  const old = v.compatible ? null : versionHold(v)
  let text: string
  if (old?.minimum) {
    const [behind, runs, other] = old.side === 'hub' ? ['This computer', hub, m.name] : [m.name, remote, 'this computer']
    text = `${behind} runs Centralu ${runs}, older than ${old.minimum}, the oldest ${other} works with. They cannot connect until ${other === m.name ? 'this computer' : m.name} is updated.`
  } else if (old) {
    text = `${m.name} runs Centralu ${remote} (protocol ${v.remote.protocolVersion}) and this computer runs ${hub} (protocol ${v.hub.protocolVersion}). They cannot talk to each other until ${old.side === 'hub' ? 'this computer' : m.name} is updated.`
  } else if (v.older === 'hub') {
    text = `${m.name} runs Centralu ${remote}, newer than this computer's ${hub}. Update this computer, or keep it as it is.`
  } else {
    text = `${m.name} runs Centralu ${remote}, older than this computer's ${hub}${hubRelease === hub ? '' : ` (a local build; ${hubRelease} is what gets installed there)`}. Update it${updateHere ? '' : ' there'}, or keep it as it is.`
  }
  return { older: v.older, target, remoteCommand, updateHere, text, centralu: shims(m).centralu }
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

const STOPPING: Record<StoppingChange, { doing: string; waits: string; next: string | null }> = {
  update: { doing: 'Updating', waits: 'Update installs beside Centralu there and waits', next: 'the new version' },
  rollback: { doing: 'Rolling back', waits: 'Roll back waits', next: 'the older version' },
  uninstall: { doing: 'Uninstalling', waits: 'Uninstall waits', next: null },
}

export function changeStops(change: StoppingChange, name: string, activity: HostActivity | null | undefined): string {
  const { doing, next } = STOPPING[change]
  const stops = `${doing} stops Centralu on ${name}${next ? ' while it switches' : ''}`
  const after = next ? `Sessions resume on ${next}, and Centralu continues each turn it cut off.` : 'A turn in progress is lost.'
  if (!activity) return `${stops}: any agent working there stops, and so do its terminals and running commands. ${after}`
  const parts = [
    activity.working ? count(activity.working, 'working session', 'working sessions') : null,
    activity.approvals ? count(activity.approvals, 'session waiting on an approval', 'sessions waiting on an approval') : null,
    activity.questions ? count(activity.questions, 'session asking a question', 'sessions asking a question') : null,
    activity.background ? count(activity.background, 'session running background work', 'sessions running background work') : null,
    activity.terminals ? count(activity.terminals, 'terminal', 'terminals') : null,
    activity.commandRuns ? count(activity.commandRuns, 'running command', 'running commands') : null,
  ].filter((x): x is string => x !== null)
  if (parts.length === 0) return `Nothing is running on ${name}. ${doing} stops Centralu there${next ? ` and starts ${next}` : ''}.`
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
  return `${stops}, and with it ${list}. ${after}`
}

export function changeWaits(change: StoppingChange, name: string, activity: HostActivity | null | undefined): string | null {
  const n = turnsRunning(activity)
  if (!activity || n === 0) return null
  const { waits, next } = STOPPING[change]
  const them = n === 1 ? 'it is' : 'they are'
  const after = next ? ` while it switches: its terminals and running commands end with it, and sessions resume on ${next}.` : ': its terminals and running commands end with it.'
  return `${count(n, 'session', 'sessions')} on ${name} ${n === 1 ? 'is' : 'are'} in a turn. ${waits} until ${them} done; nothing is stopped before that. Then it stops Centralu there${after}`
}

const STEP_TEXT: Record<string, string> = {
  preflight: 'checking the machine',
  registry: 'checking the packages',
  node: 'installing Node',
  centralu: 'installing Centralu',
  wait_idle: 'waiting for its sessions to finish',
  wait_open: 'waiting for its open terminals and commands',
  wait_unread: 'waiting: it cannot read what runs there now',
  stop: 'stopping Centralu there',
  switch: 'switching versions',
  start: 'starting Centralu there',
  check: 'waiting for it to answer',
  prune: 'removing old versions',
  roll_back: 'did not answer; putting the old version back',
  autostart: 'removing its start at boot',
  remove: 'removing it',
}

const AUTOSTART_TEXT: Record<string, string> = {
  on: 'Turning on its start at boot…',
  off: 'Turning off its start at boot…',
  status: 'Asking whether it starts at boot…',
}

export function operationNote(m: Pick<MachineInfo, 'operation'>): string | null {
  const o = m.operation
  if (!o) return null
  if (o.kind === 'autostart') return AUTOSTART_TEXT[o.step] ?? `Changing its start at boot: ${o.step}…`
  const what =
    o.kind === 'install'
      ? `Installing Centralu${o.target ? ` ${o.target}` : ''}`
      : o.kind === 'update'
        ? `Updating to ${o.target ?? 'this computer’s version'}`
        : o.kind === 'rollback'
          ? `Rolling back to ${o.target ?? 'the earlier version'}`
          : 'Removing Centralu'
  if (o.step === 'wait_idle' && o.count !== undefined) return `${what}: waiting for ${count(o.count, 'session', 'sessions')} in a turn…`
  if (o.step === 'wait_open' && o.count !== undefined) return `${what}: waiting for ${o.count === 1 ? '1 open terminal or command there (Cancel, then Update, closes it)' : `${o.count} open terminals or commands there (Cancel, then Update, closes them)`}…`
  return `${what}: ${STEP_TEXT[o.step] ?? o.step}…`
}

export function followHubLead(autoApply: boolean): string | null {
  return autoApply
    ? "While automatic updates are on, linked machines follow this computer's version: each one on an older release is updated once no session there is in a turn."
    : null
}

export function followHubNote(m: Pick<MachineInfo, 'followHub'>): string | null {
  const f = m.followHub
  if (!f) return null
  const next = f.retryAt !== null ? 'This computer tries once more in a few minutes.' : 'This computer does not try again for this version; Update it here.'
  return `Updating it to ${f.version} by itself did not go through: ${f.failed.replace(/[.\s]+$/, '')}. ${next}`
}

function shims(m: Partial<Pick<MachineInfo, 'shell'>>): { npm: string; centralu: string } {
  return m.shell === 'powershell' ? { npm: 'npm.cmd', centralu: 'centralu.cmd' } : { npm: 'npm', centralu: 'centralu' }
}

export function installNote(m: Pick<MachineInfo, 'install' | 'rollbackRefused'>): string | null {
  const i = m.install
  if (!i?.current) return null
  const dev = i.current.source?.kind === 'dev' ? `, a dev build of ${i.current.source.commit.slice(0, 10)}${i.current.source.dirty ? ' with uncommitted changes' : ''}` : ''
  return `Installed from this computer: Centralu ${i.current.version}${dev}${i.previous && !m.rollbackRefused ? ` (${i.previous.version} kept to roll back to)` : ''}`
}

export type AutostartRow = { label: string; on: boolean; note: string | null }

export function autostartRow(m: Pick<MachineInfo, 'autostart' | 'name'>): AutostartRow | null {
  const a = m.autostart
  if (!a?.how) return null
  if (a.how === 'systemd') {
    return {
      label: `Start Centralu when ${m.name} starts`,
      on: a.on,
      note:
        a.on && a.linger === false
          ? `Until an administrator there runs \`sudo loginctl enable-linger $USER\` for your account, it starts when you log in to ${m.name}, not at boot.`
          : null,
    }
  }
  return {
    label: `Start Centralu when you sign in to ${m.name}`,
    on: a.on,
    note: a.on ? 'Windows starts it at sign-in; with automatic sign-in, that is at boot.' : null,
  }
}
