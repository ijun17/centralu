import { setupOfDetection, type AdapterCapabilities, type ToolDescriptor } from '@cc/protocol'
import { AcpAdapter } from '../acp/adapter.js'
import { offeredModels } from '../acp/models.js'
import { ACP_CAPABILITIES, type AcpProfile } from '../acp/profile.js'
import { agentTextOf } from '../contract/agent-text.js'
import { readsRepoFiles, type AgentProcess, type AgentSpawnSpec, type DetectResult } from '../contract.js'
import { dataRoot } from '../../data-dir.js'
import { ToolSignIn } from '../core/sign-in.js'
import { keptFor } from '../kept-for.js'
import { updateItself } from '../self-update.js'
import type { Os } from '../../os/port.js'
import { execText } from '../../os/exec.js'
import { realOs } from '../../os/real.js'
import { deleteGrokConversation } from './conversation-delete.js'
import { grokGoal } from './goal.js'
import { findGrok, GROK_ACP_ARGS, grokPath, grokSignedIn, grokSignInStamp, installedGrok } from './install.js'
import { GROK_ACCEPTED_REQUESTS, GROK_BACKGROUND, GROK_OWN_NOTIFICATIONS, GROK_OWN_REQUESTS, grokChildPrompt, grokFailure, grokListPartial, grokMcpCall, grokQuestions, GROK_STEER, GROK_STOP, grokTurn, grokUpdate, grokWindows, grokWithdrawnCall, readGrokCall } from './shape.js'
import { GROK_SIGN_IN_WAYS, grokSignIn } from './sign-in.js'
import { GROK_SURFACE } from './surface.js'

const CAPABILITIES: AdapterCapabilities = {
  ...ACP_CAPABILITIES,
  instructionChannel: 'developer',
  midTurnInput: true,
  backgroundTasks: true,
  sleep: true,
}

const DESCRIPTOR: ToolDescriptor = {
  name: 'grok',
  label: 'Grok Build',
  mark: 'G',
  install: 'curl -fsSL https://x.ai/cli/install.sh | bash (Windows: irm https://x.ai/cli/install.ps1 | iex)',
  login: 'grok login',
}

const INSTALL_FOR_MS = 60_000

type GrokOs = Pick<Os, 'env' | 'paths' | 'files' | 'tools' | 'processes'>

export type GrokProfileDeps = {
  os?: GrokOs
  version?: () => Promise<string | null>
}

export function grokProfile(deps: GrokProfileDeps = {}): AcpProfile {
  const os = deps.os ?? realOs()
  const installed = keptFor(INSTALL_FOR_MS, () => installedGrok(os))
  const version = deps.version ?? (async () => (await installed())?.version ?? null)
  const offered = offeredModels(os.paths.path.join(dataRoot(), 'acp-models', 'grok.json'), version)
  const setup = new ToolSignIn({ label: DESCRIPTOR.label, ways: GROK_SIGN_IN_WAYS, run: grokSignIn(DESCRIPTOR.label, os) })
  return {
    descriptor: DESCRIPTOR,
    setup,
    capabilities: CAPABILITIES,
    surface: GROK_SURFACE,
    takesCompactPoint: true,
    async launch(opts) {
      const install = await installed()
      if (!install) return null
      const point: Record<string, string> = opts.autoCompactShare ? { GROK_AUTO_COMPACT_THRESHOLD_PERCENT: String(Math.round(opts.autoCompactShare * 100)) } : {}
      return { command: install.launch.command, args: [...install.launch.args, ...GROK_ACP_ARGS], env: { GROK_FOLLOW_UP_BEHAVIOR: 'steer', GROK_FOLDER_TRUST: readsRepoFiles(opts) ? '0' : '1', ...point } }
    },
    installedVersion: version,
    npm: { package: '@xai-official/grok', path: () => grokPath(os) },
    async update(run) {
      const l = findGrok(os)
      if (!l) return null
      const why = await updateItself({ launch: { command: l.command, args: [...l.args, 'update'] }, run, version: async () => (await installedGrok(os))?.version ?? null })
      installed.forget()
      return why
    },
    shape: {
      readCall: readGrokCall, mcpCallOf: grokMcpCall,
      childPrompt: grokChildPrompt,
      listPartial: grokListPartial,
      failureOf: grokFailure,
      ownNotifications: GROK_OWN_NOTIFICATIONS,
      acceptedRequests: GROK_ACCEPTED_REQUESTS,
      ownRequests: GROK_OWN_REQUESTS,
      questionsOf: grokQuestions,
      withdrawnCall: grokWithdrawnCall,
      agentTurn: grokTurn,
      ownUpdate: grokUpdate,
      windows: grokWindows,
      steer: GROK_STEER,
      background: GROK_BACKGROUND,
      goalOf: grokGoal,
      stopMeta: GROK_STOP,
      supportsModelOption: true,
      onConfigOptions: (options) => offered.onConfigOptions(options),
      sessionMeta: (opts) => {
        const rules = agentTextOf(opts, !!(opts.centraluTools && opts.centraluBridge))
        return rules ? { rules } : undefined
      },
    },
    listModels: () => offered.list(),
    async detect(): Promise<DetectResult> {
      const install = await installed()
      if (!install) return { tool: DESCRIPTOR.name, installed: false, loggedIn: false, detail: 'Grok Build not found (install it from https://x.ai/cli)', setup: setup.detected(setupOfDetection(false, false)) }
      const loggedIn = grokSignedIn(os)
      const signInStamp = grokSignInStamp(os)
      return {
        tool: DESCRIPTOR.name,
        installed: true,
        loggedIn,
        detail: loggedIn ? `grok ${install.version}` : `grok ${install.version} · login required`,
        setup: setup.detected(setupOfDetection(true, loggedIn), signInStamp),
        ...(signInStamp === undefined ? {} : { signInStamp }),
      }
    },
  }
}

export class GrokAdapter extends AcpAdapter {
  readonly tool = 'grok'

  constructor(profile: AcpProfile = grokProfile(), spawn?: (spec: AgentSpawnSpec) => AgentProcess) {
    super(profile, spawn)
  }

  deleteExternalConversation(externalId: string): Promise<void> {
    return deleteGrokConversation(externalId, async (args) => {
      const l = findGrok(realOs())
      if (!l) throw new Error('Grok Build not found')
      return execText(l.command, [...l.args, ...args], { timeoutMs: 30_000, name: 'Grok Build' })
    })
  }
}
