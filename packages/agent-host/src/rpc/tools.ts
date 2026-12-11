import { declare, type Declaration } from './declare.js'
import type { ToolName } from '@cc/protocol'
import type { RpcServices } from './whole-host.js'
import type { ToolQueries, ToolRegistry } from '../sessions/port.js'
import { session, HUB } from '../links/routes.js'
import { rpcError } from '../kernel/rpc-error.js'
import { setupOf } from '../tool-sign-ins.js'
import type { AgentAdapter, ToolSetupControl } from '../adapters/contract.js'

/**
 * The RPC methods of the agent CLIs, base/agents (docs/architecture.md §2): declared in the window layer, as a base layer takes no
 * module. What the limited credential may do with each, how it reaches a linked machine, and its handler
 */

/** What the handlers reach of the host: the adapters, the sign-ins a detect tells (`RpcServices`), and what the host asks a tool outside a turn */
type ToolsContext = Pick<RpcServices, 'signIns'> & {
  adapters: ReadonlyMap<ToolName, AgentAdapter>
  readonly toolQueries: Pick<ToolQueries, 'listCommands' | 'listModels'>
  /** Where each detect is kept, so a tool switch that follows need not spawn the tool again */
  readonly toolRegistry: Pick<ToolRegistry, 'detect'>
}

/** A tool's own install and sign-in (#59); a tool installed and signed in from a terminal says so */
const toolSetup = (adapters: ToolsContext['adapters'], tool: string): ToolSetupControl => {
  const a = adapters.get(tool)
  if (!a) throw rpcError(`Unknown tool: ${tool}`, 'tool_not_installed')
  if (!a.setup) throw rpcError(`${a.descriptor.label} is installed and signed in from a terminal: ${a.descriptor.install}`, 'refused')
  return a.setup
}

export const DECLARATIONS: readonly Declaration<ToolsContext>[] = [
  declare('agents.capabilities', {
    rights: 'everyday',
    route: { kind: 'machine' },
    handler: async ({ tool }, { adapters }) => {
      const a = adapters.get(tool)
      if (!a) throw rpcError(`Unknown tool: ${tool}`, 'tool_not_installed')
      return a.capabilities
    },
  }),
  declare('agents.detect', {
    rights: 'everyday',
    route: { kind: 'machine' },
    raw: true,
    handler: async (_p: unknown, { adapters, signIns, toolRegistry }) => Promise.all(
        [...adapters.values()].map(async (a) => {
          const d = await toolRegistry.detect(a)
          const { installed, loggedIn, detail } = d
          // Every tool in one shape (#59): the header's donut reads `setup.state` for each, whoever installs and signs it in
          const shape = setupOf(d)
          signIns?.detected(a.tool, shape)
          return { ...a.descriptor, installed, loggedIn, detail, setup: shape, deletesConversation: !!a.deleteExternalConversation }
        }),
      ),
  }),
  declare('agents.installTool', {
    // Brings in a program that later runs (the vendor's agent, checked against the pinned sha256): the person says yes first
    rights: 'asks',
    // Downloaded and unpacked on the machine that will run it
    route: { kind: 'machine' },
    handler: async (p, { adapters }) => toolSetup(adapters, p.tool).install(),
  }),
  declare('agents.cancelInstallTool', {
    rights: 'everyday',
    route: { kind: 'machine' },
    handler: async (p, { adapters }) => toolSetup(adapters, p.tool).cancelInstall(),
  }),
  declare('agents.signIn', {
    // Opens a browser on the person's machine to sign an account in to a tool
    rights: 'asks',
    // The hub's own machine only: the tool's sign-in redirect goes to the loopback of the machine it runs on (#59)
    route: HUB,
    handler: async (p, { adapters }) => toolSetup(adapters, p.tool).signIn(),
  }),
  declare('agents.cancelSignIn', {
    rights: 'everyday',
    route: HUB,
    handler: async (p, { adapters }) => toolSetup(adapters, p.tool).cancelSignIn(),
  }),
  declare('agents.commands', {
    rights: 'everyday',
    route: session(),
    handler: async (p, { toolQueries }) => toolQueries.listCommands(p.sessionId),
  }),
  declare('agents.models', {
    rights: 'everyday',
    route: { kind: 'machine' },
    handler: async (p, { toolQueries }) => toolQueries.listModels(p.tool),
  }),
]
