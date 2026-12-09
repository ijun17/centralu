import type { AdapterCapabilities, ToolDescriptor } from '@cc/protocol'
import { z } from 'zod'
import { AcpAdapter } from '../acp/adapter.js'
import { offeredModels } from '../acp/models.js'
import { ACP_CAPABILITIES, type AcpProfile } from '../acp/profile.js'
import type { ToolCallFields } from '../acp/wire.js'
import { agentTextOf } from '../contract/agent-text.js'
import { CENTRALU_MCP_NAME } from '../contract/tool-contract.js'
import { readsRepoFiles, type AgentProcess, type AgentSpawnSpec, type DetectResult } from '../contract.js'
import { dataRoot } from '../../data-dir.js'
import type { Os } from '../../os/port.js'
import { realOs } from '../../os/real.js'
import { GROK_ACP_ARGS, grokSignedIn, installedGrok } from './install.js'
import { GROK_SURFACE } from './surface.js'

/**
 * What xAI's Grok Build through ACP can keep, measured on 1.0.106 (its docs ship in `~/.grok/docs/user-guide`):
 * - Presets: both. An ACP session starts in Grok's ask mode (22-permissions-and-safety.md), so Centralu's preset answers
 *   every request; Grok's own always-approve (`_meta.yoloMode`) would skip Centralu and is never set
 * - Its vendor defaults are its character and stay as shipped: it also reads the person's Claude Code and Cursor hooks,
 *   MCP servers, rules and skills from the home folder (`grok inspect`, "Harness Compatibility")
 * - It reads the project's own files (AGENTS.md among them), so trusted projects only and never the Assistant (the ACP default)
 * - Centralu's text goes into its system prompt (`_meta.rules`, 15-agent-mode.md "Session `_meta` options")
 * - No `usage_update` in its recordings (its counts ride in the prompt answer's `_meta`, not read): no context share is shown
 */
const CAPABILITIES: AdapterCapabilities = {
  ...ACP_CAPABILITIES,
  contextUsage: 'none',
  instructionChannel: 'developer',
  roleText: true,
}

const DESCRIPTOR: ToolDescriptor = {
  name: 'grok',
  label: 'Grok Build',
  mark: 'G',
  install: 'curl -fsSL https://x.ai/cli/install.sh | bash (Windows: irm https://x.ai/cli/install.ps1 | iex)',
  login: 'grok login',
}

/** Grok calls an MCP tool through its own `use_tool` (measured on 1.0.106: asked as kind `other`, title `centralu__mail`) */
const UseTool = z.looseObject({ variant: z.literal('UseTool'), tool_name: z.string() })

/** Which of Centralu's own tools a call is, by the server and tool Grok names in `use_tool`, or null */
export function grokCentraluTool(call: ToolCallFields): string | null {
  const used = UseTool.safeParse(call.rawInput)
  const prefix = `${CENTRALU_MCP_NAME}__`
  return used.success && used.data.tool_name.startsWith(prefix) ? used.data.tool_name.slice(prefix.length) || null : null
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
  let known: { at: number; install: Awaited<ReturnType<typeof installedGrok>> } | null = null
  const installed = async () => {
    if (known && Date.now() - known.at < INSTALL_FOR_MS) return known.install
    const install = await installedGrok(os)
    known = { at: Date.now(), install }
    return install
  }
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
      // (measured, 1.0.106: a planted AGENTS.md was followed only under `0`); a project trusted in Centralu has answered it
      return { command: install.launch.command, args: [...install.launch.args, ...GROK_ACP_ARGS], ...(readsRepoFiles(opts) ? { env: { GROK_FOLDER_TRUST: '0' } } : {}) }
    },
    installedVersion: version,
    centraluToolOf: grokCentraluTool,
    shape: {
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
}
