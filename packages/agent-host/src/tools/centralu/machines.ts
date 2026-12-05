import { z } from 'zod'
import type { MachineInfo } from '@cc/protocol'
import type { MachineFailure } from '../../links/machine-refusals.js'
import { osOf, type MachineRequest, type MachineTexts } from '../../sessions/machine-flow.js'
import { cardWithdrawn, plainQuoted } from '../../tool-answers.js'
import { trimmed, trustedJsonText } from '../../json-value.js'
import { clock, durationText } from '../../timing.js'
import type { ToolContext } from '../context.js'
import { answered, command } from './command.js'
import { NO_MACHINE_LINKED, noMachineCalled } from './words.js'

/*
 * The linked machines, as the Machines screen manages them (#1219). A change to a machine or to this computer's reach
 * waits for the person's card; reconnecting and Auto reconnect do not, except that starting Centralu where it is stopped
 * does (#1143), and so does undoing what the person chose (#1341): reconnecting a machine they disconnected or turned
 * Auto reconnect off for, and turning Auto reconnect back on. `MACHINE_TEXTS` words each answer, with the machine as it is after.
 */

const MACHINE = z.string().describe('The machine, by the name list_machines gives.')

const flow = (req: MachineRequest, ctx: ToolContext) => answered(ctx.ops.machine?.(req, ctx.signal), 'This session cannot change linked machines.')

