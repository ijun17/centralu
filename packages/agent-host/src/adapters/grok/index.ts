import type { AdapterCapabilities, ToolDescriptor } from '@cc/protocol'
import { AcpAdapter } from '../acp/adapter.js'
import { offeredModels } from '../acp/models.js'
import { ACP_CAPABILITIES, type AcpProfile } from '../acp/profile.js'
import { agentTextOf } from '../contract/agent-text.js'
import { readsRepoFiles, type AgentProcess, type AgentSpawnSpec, type DetectResult } from '../contract.js'
import { dataRoot } from '../../data-dir.js'
import { keptFor } from '../kept-for.js'
import type { Os } from '../../os/port.js'
import { execText } from '../../os/exec.js'
import { realOs } from '../../os/real.js'
import { deleteGrokConversation } from './conversation-delete.js'
import { findGrok, GROK_ACP_ARGS, grokSignedIn, installedGrok } from './install.js'
import { GROK_OWN_NOTIFICATIONS, GROK_RATE_LIMITED, grokCentraluTool, grokListPartial, grokQuotaSpent, readGrokCall } from './shape.js'
import { GROK_SURFACE } from './surface.js'

/**
 * What xAI's Grok Build through ACP can keep, measured on 1.0.106 (its docs ship in `~/.grok/docs/user-guide`):
 * - Presets: both. An ACP session starts in Grok's ask mode (22-permissions-and-safety.md), so Centralu's preset answers
 *   every request; Grok's own always-approve (`_meta.yoloMode`) would skip Centralu and is never set
 * - Its vendor defaults are its character and stay as shipped: it also reads the person's Claude Code and Cursor hooks,
 *   MCP servers, rules and skills from the home folder (`grok inspect`, "Harness Compatibility")
 * - Not counted as keeping out a project's files (the ACP default, so trusted projects only): a folder it was not told to
 *   trust kept its AGENTS.md and .mcp.json out (1.0.106), but its hooks there were not measured (project-trust.md)
 * - Centralu's text goes into its system prompt (`_meta.rules`, 15-agent-mode.md "Session `_meta` options")
 * - No `usage_update` in its recordings (its counts ride in the prompt answer's `_meta`, not read): no context share is shown
 */
const CAPABILITIES: AdapterCapabilities = {
  ...ACP_CAPABILITIES,
  contextUsage: 'none',
  instructionChannel: 'developer',
}

const DESCRIPTOR: ToolDescriptor = {
  name: 'grok',
  label: 'Grok Build',
  mark: 'G',
  install: 'curl -fsSL https://x.ai/cli/install.sh | bash (Windows: irm https://x.ai/cli/install.ps1 | iex)',
  login: 'grok login',
}

/** `grok --version` starts a 190 MB program, and pickers ask on every open: one answer is reused this long */
const INSTALL_FOR_MS = 60_000

type GrokOs = Pick<Os, 'env' | 'paths' | 'files' | 'tools' | 'processes'>

export type GrokProfileDeps = {
  os?: GrokOs
  /** The installed CLI's version (`grok --version`) when not given */
  version?: () => Promise<string | null>
}

export function grokProfile(deps: GrokProfileDeps = {}): AcpProfile {
  const os = deps.os ?? realOs()
  const installed = keptFor(INSTALL_FOR_MS, () => installedGrok(os))
  const version = deps.version ?? (async () => (await installed())?.version ?? null)
  const offered = offeredModels(os.paths.path.join(dataRoot(), 'acp-models', 'grok.json'), version)
  return {
    descriptor: DESCRIPTOR,
    capabilities: CAPABILITIES,
    surface: GROK_SURFACE,
    async launch(opts) {
      const install = await installed()
      if (!install) return null
      // Grok asks its TUI whether to trust a folder, which an ACP session cannot, so it reads none of the project's files
      // (measured, 1.0.106: a planted AGENTS.md was followed only under `0`); a project trusted in Centralu has answered it.
      // Set both ways: its environment outranks the person's `[folder_trust] enabled` (its `BoolFlag` order), so `1` keeps
      // the gate on whatever the host's environment or config says
      return { command: install.launch.command, args: [...install.launch.args, ...GROK_ACP_ARGS], env: { GROK_FOLDER_TRUST: readsRepoFiles(opts) ? '0' : '1' } }
    },
    installedVersion: version,
    centraluToolOf: grokCentraluTool,
    shape: {
      readCall: readGrokCall,
      listPartial: grokListPartial,
      rateLimitCode: GROK_RATE_LIMITED,
      quotaSpent: grokQuotaSpent,
      ownNotifications: GROK_OWN_NOTIFICATIONS,
      supportsModelOption: true,
      onConfigOptions: (options) => void offered.onConfigOptions(options),
      sessionMeta: (opts) => {
        const rules = agentTextOf(opts, !!(opts.centraluTools && opts.centraluBridge))
        return rules ? { rules } : undefined
      },
    },
    listModels: () => offered.list(),
    async detect(): Promise<DetectResult> {
      const install = await installed()
      if (!install) return { tool: DESCRIPTOR.name, installed: false, loggedIn: false, detail: 'Grok Build not found (install it from https://x.ai/cli)' }
      const loggedIn = grokSignedIn(os)
      return { tool: DESCRIPTOR.name, installed: true, loggedIn, detail: loggedIn ? `grok ${install.version}` : `grok ${install.version} · login required` }
    },
  }
}

/** xAI's Grok Build through the generic ACP adapter (docs/plans/acp-adapter.md) */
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
