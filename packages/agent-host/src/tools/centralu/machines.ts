import { z } from 'zod'
import { trimmed } from '../../json-value.js'
import { machineLine, type MachineRequest } from '../../sessions/machine-flow.js'
import type { ToolContext } from '../context.js'
import { answered, command } from './command.js'

/*
 * The linked machines, as the Machines screen manages them (#1219). A change to a machine or to this computer's reach
 * waits for the person's card; reconnecting and Auto reconnect do not, except that starting Centralu where it is stopped
 * does (#1143), and so does undoing what the person chose (#1341): reconnecting a machine they disconnected or turned
 * Auto reconnect off for, and turning Auto reconnect back on. The flow writes each answer, with the machine as it is after.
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
      if (!machines.length) return { text: 'No machine is linked to this computer. The person links one in Settings, Machines.' }
      return { text: `${machines.map(machineLine).join('\n')}\nPass a machine's name as machine to create_project or add_project.` }
    },
  }),
  command('machines', {
    name: 'add_machine',
    about:
      'Links another computer this one reaches over ssh. It is probed first (one ssh, nothing changed there); the person approves a card ' +
      'naming the target, what runs there and what linking does. Nothing is installed.',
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
    args: z.object({ machine: MACHINE, action: z.enum(['install', 'update']).optional().describe('install (the default) or update.') }),
    run: ({ machine, action }, ctx) => flow({ action: action ?? 'install', machine }, ctx),
  }),
  command('machines', {
    name: 'remove_machine',
    about: "Unlinks a machine after the person's card: its sessions and projects leave this computer's lists. Nothing on the machine changes.",
    args: z.object({ machine: MACHINE }),
    run: ({ machine }, ctx) => flow({ action: 'remove', machine }, ctx),
  }),
  command('machines', {
    name: 'reconnect_machine',
    about:
      'Tries the link to a machine again now. No card for a machine that is away on its own with Auto reconnect on. The person approves a card to start Centralu on a machine where it is stopped, and to connect a machine they disconnected or turned Auto reconnect off for.',
    args: z.object({ machine: MACHINE }),
    run: ({ machine }, ctx) => flow({ action: 'reconnect', machine }, ctx),
  }),
  command('machines', {
    name: 'set_machine_auto_reconnect',
    about:
      "Turns a machine's Auto reconnect on or off. On: this computer connects when it starts and again after every drop. Off: it tries once at start, then only when the person presses Connect; nothing here connects it for you. Turning it off needs no card; turning it back on does, since the person turned it off.",
    args: z.object({ machine: MACHINE, on: z.boolean() }),
    run: ({ machine, on }, ctx) => flow({ action: 'auto_reconnect', machine, on }, ctx),
  }),
  command('machines', {
    name: 'set_machine_autostart',
    about: 'Turns on or off a machine starting Centralu when it boots. The person approves a card first.',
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
    args: z.object({ machine: MACHINE }),
    run: ({ machine }, ctx) => flow({ action: 'rollback', machine }, ctx),
  }),
  command('machines', {
    name: 'uninstall_machine',
    about: 'Stops Centralu on a machine and removes what this computer installed there; its data stays and it stays linked. The person approves a card first.',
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
