import { releaseOf, versionHold, turnsRunning, type HostActivity, type MachineInfo, type MachineStatus, type StoppingChange } from '@cc/protocol/client'
import type { NamedMark, Why } from './machine-marks.js'

type Placed = { machine?: string | null; unreachable?: boolean }

type Reached = Pick<MachineInfo, 'reach'>

const waitsForPerson = ({ reach }: Reached): boolean => !reach.reachable && reach.waitsForPerson === true

export function machineAway(machine: Reached | undefined): boolean {
  return machine !== undefined && !machine.reach.reachable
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

export type ExplainedLine = { text: string; why: Why | null }

export type MachineProblem = {
  title: string
  fix: string | null
  more?: string
}

export function machineProblem(m: Pick<MachineInfo, 'status' | 'error' | 'name' | 'sshTarget' | 'reach'> & Partial<Pick<MachineInfo, 'shell' | 'autoReconnect'>>): MachineProblem | null {
  if (m.status === 'connected' || m.status === 'disconnected') return null
  const e = m.error ?? ''
  if ((m.status === 'connecting' || m.status === 'starting') && !e) return null
  if (m.status === 'versions_differ') return { title: e || `${m.name} runs another version of Centralu`, fix: null }
  if (m.status === 'away') return { title: `${m.name} is asleep, off or off the network`, fix: waitsForPerson(m) ? tries(m) : null }
  if (m.status === 'stopped') return { title: `Centralu is stopped on ${m.name}`, fix: 'Press Start to start it there', ...(e ? { more: sentence(e) } : {}) }
  if (m.status === 'not_running') {
    return {
      title: `Centralu on ${m.name} is not running`,
      fix: `Run \`${shims(m).centralu} serve --detach\` there, then reconnect`,
      more: `${sentence(e || `Centralu is installed on ${m.name}`)} Started with that command, it keeps running after you log out.`,
    }
  }
  if (/not installed on/i.test(e)) {
    return { title: `Centralu is not installed on ${m.name}`, fix: `Install it there with \`${shims(m).npm} i -g centralu\`, then run \`${shims(m).centralu} serve\` once` }
  }
  if (/Permission denied/i.test(e)) {
    return {
      title: `${m.name} did not accept your ssh key`,
      fix: 'Run `ssh-add` in a terminal, then reconnect',
      more: 'Your key is probably not loaded. You can also add it to ~/.ssh/config.',
    }
  }
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(e)) {
    return {
      title: `${m.name}'s host key changed`,
      fix: `If you expected that, run \`ssh-keygen -R <host>\`, then \`ssh ${m.sshTarget}\` once`,
      more: 'It is not the key of your last connection. The first command removes that one, the second asks you about the new one.',
    }
  }
  if (/Host key verification failed|host key for .* is not known|No .*host key is known/i.test(e)) {
    return {
      title: `${m.name}'s host key is not known here yet`,
      fix: `Run \`ssh ${m.sshTarget}\` in a terminal and answer yes, then reconnect`,
    }
  }
  if (/Could not resolve hostname|Name or service not known|nodename nor servname/i.test(e)) {
    return { title: `The name ${m.sshTarget} does not resolve to a machine`, fix: 'Check the ssh target: a host alias from ~/.ssh/config, or user@host' }
  }
  if (/Connection refused/i.test(e)) {
    return { title: `${m.name} refused the ssh connection`, fix: 'Turn on its ssh server', more: 'On macOS that is Remote Login, elsewhere the OpenSSH server.' }
  }
  if (/timed out|No route to host|Network is unreachable|Host is down/i.test(e)) {
    return { title: `${m.name} does not answer`, fix: tries(m), more: 'It may be asleep, off or on another network.' }
  }
  if (m.status === 'refused') return { title: `${m.name} refused the link`, fix: tries(m), ...(e ? { more: sentence(e) } : {}) }
  return e ? { title: e, fix: null } : { title: `${m.name} is away`, fix: tries(m) }
}

function tries(m: Reached & Partial<Pick<MachineInfo, 'autoReconnect'>>): string {
  if (!waitsForPerson(m)) return 'Centralu keeps trying'
  return m.autoReconnect === false ? 'Auto reconnect is off: press Reconnect' : 'Press Reconnect'
}