export const MACHINES = [
  command('machines', {
    name: 'list_machines',
    about: 'Lists the linked machines: name, status, OS and shell, and whether each reconnects by itself (Auto reconnect).',
    args: z.object({}),
    run: (_a, ctx) => {
      const machines = ctx.ops.listMachines?.() ?? []
      if (!machines.length) return { text: `${NO_MACHINE_LINKED}. The person links one in Settings, Machines.` }
      return { text: `${machines.map(machineLine).join('\n')}\nPass a machine's name as machine to create_project or add_project.` }
    },
  }),
  command('machines', {
    name: 'add_machine',
    about:
      'Links another computer this one reaches over ssh. It is probed first (one ssh, nothing changed there); the person approves a card ' +
      'naming the target, what runs there and what linking does. Nothing is installed.',
    asks: (a) => `to link ${trustedJsonText(a.sshTarget)}`,
    args: z.object({
      sshTarget: z.string().describe("A host alias from this computer's ~/.ssh/config, or user@host."),
      name: z.string().optional().describe('What to call it; the host name if omitted.'),
      wslDistro: z.string().optional().describe('On a Windows machine, a WSL distro to link instead of Windows itself.'),
    }),
    run: ({ sshTarget, name, wslDistro }, ctx) =>
      flow({ action: 'add', sshTarget, ...(trimmed(name) ? { name: trimmed(name) } : {}), ...(trimmed(wslDistro) ? { wslDistro: trimmed(wslDistro) } : {}) }, ctx),
  }),
  command('machines', {
    name: 'install_machine',
    about: "Installs this computer's Centralu version on a linked machine, or updates it (stopping and restarting the Centralu there). The person approves a card first.",
    asks: (a) => `to ${a.action ?? 'install'} Centralu on ${trustedJsonText(a.machine)}`,
    args: z.object({ machine: MACHINE, action: z.enum(['install', 'update']).optional().describe('install (the default) or update.') }),
    run: ({ machine, action }, ctx) => flow({ action: action ?? 'install', machine }, ctx),
  }),
  command('machines', {
    name: 'remove_machine',
    about: "Unlinks a machine after the person's card: its sessions and projects leave this computer's lists. Nothing on the machine changes.",
    asks: (a) => `to unlink ${trustedJsonText(a.machine)}`,
    args: z.object({ machine: MACHINE }),
    run: ({ machine }, ctx) => flow({ action: 'remove', machine }, ctx),
  }),
  command('machines', {
    name: 'reconnect_machine',
    about:
      'Tries the link to a machine again now. No card for a machine that is away on its own with Auto reconnect on. The person approves a card to start Centralu on a machine where it is stopped, and to connect a machine they disconnected or turned Auto reconnect off for.',
    asks: (a) => `to reconnect ${trustedJsonText(a.machine)}`,
    args: z.object({ machine: MACHINE }),
    run: ({ machine }, ctx) => flow({ action: 'reconnect', machine }, ctx),
  }),
  command('machines', {
    name: 'set_machine_auto_reconnect',
    about:
      "Turns a machine's Auto reconnect on or off. On: this computer connects when it starts and again after every drop. Off: it tries once at start, then only when the person presses Connect; nothing here connects it for you. Turning it off needs no card; turning it back on does, since the person turned it off.",
    asks: (a) => `to turn Auto reconnect ${a.on ? 'on' : 'off'} for ${trustedJsonText(a.machine)}`,
    args: z.object({ machine: MACHINE, on: z.boolean() }),
    run: ({ machine, on }, ctx) => flow({ action: 'auto_reconnect', machine, on }, ctx),
  }),
  command('machines', {
    name: 'set_machine_autostart',
    about: 'Turns on or off a machine starting Centralu when it boots. The person approves a card first.',
    asks: (a) => `to turn ${a.on ? 'on' : 'off'} starting Centralu with ${trustedJsonText(a.machine)}`,
    args: z.object({ machine: MACHINE, on: z.boolean() }),
    run: ({ machine, on }, ctx) => flow({ action: 'autostart', machine, on }, ctx),
  }),
  command('machines', {
    name: 'disconnect_machine',
    about: 'Closes the link to a machine and tries none until the person connects it again. Acts at once; the machine and its sessions stay listed.',
    args: z.object({ machine: MACHINE }),
    run: ({ machine }, ctx) => flow({ action: 'disconnect', machine }, ctx),
  }),
  command('machines', {
    name: 'rollback_machine',
    about: 'Puts the machine back on the Centralu version installed there before the last update, one step. The person approves a card first.',
    asks: (a) => `to roll ${trustedJsonText(a.machine)} back to its previous Centralu`,
    args: z.object({ machine: MACHINE }),
    run: ({ machine }, ctx) => flow({ action: 'rollback', machine }, ctx),
  }),
  command('machines', {
    name: 'uninstall_machine',
    about: 'Stops Centralu on a machine and removes what this computer installed there; its data stays and it stays linked. The person approves a card first.',
    asks: (a) => `to uninstall Centralu from ${trustedJsonText(a.machine)}`,
    args: z.object({ machine: MACHINE }),
    run: ({ machine }, ctx) => flow({ action: 'uninstall', machine }, ctx),
  }),
  command('machines', {
    name: 'machine_activity',
    about: 'Says what an update or a restart would stop on a machine: sessions working, approvals waiting, background work, terminals. Reads only.',
    args: z.object({ machine: MACHINE }),
    run: ({ machine }, ctx) => flow({ action: 'activity', machine }, ctx),
  }),
  command('machines', {
    name: 'list_ssh_hosts',
    about: "Lists the hosts of this computer's ssh config, with the machines already linked through each; add_machine takes an alias. Reads only.",
    args: z.object({}),
    run: (_a, ctx) => flow({ action: 'ssh_hosts' }, ctx),
  }),
]

/** A linked machine's status in words (#1220); a status this build does not name reads as itself */
const MACHINE_STATUS: Record<string, string> = {
  connected: 'connected',
  connecting: 'connecting',
  starting: 'connecting (starting Centralu there)',
  updating: 'updating Centralu there',
  unreachable: 'unreachable',
  away: 'away (asleep, off or off the network)',
  disconnected: 'disconnected',
  not_running: 'unreachable (Centralu is not running there)',
  versions_differ: 'not connected (waiting for the person to align versions)',
  refused: 'not connected (it refused the link)',
  stopped: 'not connected (Centralu is stopped there; reconnecting starts it, with a card)',
}

