import { declare, ack, type Declaration } from '../declare.js'
import type { WholeHostContext } from '../whole-host.js'
import { project, fields, each, terminal, run } from '../../links/routes.js'
import { RpcMethods } from '@cc/protocol'
import { rpcError } from '../../kernel/rpc-error.js'
import { findStrays, stopStrays } from '../../dev-services/strays.js'
import type { TerminalHandle, TerminalService } from '../../dev-services/terminal.js'
import type { CommandRunner } from '../../dev-services/commands.js'

/** The RPC methods of terminal (docs/architecture.md §2): what the limited credential may do with each, how it reaches a linked machine, and its handler */

/** Internal handle → protocol shape (history is rendered as a fresh snapshot each time) */
const toInfo = (h: TerminalHandle) => ({
  terminalId: h.id,
  cwd: h.cwd,
  title: h.title,
  history: h.history(),
  alive: h.alive,
})

const requireTerminals = (terminals: WholeHostContext['terminals']): TerminalService => {
  if (!terminals) throw rpcError('Terminals are unavailable')
  return terminals
}

const requireCommands = (commands: WholeHostContext['commands']): CommandRunner => {
  if (!commands) throw rpcError('Command runs are unavailable')
  return commands
}

export const DECLARATIONS: readonly Declaration<WholeHostContext>[] = [
  declare('processes.strays', {
    rights: 'everyday',
    route: { kind: 'machine' },
    raw: true,
    handler: async (_p: unknown, { mgr }) => findStrays(mgr.projectRegistry.folderRoots(), process.pid),
  }),
  declare('processes.stop', {
    rights: 'everyday',
    route: { kind: 'machine' },
    handler: async (p, { mgr }) => stopStrays(p.pids, mgr.projectRegistry.folderRoots(), process.pid),
  }),
  declare('terminal.list', {
    rights: 'everyday',
    route: project(fields({ terminals: each(terminal) })),
    handler: async ({ projectId }, { mgr, terminals }) => {
      // A terminal's key is the **directory**, not the project (preparation for worktrees)
      const cwd = mgr.projectRegistry.cwdOf(projectId)
      return { terminals: requireTerminals(terminals).list(cwd).map(toInfo) }
    },
  }),
  declare('terminal.create', {
    rights: 'everyday',
    route: project(terminal),
    handler: async ({ projectId, cols, rows }, { terminals, mgr }) => {
      return toInfo(requireTerminals(terminals).create(mgr.projectRegistry.cwdOf(projectId), cols, rows))
    },
  }),
  declare('terminal.close', {
    rights: 'everyday',
    route: { kind: 'terminal' },
    raw: true,
    handler: async (p: unknown, { terminals }) => {
      requireTerminals(terminals).close(RpcMethods['terminal.close'].params.parse(p).terminalId)
      return { ok: true as const }
    },
  }),
  declare('terminal.input', {
    rights: 'everyday',
    route: { kind: 'terminal' },
    handler: async ({ terminalId, data }, { terminals }) => ack(requireTerminals(terminals).input(terminalId, data)),
  }),
  declare('terminal.resize', {
    rights: 'everyday',
    route: { kind: 'terminal' },
    handler: async ({ terminalId, cols, rows }, { terminals }) => ack(requireTerminals(terminals).resize(terminalId, cols, rows)),
  }),
  declare('terminal.restart', {
    rights: 'everyday',
    route: { kind: 'terminal', result: terminal },
    handler: async ({ terminalId, cols, rows }, { terminals }) => {
      const h = requireTerminals(terminals).restart(terminalId, cols, rows)
      if (!h) throw rpcError('Terminal not found')
      return toInfo(h)
    },
  }),
  declare('commands.run', {
    rights: 'everyday',
    route: project(run),
    // Runner for frequently used commands (#60) — the same cwd rule as the terminal (preparation for worktrees)
    handler: async ({ projectId, command, cols, rows }, { commands, mgr }) => {
      const { history: _h, ...rest } = requireCommands(commands).run(mgr.projectRegistry.cwdOf(projectId), command, cols, rows)
      return rest
    },
  }),
  declare('commands.stop', {
    rights: 'everyday',
    route: project(),
    handler: async ({ projectId, command }, { commands, mgr }) => ack(requireCommands(commands).stop(mgr.projectRegistry.cwdOf(projectId), command)),
  }),
  declare('commands.state', {
    rights: 'everyday',
    route: project(fields({ runs: each(run) })),
    handler: async ({ projectId }, { commands, mgr }) => {
      return { runs: requireCommands(commands).state(mgr.projectRegistry.cwdOf(projectId)) }
    },
  }),
  declare('commands.log', {
    rights: 'everyday',
    route: project(fields({ run })),
    handler: async ({ projectId, command }, { commands, mgr }) => {
      return { run: requireCommands(commands).log(mgr.projectRegistry.cwdOf(projectId), command) }
    },
  }),
  declare('commands.resize', {
    rights: 'everyday',
    route: project(),
    handler: async ({ projectId, command, cols, rows }, { commands, mgr }) => ack(requireCommands(commands).resize(mgr.projectRegistry.cwdOf(projectId), command, cols, rows)),
  }),
]
