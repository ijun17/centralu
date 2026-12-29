import { errorMessage, setupOfDetection, type AdapterCapabilities, type ToolDescriptor } from '@cc/protocol'
import { dataRoot } from '../../data-dir.js'
import { execText } from '../../os/exec.js'
import { realOs } from '../../os/real.js'
import { AcpAdapter } from '../acp/adapter.js'
import { acpSignedOut } from '../acp/failure.js'
import { offeredModels } from '../acp/models.js'
import { ACP_CAPABILITIES, type AcpProfile } from '../acp/profile.js'
import type { AgentProcess, AgentSpawnSpec, DetectResult } from '../contract.js'
import { agentTextOf } from '../contract/agent-text.js'
import { REPORTS_FOLDER } from '../contract/system-prompt.js'
import { CENTRALU_MCP_NAME } from '../contract/tool-contract.js'
import { updateCli } from '../core/installed-cli.js'
import { ToolSignIn } from '../core/sign-in.js'
import { toolNotInstalled } from '../core/tool-process.js'
import { keptFor } from '../kept-for.js'
import { AGY_ACP_ARGS, agySignedIn, findAgy, installedAgy, oldConversations, tooOld, type AgyOs } from './install.js'
import { agyChildOfStep, agyChildPrompt, agyMcpCall, agyPictures, agyQuestions, readAgyCall } from './shape.js'
import { AGY_SIGN_IN_WAYS, agySignIn } from './sign-in.js'
import { AGY_SURFACE } from './surface.js'
import { agyUsageSnapshot } from './usage.js'

const CAPABILITIES: AdapterCapabilities = {
  ...ACP_CAPABILITIES,
  instructionChannel: 'developer',
  subagentTool: 'invoke_subagent',
  midTurnInput: true,
  sleep: true,
}

const DESCRIPTOR: ToolDescriptor = {
  name: 'antigravity',
  label: 'Antigravity',
  mark: 'A',
  install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash (Windows: irm https://antigravity.google/cli/install.ps1 | iex)',
  login: 'agy login',
}

const INSTALL_FOR_MS = 60_000

export type AgyProfileDeps = { os?: AgyOs; dataDir?: string; reportsFolder?: string }

export function antigravityProfile(deps: AgyProfileDeps = {}): AcpProfile {
  const os = deps.os ?? realOs()
  const dataDir = deps.dataDir ?? dataRoot()
  const { label } = DESCRIPTOR
  const installed = keptFor(INSTALL_FOR_MS, () => installedAgy(os))
  const version = async () => (await installed())?.version ?? null
  const usable = async () => {
    const install = await installed()
    const refused = install && tooOld(install.version)
    if (refused) {
      installed.forget()
      throw new Error(refused)
    }
    return install
  }
  const offered = offeredModels(os.paths.path.join(dataDir, 'acp-models', 'antigravity.json'), version)
  const setup = new ToolSignIn({ label, ways: AGY_SIGN_IN_WAYS, run: agySignIn(label, os) })
  return {
    descriptor: DESCRIPTOR,
    setup,
    capabilities: CAPABILITIES,
    surface: AGY_SURFACE,
    async launch() {
      const install = await usable()
      if (!install) return null
      return { command: install.launch.command, args: [...install.launch.args, ...AGY_ACP_ARGS], env: oldConversations(dataDir, os) }
    },
    installedVersion: version,
    update: (run) => updateCli(findAgy(os), () => installedAgy(os), run).finally(() => installed.forget()),
    shape: {
      readCall: readAgyCall,
      mcpCallOf: agyMcpCall,
      questionsOf: agyQuestions,
      childPrompt: agyChildPrompt,
      childOfStep: agyChildOfStep,
      picturesOf: (call) => agyPictures(call, os.paths),
      joinedPromptTakesOver: true,
      clientCapabilities: { elicitation: { form: {} } },
      supportsModelOption: true,
      reportsFolder: deps.reportsFolder ?? REPORTS_FOLDER,
      onConfigOptions: (options) => offered.onConfigOptions(options),
      sessionMeta: (opts) => {
        const tools = !!(opts.centraluTools && opts.centraluBridge)
        const append = agentTextOf(opts, tools)
        const own = { ...(append ? { systemPrompt: { append } } : {}), ...(tools ? { eagerMcpServers: [CENTRALU_MCP_NAME] } : {}) }
        return Object.keys(own).length ? { antigravity: own } : undefined
      },
    },
    listModels: () => offered.list(),
    usageReadStartsAProcess: true,
    async listUsage() {
      const install = await usable()
      if (!install) throw toolNotInstalled(label, DESCRIPTOR.install)
      const said = await execText(install.launch.command, [...install.launch.args, 'usage', '--json'], { timeoutMs: 20_000, name: label }, os).catch(async (e: unknown) => {
        throw (await agySignedIn(install.launch, os)) === false ? acpSignedOut(DESCRIPTOR) : e
      })
      return agyUsageSnapshot(said.stdout)
    },
    async detect(): Promise<DetectResult> {
      const install = await usable().catch(errorMessage)
      if (!install || typeof install === 'string') {
        return { tool: DESCRIPTOR.name, installed: false, loggedIn: false, detail: install ?? 'Antigravity not found (install it from https://antigravity.google/cli)', setup: setup.detected(setupOfDetection(false, false)) }
      }
      const signedIn = await agySignedIn(install.launch, os)
      const loggedIn = signedIn !== false
      return { tool: DESCRIPTOR.name, installed: true, loggedIn, detail: loggedIn ? `agy ${install.version}` : `agy ${install.version} · login required`, setup: setup.detected(setupOfDetection(true, signedIn)) }
    },
  }
}

export class AntigravityAdapter extends AcpAdapter {
  readonly tool = 'antigravity'

  constructor(profile: AcpProfile = antigravityProfile(), spawn?: (spec: AgentSpawnSpec) => AgentProcess) {
    super(profile, spawn)
  }
}