/**
 * One linked machine for list_machines (#1220) and every machine command's answer (#1219): its name as the person
 * gave it (quoted, since it is theirs), status, OS and shell, and whether it reconnects by itself (#1341).
 */
export function machineLine(m: MachineInfo): string {
  const connect = m.autoReconnect ? 'auto reconnect on' : 'auto reconnect off (only the person connects it again)'
  return `- ${trustedJsonText(m.name)} [${m.id}]: ${MACHINE_STATUS[m.status] ?? m.status}; ${osOf(m)}; ${connect}`
}

/** A machine's name as one quoted line: it is the person's text */
const nm = (m: { name: string }) => plainQuoted(m.name)
/** A version a machine reported, as one quoted line: it is the machine's own text */
const shownVersion = (version: string): string => plainQuoted(version, 80)

/** A machine's own why, as one quoted line: it is that machine's text */
const quotedWhy = (cause: string) => plainQuoted(cause, 600)
/** What a command there said when it gave no answer: its last line, else its exit code */
const theirs = (cause: string | null, exit: number | null) => (cause ? `: ${quotedWhy(cause)}` : exit ? ` (exit ${exit})` : '')

const AUTOSTART_FAILED = {
  on: 'could not be set to start at boot',
  off: 'could not stop starting at boot',
  remove: 'could not remove its start at boot',
  status: 'could not say whether it starts at boot',
} as const

/** How an update's switch there that did not go through ended */
function switchWhy(it: string, f: Extract<MachineFailure, { reason: 'switch_failed' }>): string {
  const to = `Centralu ${shownVersion(f.to)}`
  const back = f.back ? `Centralu ${shownVersion(f.back)}` : 'the Centralu that was there'
  const log = f.log ? ` The end of its host.log: ${quotedWhy(f.log)}.` : ''
  switch (f.how) {
    case 'interrupted':
      return `The update of ${it} to ${to} was interrupted; it runs ${back} again.`
    case 'interrupted_before':
      return `The update of ${it} to ${to} was interrupted before the switch; nothing was switched.`
    case 'kept':
      return `The update of ${it} to ${to} was interrupted; ${f.kept ? `Centralu ${shownVersion(f.kept)}` : 'another version'} was started there meanwhile and runs.`
    case 'did_not_start':
      return `${to} did not start on ${it}${f.cause ? ` (${quotedWhy(f.cause)})` : ''}; ${f.backRuns ? `it runs ${back} again` : `${back} is back in place`}.${f.storeRestored ? ' Its store is as it was before the dev build first opened it.' : ''}${log}`
    case 'put_back_failed':
      return `${to} did not start on ${it}${f.cause ? ` (${quotedWhy(f.cause)})` : ''}, and putting back ${back} failed too${f.putBackCause ? `: ${quotedWhy(f.putBackCause)}` : ''}${f.stopFailed ? ` (after Centralu there could not be stopped: ${quotedWhy(f.stopFailed)})` : ''}.${log}`
    case 'store_not_copied':
      return `The store on ${it} could not be copied before the dev build first opened it${f.cause ? ` (${quotedWhy(f.cause)})` : ''}; the release runs again and nothing was switched.`
  }
}