const sentence = (said: string): string => `${said.replace(/[.\s]+$/, '')}.`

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

export type VersionPrompt = {
  older: 'hub' | 'remote' | null
  target: string | null
  remoteCommand: string | null
  updateHere: boolean
  text: string
  why: Why | null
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
  const behind = old?.side === 'hub' ? 'this computer' : m.name
  const runs = old?.side === 'hub' ? hub : remote
  let line: ExplainedLine
  if (old?.minimum) {
    line = {
      text: `Update ${behind} to connect: it runs Centralu ${runs}, older than ${old.minimum}`,
      why: { title: `${old.minimum} is the oldest version ${old.side === 'hub' ? m.name : 'this computer'} works with.`, more: null },
    }
  } else if (old) {
    line = {
      text: `Update ${behind} to connect: it runs Centralu ${runs}, ${old.side === 'hub' ? m.name : 'this computer'} runs ${old.side === 'hub' ? remote : hub}`,
      why: { title: `The two cannot talk to each other: protocol ${v.remote.protocolVersion} there, ${v.hub.protocolVersion} here.`, more: null },
    }
  } else {
    line = {
      text: `${m.name} runs Centralu ${remote}, ${v.older === 'hub' ? 'newer' : 'older'} than this computer's ${hub}. Updating is optional.`,
      why: v.older === 'remote' && hubRelease !== hub ? { title: `This computer runs a local build; ${hubRelease} is what gets installed there.`, more: null } : null,
    }
  }
  return { older: v.older, target, remoteCommand, updateHere, ...line, centralu: shims(m).centralu }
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
  if (o.step === 'wait_open' && o.count !== undefined) return `${what}: waiting for ${count(o.count, 'open terminal or command', 'open terminals or commands')} there…`
  return `${what}: ${STEP_TEXT[o.step] ?? o.step}…`
}

export function followHubLead(autoApply: boolean): { text: string; more: string } | null {
  return autoApply
    ? {
        text: "Automatic updates keep linked machines on this computer's version.",
        more: 'Each one on an older release is updated once no session there is in a turn.',
      }
    : null
}

export function followHubNote(m: Pick<MachineInfo, 'followHub'>): ExplainedLine | null {
  const f = m.followHub
  if (!f) return null
  const again = f.retryAt !== null
  return {
    text: `The automatic update to ${f.version} failed: ${again ? 'one more try in a few minutes' : 'update it here'}`,
    why: { title: sentence(f.failed), more: again ? null : 'This computer does not try again for this version.' },
  }
}

function shims(m: Partial<Pick<MachineInfo, 'shell'>>): { npm: string; centralu: string } {
  return m.shell === 'powershell' ? { npm: 'npm.cmd', centralu: 'centralu.cmd' } : { npm: 'npm', centralu: 'centralu' }
}

export function installNote(m: Pick<MachineInfo, 'install'>): { text: string; dev: NamedMark | null } | null {
  const i = m.install
  if (!i?.current) return null
  const source = i.current.source
  return {
    text: `Centralu ${i.current.version}`,
    dev: source?.kind === 'dev' ? { label: 'Dev build', quiet: true, title: `Built from commit ${source.commit.slice(0, 10)}${source.dirty ? ', with uncommitted changes' : ''}.`, more: null } : null,
  }
}

export type AutostartRow = { label: string; on: boolean; note: string | null; why: Why | null }

export function autostartRow(m: Pick<MachineInfo, 'autostart' | 'name'>): AutostartRow | null {
  const a = m.autostart
  if (!a?.how) return null
  if (a.how === 'systemd') {
    const atLogin = a.on && a.linger === false
    return {
      label: `Start Centralu when ${m.name} starts`,
      on: a.on,
      note: atLogin ? 'Starts at login, not at boot, until `sudo loginctl enable-linger $USER` is run' : null,
      why: atLogin ? { title: `An administrator of ${m.name} runs it for your account.`, more: null } : null,
    }
  }
  return {
    label: `Start Centralu when you sign in to ${m.name}`,
    on: a.on,
    note: a.on ? 'Windows starts it at sign-in; with automatic sign-in, that is at boot' : null,
    why: null,
  }
}
