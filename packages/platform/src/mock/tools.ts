import { setupOfDetection, toolUsable, type AdapterCapabilities, type ToolName, type ToolSetup, type ToolStatus } from '@cc/protocol/client'
import type { Emit } from './event-bus.js'
import type { HostCalls, MachineRef } from '../ports/index.js'

const ACP_TOOL: Pick<AdapterCapabilities, 'verbosities' | 'exclusiveWriter' | 'toolDeferral' | 'processModel' | 'builtInSubagents' | 'peerMessaging'> = { verbosities: [], exclusiveWriter: false, toolDeferral: false, processModel: 'per-session', builtInSubagents: false, peerMessaging: false }

export class ToolsMock {
  constructor(private readonly emit: Emit) {}
  setupCalls: { action: string; tool: ToolName; machine?: MachineRef; way?: string }[] = []
  signInCode = { url: 'https://auth.example.com/device', code: 'ABCD-EFGHI' }

  detected: ToolStatus[] = [
    {
      name: 'claude',
      label: 'Claude Code',
      mark: 'C',
      install: 'npm i -g @anthropic-ai/claude-code',
      login: 'claude auth login',
      installed: true,
      loggedIn: true,
      detail: 'mock 2.1.0',
    },
    {
      name: 'codex',
      label: 'Codex',
      mark: 'X',
      install: 'npm i -g @openai/codex',
      login: 'codex login',
      installed: true,
      loggedIn: true,
      detail: 'mock codex',
    },
  ]

  private readonly mockToolProfiles = new Map<ToolName, {
    models: { id: string; label: string; efforts: string[]; defaultEffort: string | null; tiers: { id: string; name: string; description: string }[] }[]
    capabilities: Pick<AdapterCapabilities, 'verbosities' | 'exclusiveWriter' | 'toolDeferral' | 'instructionChannel' | 'processModel' | 'builtInSubagents' | 'peerMessaging'>
  }>([
    ['claude', {
      models: [
        { id: 'sonnet', label: 'Sonnet', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: null, tiers: [] },
        { id: 'opus', label: 'Opus', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: null, tiers: [] },
        { id: 'fable', label: 'Fable', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: null, tiers: [] },
        { id: 'haiku', label: 'Haiku', efforts: [], defaultEffort: null, tiers: [] },
      ],
      capabilities: { verbosities: [], exclusiveWriter: false, toolDeferral: true, instructionChannel: 'server', processModel: 'per-session', builtInSubagents: true, peerMessaging: true },
    }],
    ['codex', {
      models: [
        { id: 'gpt-5.6-terra', label: 'gpt-5.6-terra', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', tiers: [{ id: 'priority', name: 'Fast', description: '1.5x speed, increased usage' }] },
        { id: 'gpt-5.6-terra-mini', label: 'gpt-5.6-terra-mini', efforts: [], defaultEffort: null, tiers: [] },
      ],
      capabilities: { verbosities: ['low', 'medium', 'high'], exclusiveWriter: true, toolDeferral: false, instructionChannel: 'developer', processModel: 'per-session', builtInSubagents: true, peerMessaging: false },
    }],
    ['antigravity', { models: [], capabilities: { ...ACP_TOOL, instructionChannel: 'developer' } }],
    ['grok', { models: [], capabilities: { ...ACP_TOOL, instructionChannel: 'developer' } }],
    ['opencode', { models: [], capabilities: { ...ACP_TOOL, instructionChannel: 'server' } }],
  ])

  firstRegisteredTool(): ToolName {
    const first = this.detected[0]?.name
    if (!first) throw new Error('no mock agent is registered')
    return first
  }
  machineDetected: Record<string, ToolStatus[]> = {}

  commandState: { ready: boolean; commands: { name: string; description: string; argumentHint: string }[] } =
    {
      ready: true,
      commands: [],
    }
  capabilityLimits: Record<ToolName, Partial<AdapterCapabilities>> = {}
  commandsError: string | null = null
  private setSetup(tool: ToolName, setup: ToolSetup, machine?: MachineRef): ToolSetup {
    const list = (machine && this.machineDetected[machine]) || this.detected
    const t = list.find((x) => x.name === tool)
    if (t) {
      t.setup = setup
      t.installed = setup.state !== 'not_installed' && setup.state !== 'installing'
      t.loggedIn = toolUsable(setup)
    }
    if (!machine) this.emit({ type: 'tool_setup', tool, setup })
    return setup
  }
  private setupOf(tool: ToolName, machine?: MachineRef): ToolSetup {
    const t = ((machine && this.machineDetected[machine]) || this.detected).find((x) => x.name === tool)
    return t?.setup ?? setupOfDetection(t?.installed ?? false, t?.loggedIn ?? false)
  }
  readonly agents: Pick<HostCalls['agents'], 'installTool' | 'cancelInstallTool' | 'signIn' | 'signInWithKey' | 'cancelSignIn' | 'models' | 'commands' | 'capabilities' | 'detect' | 'known'> = {
    installTool: async ({ tool, machine }) => {
      this.setupCalls.push({ action: 'install', tool, machine })
      return this.setSetup(tool, { ...this.setupOf(tool, machine), state: 'installing', failure: undefined, appFound: undefined, progress: { received: 0, total: 100 } }, machine)
    },
    cancelInstallTool: async ({ tool, machine }) => {
      this.setupCalls.push({ action: 'cancelInstall', tool, machine })
      return this.setSetup(tool, { ...this.setupOf(tool, machine), state: 'not_installed', progress: undefined, failure: { reason: 'cancelled', message: 'Install cancelled' } }, machine)
    },
    signIn: async ({ tool, way, machine }) => {
      this.setupCalls.push({ action: 'signIn', tool, machine, way })
      const now = this.setupOf(tool, machine)
      const waiting = now.ways?.find((w) => w.id === way)?.needs === 'code' ? this.signInCode : undefined
      return this.setSetup(tool, { ...now, state: 'signing_in', failure: undefined, waiting }, machine)
    },
    signInWithKey: async ({ tool, machine }) => {
      this.setupCalls.push({ action: 'signInWithKey', tool, machine })
      return this.setSetup(tool, { ...this.setupOf(tool, machine), state: 'ready', failure: undefined }, machine)
    },
    cancelSignIn: async ({ tool, machine }) => {
      this.setupCalls.push({ action: 'cancelSignIn', tool, machine })
      const now = this.setupOf(tool, machine)
      return this.setSetup(tool, { ...now, state: now.signIn === 'none' ? 'ready' : 'signed_out', waiting: undefined, failure: { reason: 'cancelled', message: 'Sign-in cancelled' } }, machine)
    },
    models: async ({ tool }) => ({ supported: true, models: this.mockToolProfiles.get(tool)?.models ?? [] }),
    commands: async () => {
      if (this.commandsError !== null) throw new Error(this.commandsError)
      return { ...this.commandState }
    },
    capabilities: async ({ tool }) => ({
      approvals: true,
      contextUsage: 'exact',
      resume: true,
      autoTitle: true,
      attachments: ['image', 'file'],
      verbosities: [],
      exclusiveWriter: false,
      backgroundTasks: true,
      ...this.mockToolProfiles.get(tool)?.capabilities,
      ...this.capabilityLimits[tool],
    }),
    known: async () => this.detected,
    detect: async ({ machine } = {}) => (machine && this.machineDetected[machine]) || this.detected,
  }
}