/** Why a machine command was not done or did not finish, from its fact (links/machine-refusals.ts) */
export function machineWhy(m: MachineInfo | null, why: MachineFailure): string {
  const it = m ? nm(m) : 'the machine'
  switch (why.reason) {
    case 'busy':
      return `${it} is busy with ${why.with}; try again once that is done.`
    case 'downgrade':
      return `${it} runs Centralu ${shownVersion(why.running)}, newer than ${shownVersion(why.would)}, the version this computer would install, so it was not updated: that would be a downgrade.`
    case 'activity_unknown':
      return `This computer cannot tell what runs on ${it}, so it updated nothing there by itself and stopped no session. The person can update it from Settings, Machines.`
    case 'no_previous':
      return `There is no earlier version installed on ${it} to go back to; an update puts the one it replaces there.`
    case 'crosses_mail_switch':
      return `${it} cannot go back to Centralu ${shownVersion(why.to)}: since ${shownVersion(why.from)} its mail is kept in a form ${shownVersion(why.to)} cannot read, so mail waiting there would never arrive. Update it instead.`
    case 'nothing_installed':
      return `Nothing this computer installed is on ${it}, so there is nothing to uninstall.`
    case 'no_shell':
      return `This computer has no shell on ${it} (it is linked by a command of its own), so nothing was changed there.`
    case 'cannot_install':
      return `This computer cannot install on ${it}.`
    case 'dev_build':
      return `This computer runs a development build, which is not published, so it installs nothing on ${it}. The person can install the latest release there: ${why.install}.`
    case 'own_command':
      return `${it} runs a command of its own in place of centralu, so this computer does not install, update or remove Centralu there. The person can clear that command in Settings, Machines.`
    case 'update_cancelled':
      return `The person cancelled the update of ${it} while it waited for the sessions there to finish; nothing was switched.`
    case 'update_ended':
      return `The update of ${it} ended while it waited for the sessions there to finish (the machine was removed, or Centralu here stopped); nothing was switched.`
    case 'switch_running':
      return `An update of ${it} started from ${why.by ?? 'another computer'} at ${clock(why.startedAt)} is still running there, so this one did not start; try again once it ends.`
    case 'no_switch':
      return `Neither Centralu version this would switch between on ${it} can switch itself over, so nothing was switched. Instead: install_machine(action: "update") to a newer version first.`
    case 'no_answer':
      return `${it} did not answer within ${durationText(why.within)}; nothing was changed.`
    case 'stop_no_answer':
      return `Stopping Centralu on ${it} gave no answer${theirs(why.cause, why.exit)}.`
    case 'not_stopped':
      return `Centralu on ${it} could not be stopped${why.cause ? `: ${quotedWhy(why.cause)}` : ''}.`
    case 'update_not_taken':
      return `${it} did not take the update${why.cause ? `: ${quotedWhy(why.cause)}` : ''}; nothing was switched.`
    case 'handover_no_answer':
      return `Handing the update to ${it} gave no answer${theirs(why.cause, why.exit)}; nothing was switched.`
    case 'placed_unknown':
      return `The install on ${it} did not say which version it placed; the Centralu there may predate updates from this computer, so nothing was switched.`
    case 'update_unfollowed':
      return `This computer could not follow the update of ${it} to its end; list_machines says how it ended once ${it} is reached again.`
    case 'switch_failed':
      return switchWhy(it, why)
    case 'autostart_no_answer':
      return `Centralu on ${it} gave no answer about starting at boot${theirs(why.cause, why.exit)}.`
    case 'autostart_failed':
      return `Centralu on ${it} ${AUTOSTART_FAILED[why.action]}${why.cause ? `: ${quotedWhy(why.cause)}` : ''}.`
    case 'install_no_check':
      return `${it} did not answer the install check, so nothing was installed.`
    case 'install_stopped':
      return `Installing on ${it} stopped without saying why${theirs(why.cause, why.exit)}.`
    case 'install_unexpected':
      return `Installing on ${it} answered something unexpected: ${quotedWhy(why.answer)}.`
    case 'registry_unreachable':
      return `This computer could not reach the npm registry (${why.origin}): ${quotedWhy(why.cause)}. Nothing was installed; try again once its network is back.`
    case 'registry_status':
      return `The npm registry answered ${why.status} for ${plainQuoted(why.url, 300)}, so nothing was installed.`
    case 'registry_signature':
      return `The npm registry's signature on ${plainQuoted(why.package)} does not check out, so nothing was installed.`
    case 'connection_format':
      return `${it} answered in connection format ${why.format}, which this computer does not read${theirs(why.cause, why.exit)}; update Centralu on this computer.`
    case 'connection_incomplete':
      return `${it} answered with an incomplete connection line${theirs(why.cause, why.exit)}.`
    case 'no_connection_line':
      return `${it} printed no connection line${theirs(why.cause, why.exit)}; its Centralu may predate ${plainQuoted(why.serve, 300)} (the person updates it there: ${plainQuoted(why.install, 300)}).`
    case 'start_unsaid':
      return `${it} did not say whether Centralu started there${theirs(why.cause, why.exit)}.`
    case 'not_installed':
      return `Centralu is not installed on ${it}: install_machine installs it, or the person runs ${plainQuoted(why.install, 300)} there, then ${plainQuoted(why.serve, 300)} once.`
    case 'input_not_reaching':
      return `PowerShell on ${it} did not read a step's input, sent twice, so the step did not run.`
    case 'ended_before_serving':
      return `The ssh session that runs Centralu on ${it} ended before Centralu answered.`
    case 'not_serving':
      return `Centralu on ${it} did not start answering within ${durationText(why.within)}.`
    case 'link_closed':
      return `The link to ${it} was closed on this computer while it was under way.`
    case 'bad_distro':
      return `${plainQuoted(why.distro)} is not a WSL distro name Centralu can use (letters, digits, '.', '_' and '-'), so nothing was linked.`
    case 'unlinked':
      return `No linked machine has the id ${why.machine} any more; list_machines shows them. Nothing was done.`
    case 'not_found':
      return `${it} has no such session or project any more. Nothing was done.`
    case 'other':
      return `${it} refused it (${why.word}).`
    case 'failed':
      return `${m ? `${it} could not do it` : 'It could not be done'}: ${why.cause.slice(0, 600).replace(/\.$/, '')}.`
  }
}

