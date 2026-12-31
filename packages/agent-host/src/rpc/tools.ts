import { declare, type Declaration } from './declare.js'
import { toolUsable, type KnownTool, type ToolName, type ToolSetup } from '@cc/protocol'
import type { RpcServices } from './whole-host.js'
import type { ToolQueries, ToolRegistry } from '../sessions/port.js'
import { each, HUB, session, type ResultFix } from '../links/routes.js'
import { isObj } from '../kernel/json-value.js'
import { rpcError } from '../kernel/rpc-error.js'
import { setupOf } from '../tool-sign-ins.js'
import type { AgentAdapter, ToolSetupControl } from '../adapters/contract.js'
import { namesOwnPage } from '../adapters/sign-in-pages.js'

type ToolsContext = Pick<RpcServices, 'signIns'> & {
  adapters: ReadonlyMap<ToolName, AgentAdapter>
  readonly toolQueries: Pick<ToolQueries, 'listCommands' | 'listModels'>
  readonly toolRegistry: Pick<ToolRegistry, 'detect'>
}

const toolSetup = (adapters: ToolsContext['adapters'], tool: string): ToolSetupControl => {
  const a = adapters.get(tool)
  if (!a) throw rpcError(`Unknown tool: ${tool}`, 'tool_not_installed')
  if (!a.setup) throw rpcError(`${a.descriptor.label} is installed and signed in from a terminal: ${a.descriptor.install}`, 'refused')
  return a.setup
}

const terminalOnly = (tool: ToolName, what: string): never => {
  throw rpcError(`Centralu cannot ${what} ${tool}`, 'refused')
}

const settled = async (signIns: ToolsContext['signIns'], tool: ToolName, setup: ToolSetup): Promise<ToolSetup> =>
  setup.signIn === 'terminal' ? ((await signIns?.settled(tool)) ?? setup) : setup

const withoutPage: ResultFix = (setup) => {
  if (!isObj(setup)) return setup
  const { waiting: _waiting, ...rest } = setup
  return rest
}

const ownPageOnly: ResultFix = (tool, q) => {
  if (!isObj(tool) || !isObj(tool.setup) || !isObj(tool.setup.waiting) || namesOwnPage(tool.name, tool.setup.waiting)) return tool
  return { ...tool, setup: withoutPage(tool.setup, q) }
}

const knownTool = (a: AgentAdapter): KnownTool => ({ ...a.descriptor, deletesConversation: !!a.deleteExternalConversation })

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
    route: { kind: 'machine', result: each(ownPageOnly) },
    handler: async ({ tool }, { adapters, signIns, toolRegistry }) => Promise.all(
        [...adapters.values()].filter((a) => !tool || a.tool === tool).map(async (a) => {
          const d = await toolRegistry.detect(a)
          const { installed, detail } = d
          const shape = signIns?.detected(a.tool, setupOf(d), d.signInStamp) ?? setupOf(d)
          const loggedIn = d.loggedIn && toolUsable(shape)
          return { ...knownTool(a), installed, loggedIn, detail, setup: shape }
        }),
      ),
  }),
  declare('agents.known', {
    rights: 'everyday',
    route: HUB,
    raw: true,
    handler: async (_p: unknown, { adapters }) => [...adapters.values()].map(knownTool),
  }),
  declare('agents.installTool', {
    rights: 'asks',
    route: { kind: 'machine' },
    handler: async (p, { adapters }) => toolSetup(adapters, p.tool).install?.() ?? terminalOnly(p.tool, 'install'),
  }),
  declare('agents.cancelInstallTool', {
    rights: 'everyday',
    route: { kind: 'machine' },
    handler: async (p, { adapters }) => toolSetup(adapters, p.tool).cancelInstall?.() ?? terminalOnly(p.tool, 'install'),
  }),
  declare('agents.signIn', {
    rights: 'asks',
    route: { kind: 'machine', result: withoutPage },
    handler: async (p, { adapters }) => toolSetup(adapters, p.tool).signIn(p.way),
  }),
  declare('agents.cancelSignIn', {
    rights: 'everyday',
    route: { kind: 'machine', result: withoutPage },
    handler: async (p, { adapters, signIns }) => settled(signIns, p.tool, await toolSetup(adapters, p.tool).cancelSignIn()),
  }),
  declare('agents.signInWithKey', {
    rights: 'window',
    route: { kind: 'machine', result: withoutPage },
    handler: async (p, { adapters, signIns }) => {
      const setup = await toolSetup(adapters, p.tool).signInWithKey?.(p.key)
      return settled(signIns, p.tool, setup ?? terminalOnly(p.tool, 'pass an API key to'))
    },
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
