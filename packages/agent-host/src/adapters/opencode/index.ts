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
import { whichTool } from '../../env-path.js'
import { execText } from '../../os/exec.js'
import { xdgDataFile } from '../../os.js'
import { OPENCODE_AUTH_FILE } from './usage-contract.js'
import { dataRoot } from '../../data-dir.js'
import { keptFor } from '../kept-for.js'
import { updateItself } from '../self-update.js'

const CAPABILITIES: AdapterCapabilities = {
  ...ACP_CAPABILITIES,
  instructionChannel: 'server',
}

const DESCRIPTOR: ToolDescriptor = {
  name: 'opencode',
  label: 'OpenCode',
  mark: 'O',
  install: 'npm i -g opencode-ai (or: curl -fsSL https://opencode.ai/install | bash)',
  login: 'opencode auth login',
}

const VERSION_FOR_MS = 60_000

export type OpenCodeProfileDeps = {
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
  const readVersion = async (): Promise<string | null> => {
    const l = findOpenCode()
    return l ? await execText(l.command, [...l.args, '--version'], { timeoutMs: 20_000 }).then((r) => r.stdout.trim() || null, () => null) : null
  }
  const kept = keptFor(VERSION_FOR_MS, readVersion)
  const version = deps.version ?? kept
  const offered = offeredModels(realOs().paths.path.join(dataRoot(), 'acp-models', 'opencode.json'), version)
  return {
    descriptor: DESCRIPTOR,
    capabilities: CAPABILITIES,
    surface: OPENCODE_SURFACE,
    infersCompaction: true,
    shape: { refusalOf: openCodeRefusal, readCall: readOpenCodeCall, supportsModelOption: true, onConfigOptions: offered.onConfigOptions, newSession: offered.newSession },
    listModels: () => offered.list(),
    listUsage,
    localUsage,
    async launch(opts) {
      const l = findOpenCode()
      if (!l) return null
      const own: Record<string, string> = readsRepoFiles(opts) ? {} : { OPENCODE_DISABLE_PROJECT_CONFIG: '1' }
      const env = { ...process.env, ...own }
      return { command: l.command, args: [...l.args, 'acp', '--print-logs', '--log-level', 'ERROR'], env: { ...own, ...presetEnv(opts.permissionPreset, env, readOpenCodeConfigs(opts.cwd, env)) } }
    },
    installedVersion: version,
    npm: { package: 'opencode-ai', path: () => whichTool('opencode'), notWithPnpm: 'it leaves a copy installed with pnpm unable to start' },
    async update(run) {
      const l = findOpenCode()
      if (!l) return null
      const why = await updateItself({ launch: { command: l.command, args: [...l.args, 'upgrade'] }, run, version: readVersion, failedAnyway: /Upgrade failed.*|Couldn't check for updates.*/ })
      kept.forget()
      return why
    },
    async detect(): Promise<DetectResult> {
      if (!findOpenCode()) return { tool: DESCRIPTOR.name, installed: false, loggedIn: false, detail: 'OpenCode not found (npm i -g opencode-ai)', setup: { state: 'not_installed', install: 'terminal', signIn: 'none' } }
      const v = await version()
      return { tool: DESCRIPTOR.name, installed: true, loggedIn: true, detail: `${v ? `opencode ${v}` : 'opencode'} · free models need no sign-in; run opencode auth login in a terminal to add providers`, setup: { state: 'ready', install: 'terminal', signIn: 'none' } }
    },
  }
}

export class OpenCodeAdapter extends AcpAdapter {
  readonly tool = 'opencode'

  constructor() {
    super(openCodeProfile())
  }

  folderRecords(): ToolRecords {
    const os = realOs()
    return openCodeRecords(os, openCodeDb(os), () => openCodeRunning(os))
  }

  deleteExternalConversation(externalId: string): Promise<void> {
    return deleteOpenCodeConversation(externalId, async (args) => {
      const l = findOpenCode()
      if (!l) throw new Error('OpenCode not found')
      return execText(l.command, [...l.args, ...args], { timeoutMs: 30_000, env: { ...process.env, OPENCODE_DISABLE_PROJECT_CONFIG: '1' }, name: 'OpenCode' })
    })
  }
}
