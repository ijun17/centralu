import type { AdapterCapabilities, ToolDescriptor } from '@cc/protocol'
import { AcpAdapter } from '../acp/adapter.js'
import { offeredModels } from '../acp/models.js'
import { ACP_CAPABILITIES, type AcpProfile } from '../acp/profile.js'
import type { ToolRecords } from '../folder-records.js'
import { realOs } from '../../os/real.js'
import { openCodeDb, openCodeRecords, openCodeRunning } from './folder-records.js'
import { readsRepoFiles, type DetectResult } from '../contract.js'
import { readOpenCodeConfigs } from './config-files.js'
import { deleteOpenCodeConversation } from './conversation-delete.js'
import { presetEnv } from './config.js'
import { findOpenCode } from './install.js'
import { openCodeRefusal } from './refusal.js'
import { OPENCODE_SURFACE } from './surface.js'
import { readOpenCodeCall } from './tool-call.js'
import { openCodeUsageReader } from './usage.js'
import { readChatGptLimits } from './chatgpt-limits.js'
import { readCopilotLimits } from './copilot-limits.js'
import { openCodeProviderLimits } from './provider-limits.js'
import { readOpenCodeSignIns } from './sign-ins.js'
import { execText } from '../../os/exec.js'
import { xdgDataFile } from '../../os.js'
import { OPENCODE_AUTH_FILE } from './usage-contract.js'
import { dataRoot } from '../../data-dir.js'
import { keptFor } from '../kept-for.js'

/**
 * What OpenCode through ACP can keep (docs/plans/acp-adapter.md §7), measured on 1.19.4. Its `usage_update` is the
 * context in tokens and the model's window, so the share is exact. Every preset, through its inline config
 * (`config.ts`), which reads the person's own (`config-files.ts`). Nothing keeps it from running a project's own plugin
 * code (its switches for the project's files still import plugins, #2592), so trusted projects only; as the Assistant it
 * runs the Assistant folder's plugins, a risk the owner accepted (docs/security-boundaries/project-trust.md, #2712). A
 * second prompt during a turn is folded into it (measured), so input waits for the turn's end instead
 * (`midTurnInput: false`, the core's queue).
 */
const CAPABILITIES: AdapterCapabilities = {
  ...ACP_CAPABILITIES,
  // It shows the model an MCP server's `initialize` instructions (scripts/probe-acp-mcp-instructions.mts, measured on 1.19.4)
  instructionChannel: 'server',
}

const DESCRIPTOR: ToolDescriptor = {
  name: 'opencode',
  label: 'OpenCode',
  mark: 'O',
  install: 'npm i -g opencode-ai (or: curl -fsSL https://opencode.ai/install | bash)',
  login: 'opencode auth login',
}

/** `opencode --version` is a cold start of a large binary (~1 s): one answer is reused this long */
const VERSION_FOR_MS = 60_000

export type OpenCodeProfileDeps = {
  /** The installed CLI's version (`opencode --version`) when not given */
  version?: () => Promise<string | null>
}

export function openCodeProfile(deps: OpenCodeProfileDeps = {}): AcpProfile {
  const localUsage = openCodeUsageReader(async (timeout) => {
    const l = findOpenCode()
    if (!l) throw new Error('OpenCode not found')
    const r = await execText(l.command, [...l.args, 'stats'], { timeoutMs: timeout, maxBuffer: 1024 * 1024 })
    return r.stdout
  })
  const authFile = xdgDataFile(OPENCODE_AUTH_FILE)
  const listUsage = openCodeProviderLimits({
    signIns: () => readOpenCodeSignIns(authFile, (path) => realOs().files.promises.readFile(path, 'utf8')),
    chatGpt: (now, signIn) => readChatGptLimits(now, signIn),
    copilot: (now, signIn) => readCopilotLimits(now, signIn),
    now: Date.now,
    log: (line) => console.error(line),
  })
  const version =
    deps.version ??
    keptFor(VERSION_FOR_MS, async (): Promise<string | null> => {
      const l = findOpenCode()
      return l ? await execText(l.command, [...l.args, '--version'], { timeoutMs: 20_000 }).then((r) => r.stdout.trim() || null, () => null) : null
    })
  const offered = offeredModels(realOs().paths.path.join(dataRoot(), 'acp-models', 'opencode.json'), version)
  return {
    descriptor: DESCRIPTOR,
    capabilities: CAPABILITIES,
    surface: OPENCODE_SURFACE,
    infersCompaction: true,
    // The menu is safe to offer: a pick never becomes the person's default. A new
    // `session/new`, in the same process or another, opened on the default again (measured on 1.19.4 and 2.4.2)
    shape: { refusalOf: openCodeRefusal, readCall: readOpenCodeCall, supportsModelOption: true, onConfigOptions: (options) => void offered.onConfigOptions(options) },
    listModels: () => offered.list(),
    listUsage,
    localUsage,
    async launch(opts) {
      const l = findOpenCode()
      if (!l) return null
      // A session that reads no folder's files (the Assistant, a coordinator): the folder's config and rules stay out, as Grok's folder trust keeps them; its plugins still load (project-trust.md)
      const own: Record<string, string> = readsRepoFiles(opts) ? {} : { OPENCODE_DISABLE_PROJECT_CONFIG: '1' }
      const env = { ...process.env, ...own }
      return { command: l.command, args: [...l.args, 'acp', '--print-logs', '--log-level', 'ERROR'], env: { ...own, ...presetEnv(opts.permissionPreset, env, readOpenCodeConfigs(opts.cwd, env)) } }
    },
    installedVersion: version,
    async detect(): Promise<DetectResult> {
      if (!findOpenCode()) return { tool: DESCRIPTOR.name, installed: false, loggedIn: false, detail: 'OpenCode not found (npm i -g opencode-ai)', setup: { state: 'not_installed', install: 'terminal', signIn: 'none' } }
      const v = await version()
      // Its own free models need no account (measured with no auth.json, 1.19.4 and 2.4.2), and a provider's key is the
      // person's OpenCode settings: no session is kept from starting for want of a login, so the line says what a login
      // adds (#2572). Not that free models work: their usage limit can refuse every turn while this is shown
      return { tool: DESCRIPTOR.name, installed: true, loggedIn: true, detail: `${v ? `opencode ${v}` : 'opencode'} · free models need no sign-in; run opencode auth login in a terminal to add providers`, setup: { state: 'ready', install: 'terminal', signIn: 'none' } }
    },
  }
}

/** OpenCode through the generic ACP adapter (docs/plans/acp-adapter.md) */
export class OpenCodeAdapter extends AcpAdapter {
  readonly tool = 'opencode'

  constructor() {
    super(openCodeProfile())
  }

  folderRecords(): ToolRecords {
    const os = realOs()
    return openCodeRecords(os, openCodeDb(os), () => openCodeRunning(os))
  }

  /** With its own CLI; the host's folder lends it no config (`OPENCODE_DISABLE_PROJECT_CONFIG`, as for the Assistant) */
  deleteExternalConversation(externalId: string): Promise<void> {
    return deleteOpenCodeConversation(externalId, async (args) => {
      const l = findOpenCode()
      if (!l) throw new Error('OpenCode not found')
      return execText(l.command, [...l.args, ...args], { timeoutMs: 30_000, env: { ...process.env, OPENCODE_DISABLE_PROJECT_CONFIG: '1' }, name: 'OpenCode' })
    })
  }
}
