import type { AdapterCapabilities, ToolDescriptor } from '@cc/protocol'
import { AcpAdapter } from '../acp/adapter.js'
import { offeredModels } from '../acp/models.js'
import { ACP_CAPABILITIES, type AcpProfile } from '../acp/profile.js'
import type { ToolRecords } from '../folder-records.js'
import { realOs } from '../../os/real.js'
import { openCodeDb, openCodeRecords, openCodeRunning } from './folder-records.js'
import type { DetectResult } from '../contract.js'
import { readOpenCodeConfigs } from './config-files.js'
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

/**
 * What OpenCode through ACP can keep (docs/plans/acp-adapter.md §7), measured on 1.19.4. Its `usage_update` is the
 * context in tokens and the model's window, so the share is exact. Every preset, through its inline config
 * (`config.ts`), which reads the person's own (`config-files.ts`). Nothing keeps it from running a project's own plugin
 * code (its switches for the project's files still import plugins, #2592), so trusted projects only. It takes no system
 * prompt, so its role text leads the first prompt (`rolePrompt`, measured kept on a later turn and through its `/compact`; an
 * `instructions` file in its config was not followed on the first turn). A second prompt during a turn is folded into it (measured), so input waits for
 * the turn's end instead (`midTurnInput: false`, the core's queue).
 */
const CAPABILITIES: AdapterCapabilities = {
  ...ACP_CAPABILITIES,
  roleText: true,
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
  let known: { at: number; version: string | null } | null = null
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
    (async (): Promise<string | null> => {
      if (known && Date.now() - known.at < VERSION_FOR_MS) return known.version
      const l = findOpenCode()
      const v = l ? await execText(l.command, [...l.args, '--version'], { timeoutMs: 20_000 }).then((r) => r.stdout.trim() || null, () => null) : null
      known = { at: Date.now(), version: v }
      return v
    })
  const offered = offeredModels(realOs().paths.path.join(dataRoot(), 'acp-models', 'opencode.json'), version)
  return {
    descriptor: DESCRIPTOR,
    capabilities: CAPABILITIES,
    rolePrompt: true,
    surface: OPENCODE_SURFACE,
    infersCompaction: true,
    // The menu is safe to offer: unlike Cursor's (acp-adapter.md §0.2), a pick never becomes the person's default. A new
    // `session/new`, in the same process or another, opened on the default again (measured on 1.19.4 and 2.4.2)
    shape: { refusalOf: openCodeRefusal, readCall: readOpenCodeCall, supportsModelOption: true, onConfigOptions: (options) => void offered.onConfigOptions(options) },
    listModels: () => offered.list(),
    listUsage,
    // `session/fork` (unstable) copies the conversation in its store under a new id, the original untouched (its 1.19.4 bundle)
    forks: true,
    localUsage,
    async launch(opts) {
      const l = findOpenCode()
      return l ? { command: l.command, args: [...l.args, 'acp', '--print-logs', '--log-level', 'ERROR'], env: presetEnv(opts.permissionPreset, process.env, readOpenCodeConfigs(opts.cwd, process.env)) } : null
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
}
