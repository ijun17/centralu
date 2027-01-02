import { randomBytes } from 'node:crypto'
import { errorMessage, OwnAgent, type ListedOwnAgent, type ToolName } from '@cc/protocol'
import { rpcError } from '../../kernel/rpc-error.js'
import { realOs } from '../../os/real.js'
import type { ToolLaunch } from '../../tool-launch.js'
import { AcpAdapter } from '../acp/adapter.js'
import { modelsFile } from '../acp/models.js'
import { ACP_CAPABILITIES, type AcpProfile } from '../acp/profile.js'
import type { Obj } from '../../kernel/json-value.js'
import type { AgentAdapter } from '../contract.js'

const wordsOf = (line: string): string[] => (line.match(/(?:[^\s"]|"[^"]*")+/g) ?? []).map((word) => word.replaceAll('"', ''))

export function ownLaunch(command: string): ToolLaunch | null {
  const { tools, files, paths } = realOs()
  const [program = '', ...args] = wordsOf(command)
  const inFolder = /[\\/]/.test(program)
  if (inFolder && !paths.path.isAbsolute(program)) return null
  const launch = tools.resolve(program)
  if (!(inFolder ? files.existsSync(launch.command) : tools.find(program))) return null
  return { command: launch.command, args: [...launch.args, ...args] }
}

export const notFound = (command: string): string => `${wordsOf(command)[0] ?? 'The program'} was not found on this computer. Check the command in Settings → Agents.`

export function ownProfile({ id, name, command }: OwnAgent): AcpProfile {
  return {
    descriptor: { name: id, label: name, mark: [...name.toUpperCase()].slice(0, 1).join(''), install: '', login: '' },
    capabilities: { ...ACP_CAPABILITIES, instructionChannel: 'server' },
    installedVersion: async () => null,
    async launch() {
      const launch = ownLaunch(command)
      if (!launch) throw rpcError(notFound(command), 'tool_not_installed')
      return launch
    },
    async detect() {
      const found = ownLaunch(command) !== null
      return {
        tool: id,
        installed: found,
        loggedIn: found,
        detail: found ? '' : notFound(command),
        setup: { state: found ? 'ready' : 'not_installed', install: 'terminal', signIn: 'none' },
      }
    },
  }
}

class OwnAgentAdapter extends AcpAdapter {
  readonly own = true
  readonly tool: ToolName

  constructor(agent: OwnAgent) {
    super(ownProfile(agent))
    this.tool = agent.id
  }
}

class OwnAgents {
  constructor(
    private readonly kept: Kept,
    private readonly adapters: Map<ToolName, AgentAdapter>,
    private readonly changed: () => void,
  ) {
    for (const agent of kept.read()) this.run(agent)
  }

  private run(agent: OwnAgent): void {
    this.adapters.set(agent.id, new OwnAgentAdapter(agent))
  }

  private forgetModels(id: string): void {
    try {
      realOs().files.rmSync(modelsFile(id), { force: true })
    } catch (e) {
      console.error(`[agents] the saved model list of ${id} could not be removed: ${errorMessage(e)}`)
    }
  }

  list(): ListedOwnAgent[] {
    return this.kept.read().map((a) => ({ ...a, missing: ownLaunch(a.command) ? null : notFound(a.command) }))
  }

  add({ name, command }: Omit<OwnAgent, 'id'>): void {
    const letters = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24).replace(/^-|-$/g, '') || 'agent'
    this.keep({ id: `${letters}-${randomBytes(4).toString('hex')}`, name, command })
  }

  change(agent: OwnAgent): void {
    if (!this.kept.read().some((a) => a.id === agent.id)) throw rpcError(`${agent.name} was removed`, 'refused')
    this.keep(agent)
  }

  private keep(agent: OwnAgent): void {
    const all = this.kept.read()
    this.kept.write(all.some((a) => a.id === agent.id) ? all.map((a) => (a.id === agent.id ? agent : a)) : [...all, agent])
    this.forgetModels(agent.id)
    this.run(agent)
    this.changed()
  }

  remove(id: string): void {
    const all = this.kept.read()
    if (!all.some((a) => a.id === id)) return
    this.kept.write(all.filter((a) => a.id !== id))
    this.adapters.delete(id)
    this.forgetModels(id)
    this.changed()
  }
}

export type { OwnAgents }

type Kept = { read(): OwnAgent[]; write(agents: readonly OwnAgent[]): void }

export const wireOwnAgents = (settings: { list(key: string, has: (x: Obj) => boolean): Kept }, adapters: Map<ToolName, AgentAdapter>, changed: () => void): OwnAgents =>
  new OwnAgents(settings.list('own_agents', (x) => OwnAgent.safeParse(x).success), adapters, changed)
