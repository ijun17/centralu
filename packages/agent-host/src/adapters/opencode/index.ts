import type { AdapterCapabilities, ToolDescriptor } from '@cc/protocol'
import { AcpAdapter } from '../acp/adapter.js'
import { offeredModels } from '../acp/models.js'
import { ACP_CAPABILITIES, type AcpProfile } from '../acp/profile.js'
import type { ToolRecords } from '../../lifecycle/folder-records.js'
import { realOs } from '../../os/real.js'
import { openCodeDb, openCodeRecords, openCodeRunning } from './folder-records.js'
import { readsRepoFiles } from '../contract.js'
import { deleteOpenCodeConversation } from './conversation-delete.js'
import { openCodeDetection } from './detection.js'
import { findOpenCode, installedOpenCode } from './install.js'
import { configWithPlugin } from './plugin.js'
import { OPENCODE_BACKGROUND, OPENCODE_JOIN, OPENCODE_CLIENT, OPENCODE_OWN_NOTIFICATIONS, openCodeChildPrompt, openCodeFailure, openCodeMcpCall, openCodeTurn, openCodeUpdate, readOpenCodeCall } from './shape.js'
import { OPENCODE_SURFACE } from './surface.js'
import { openCodeUsageReader } from './usage.js'
import { whichTool } from '../../env-path.js'
import { execText } from '../../os/exec.js'
import { dataRoot } from '../../data-dir.js'
import { toolNotInstalled } from '../core/tool-process.js'
import { updateItself } from '../self-update.js'

const CAPABILITIES: AdapterCapabilities = {
  ...ACP_CAPABILITIES,
  instructionChannel: 'server',
  backgroundTasks: true,
  midTurnInput: true,
  sleep: true,
}

const DESCRIPTOR: ToolDescriptor = {
  name: 'opencode',
  label: 'OpenCode',
  mark: 'O',
  install: 'npm i -g @opencode/cli (or: curl -fsSL https://opencode.ai/v2/install | bash)',
  login: 'opencode auth login',
}

export type OpenCodeProfileDeps = {
  version?: () => Promise<string | null>
  detection?: ReturnType<typeof openCodeDetection>
}

export function openCodeProfile(deps: OpenCodeProfileDeps = {}): AcpProfile {
  const { setup, detect, ready, forget, version: found } = deps.detection ?? openCodeDetection(DESCRIPTOR)
  const version = deps.version ?? found
  const localUsage = openCodeUsageReader(async (timeout) => {
    const launch = await ready()
    if (!launch) throw toolNotInstalled(DESCRIPTOR)
    const { command, args } = launch
    return (await execText(command, [...args, 'stats', '--all', '--json', '--standalone'], { timeoutMs: timeout, maxBuffer: 4 * 1024 * 1024 })).stdout
  })
  const offered = offeredModels(realOs().paths.path.join(dataRoot(), 'acp-models', 'opencode.json'), version)
  return {
    descriptor: DESCRIPTOR,
    setup,
    capabilities: CAPABILITIES,
    surface: OPENCODE_SURFACE,
    shape: {
      readCall: readOpenCodeCall,
      mcpCallOf: openCodeMcpCall,
      childPrompt: openCodeChildPrompt,
      failureOf: openCodeFailure,
      clientCapabilities: OPENCODE_CLIENT,
      ownNotifications: OPENCODE_OWN_NOTIFICATIONS,
      ownUpdate: openCodeUpdate,
      background: OPENCODE_BACKGROUND,
      turnInLog: openCodeTurn,
      ownTurnStop: 'centralu-stop',
      joinBy: OPENCODE_JOIN,
      supportsModelOption: true,
      onConfigOptions: (options) => offered.onConfigOptions(options),
    },
    listModels: () => offered.list(),
    localUsage,
    async launch(opts) {
      const l = await ready()
      if (!l) return null
      const own: Record<string, string> = readsRepoFiles(opts) ? {} : { OPENCODE_DISABLE_PROJECT_CONFIG: '1' }
      return { command: l.command, args: [...l.args, 'acp', '--print-logs'], env: { OPENCODE_LOG_LEVEL: 'ERROR', ...own, ...configWithPlugin(realOs().env) } }
    },
    installedVersion: version,
    npm: { package: '@opencode/cli', path: () => whichTool('opencode'), since: '2.0.0' },
    async update(run) {
      const install = await installedOpenCode()
      if (!install) return null
      const { command, args } = install.launch
      const why = await updateItself({ launch: { command, args: [...args, 'upgrade'] }, run, version: async () => (await installedOpenCode())?.version ?? null, failedAnyway: /Upgrade failed.*|Couldn't check for updates.*/ })
      forget()
      return why
    },
    detect,
  }
}

export class OpenCodeAdapter extends AcpAdapter {
  readonly tool = 'opencode'

  constructor(private readonly detection = openCodeDetection(DESCRIPTOR)) {
    super(openCodeProfile({ detection }))
  }

  folderRecords(): ToolRecords {
    const os = realOs()
    return openCodeRecords(os, openCodeDb(os), () => openCodeRunning(os))
  }

  canDeleteConversations = () => findOpenCode() !== null

  deleteExternalConversation(externalId: string): Promise<void> {
    return deleteOpenCodeConversation(externalId, async (args) => {
      const l = await this.detection.ready()
      if (!l) throw toolNotInstalled(DESCRIPTOR)
      return execText(l.command, [...l.args, ...args], { timeoutMs: 30_000, env: { ...process.env, OPENCODE_DISABLE_PROJECT_CONFIG: '1' }, name: 'OpenCode' })
    })
  }
}