/** The machine commands' answers (design §10), from the facts the flow passes (sessions/machine-flow.ts) */
export const MACHINE_TEXTS: MachineTexts = {
  done: (text, m) => `${text}\nNow:\n${machineLine(m)}`,
  noLinks: 'This computer links no machines here.',
  notNamed: (ref) => `${noMachineCalled(ref)}.`,
  alreadyConnected: (m) => `${m.name} is already connected; nothing was done.`,
  starting: (m) => `Starting Centralu on ${m.name}.`,
  reconnecting: (m) => `Reconnecting ${m.name}.`,
  autoReconnect: (m, on) =>
    on ? `${m.name} now reconnects by itself, when Centralu starts and after every drop.` : `${m.name} no longer reconnects by itself: after a drop only the person's Connect brings it back, and nothing here connects it.`,
  removed: (m) => `Removed ${trustedJsonText(m.name)} [${m.id}] from this computer's linked machines. Nothing on it changed.`,
  stillUnderway: (action, m) =>
    `${action === 'install' ? 'Installing' : 'Updating'} ${m.name} is still under way${action === 'update' ? ' (it installs beside, then waits until no session there is in a turn, and stops none)' : ''}. ` +
    'It goes on without this call; list_machines shows where it stands. The person can cancel the wait in Settings, Machines.',
  installed: (action, version, m, note) => `${action === 'install' ? 'Installed' : 'Updated to'} Centralu ${version} on ${m.name}.${note ? ` ${note}` : ''}`,
  ended: (action, m, version, note) => `The ${action} of ${nm(m)} you started has finished: Centralu ${version} is there.${note ? ` ${note}` : ''}`,
  failed: (action, m, why) => `The ${action} of ${nm(m)} you started did not finish. ${machineWhy(m, why)}`,
  alreadyDisconnected: (m) => `${nm(m)} is already disconnected; nothing was done.`,
  disconnected: (m) =>
    `Disconnected ${nm(m)}: the link is closed and nothing here connects it by itself. Its sessions and projects stay in the lists, as the last read left them. ` +
    "Connecting it again takes the person's card (reconnect_machine).",
  rolledBack: (m, version, note) => `Rolled back to Centralu ${shownVersion(version)} on ${nm(m)}.${note ? ` ${plainQuoted(note, 300)}` : ''}`,
  uninstalled: (m, stopped) => `Removed what this computer installed on ${nm(m)}${stopped ? ' and stopped the Centralu running there' : ''}. Its data stays.`,
  activityUnknown: (m) => `${m.name} cannot say what is running (it is not connected, speaks another protocol, or predates the question).`,
  activity: (m, a) => {
    const parts: string[] = []
    for (const [n, what] of [
      [a.working, 'sessions working'],
      [a.approvals, 'waiting on an approval'],
      [a.questions, 'asking a question'],
      [a.background, 'running background work'],
      [a.terminals, 'terminals open'],
      [a.commandRuns, 'commands running'],
    ] as const) {
      if (n > 0) parts.push(`${n} ${what}`)
    }
    return parts.length ? `On ${m.name}, an update or a restart would stop: ${parts.join(', ')}.` : `Nothing is running on ${m.name} that an update or a restart would stop.`
  },
  autostart: (m, r) => {
    const how = r.how === 'systemd' && r.linger === false ? ' (at login, until lingering is enabled there)' : ''
    return r.on ? `${m.name} starts Centralu when it boots${how}.` : `${m.name} no longer starts Centralu when it boots.`
  },
  sshHosts: (list) => {
    // The config file's path and ssh's own notes can echo lines of the file: each is quoted
    const notes = list.notes.length ? ` ${list.notes.map((n) => plainQuoted(n, 300)).join(' ')}` : ''
    const file = plainQuoted(list.configFile, 300)
    if (!list.hosts.length) return `No host is named in ${file}.${notes} add_machine also takes user@host.`
    const rows = list.hosts.map((h) => {
      const reach = `${h.user ? `${h.user}@` : ''}${h.hostName ?? h.alias}${h.port ? `:${h.port}` : ''}`
      const linked = h.linked.length ? `; linked as ${h.linked.map((l) => trustedJsonText(l.name)).join(', ')}` : ''
      return `- ${trustedJsonText(h.alias)}: ${trustedJsonText(reach)}${linked}`
    })
    return `Hosts in ${file} (pass an alias as sshTarget to add_machine):\n${rows.join('\n')}${notes ? `\n${notes.trim()}` : ''}`
  },
  hidden: (what) => `The ${what} has a control or formatting character in it; give it as plain text.`,
  notTarget: (target) => `Not an ssh target: ${JSON.stringify(target)}. Use a host alias from this computer's ~/.ssh/config, or user@host.`,
  nameTaken: (name) => `A linked machine is already called ${name}; give another name.`,
  unresolved: (target, error) => `ssh could not read where ${target} goes: ${error}. Nothing was linked.`,
  noAnswer: (target, error) => `${target} did not answer over ssh${error ? `: ${error}` : ''}. Nothing was linked.`,
  osUnknown: (target) => `Could not tell what runs on ${target}, so nothing was linked; the person can add it from Settings, Machines, choosing what it runs.`,
  noWsl: (target) => `${target} runs a Unix shell, not Windows, so it has no WSL distro; nothing was linked.`,
  noDistro: (target, distro, has) => `${target} has no WSL distro ${distro}${has.length ? `; it has ${has.join(', ')}` : ''}. Nothing was linked.`,
  alreadyLinked: (target, name) => `${target} is already linked that way, as ${name}, so nothing more was linked.`,
  linked: (target, name, os) => `Linked ${target} as ${name} (${os}).`,
  denied: 'The person did not approve it, so nothing changed. Do not ask again unless they tell you to.',
  withdrawn: cardWithdrawn('nothing changed'),
  refused: machineWhy,
}
