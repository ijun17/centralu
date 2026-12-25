import { notSignedIn, type AdapterCapabilities, type ToolDescriptor, type UsageSnapshot } from '@cc/protocol'
import { dataRoot } from '../../data-dir.js'
import type { Platform } from '../../os.js'
import { rpcError } from '../../kernel/rpc-error.js'
import { agentTextOf } from '../contract/agent-text.js'
import { REPORTS_FOLDER } from '../contract/system-prompt.js'
import type { AgentProcess, AgentSpawnSpec, DetectResult } from '../contract.js'
import { AcpAdapter } from '../acp/adapter.js'
import { ACP_CAPABILITIES, type AcpProfile } from '../acp/profile.js'
import { toolNotInstalled } from '../core/tool-process.js'
import { agyAppFinder, agyHome, agyPlatformKey, browserFolder, findInstalledAgy, sweepSessionTemps, type AgyHome, type HelperPlaces } from './agent-files.js'
import { agyLaunch } from './launch.js'
import { AGY_RELEASE, KNOWN_AGY_RELEASES, type AgyArchive } from './release.js'
import { AgySetup, type AgySetupDeps } from './setup.js'
import { agyCentraluTool, agyStderrLine, isAgyQuestion, readAgyCall } from './shape.js'
import { agentSignInUrl, googleAuthorizeUrl } from './sign-in.js'
import { AGY_SURFACE } from './surface.js'
import { agyUsageSnapshot, readAgyUsage, type UsageReadDeps } from './usage.js'
import { toModelOptions } from '../acp/models.js'
import { listAgyModels, saveAgyModels } from './models.js'

const AGY_SUBAGENT_TOOL = 'invoke_subagent'

const CAPABILITIES: AdapterCapabilities = {
  ...ACP_CAPABILITIES,
  autoTitle: false,
  instructionChannel: 'developer',
  subagentTool: AGY_SUBAGENT_TOOL,
}

const DESCRIPTOR: ToolDescriptor = {
  name: 'antigravity',
  label: 'Antigravity',
  mark: 'A',
  install: "Install it from Antigravity's line in Centralu.",
  login: "Sign in with Google from Antigravity's line in Centralu.",
}

export type AgyProfileDeps = Partial<Pick<AgySetupDeps, 'appFound' | 'autoUpdate' | 'fetchRelease' | 'installIo' | 'signIn' | 'runSignIn' | 'runInstall'>> & {
  dataDir?: string
  platform?: Platform
  arch?: string
  helperPlaces?: HelperPlaces
  reportsFolder?: string
  usage?: Pick<UsageReadDeps, 'spawn' | 'timeoutMs'>
}

export type AgyProfile = AcpProfile & { readonly agySetup: AgySetup; readonly home: AgyHome; readonly archive: AgyArchive | null }

export function antigravityProfile(deps: AgyProfileDeps = {}): AgyProfile {
  const root = deps.dataDir ?? dataRoot()
  const baseHome = agyHome(root, AGY_RELEASE.version)
  const key = agyPlatformKey(deps.platform, deps.arch)
  const existing = key ? findInstalledAgy(baseHome, KNOWN_AGY_RELEASES, key) : null
  const initialVersion = existing?.version ?? AGY_RELEASE.version
  const initialArchive = existing?.archive ?? (key ? AGY_RELEASE.archives[key] : null)
  const initialHome = existing?.home ?? baseHome
  const setup = new AgySetup({
    home: initialHome,
    archive: initialArchive,
    version: initialVersion,
    platformKey: key,
    autoUpdate: true,
    appFound: agyAppFinder(deps.platform),
    ...deps,
  })
  const signedOut = () => {
    setup.noteSignedOut()
    return rpcError(notSignedIn(DESCRIPTOR, 'centralu'), 'not_logged_in')
  }
  let reading: Promise<UsageSnapshot> | null = null
  return {
    descriptor: DESCRIPTOR,
    capabilities: CAPABILITIES,
    surface: AGY_SURFACE,
    agySetup: setup,
    get home() { return setup.home },
    get archive() { return setup.archive },
    async launch(opts) {
      const archive = setup.archive
      const home = setup.home
      if (!archive || !setup.installed()) return null
      const folder = await browserFolder(home, deps.platform, deps.helperPlaces, opts.sessionId)
      if (folder.browser === '') {
        console.error(`[Antigravity] session refused: ${folder.why}`)
        throw rpcError(`Antigravity cannot start: ${folder.why}`, 'refused', { retryable: false, data: { reason: folder.refusal } })
      }
      return {
        ...agyLaunch(home, archive, folder),
        signInWanted: {
          watch: (wanted: () => void) =>
            folder.watch((text) => {
              if (agentSignInUrl(text)) return wanted()
              const other = googleAuthorizeUrl(text)
              console.error(
                other
                  ? "[Antigravity] a session's process asked for a Google sign-in with an OAuth client that is not the agent's; not opened, not taken for its sign-in"
                  : "[Antigravity] a command in a session asked for a browser; not opened (it is not the agent's sign-in)",
              )
            }),
          remove: () => folder.remove(),
        },
      }
    },
    sweepSessionFiles: (kept) => sweepSessionTemps(setup.home, kept),
    async installedVersion() {
      return setup.installed() ? setup.version : null
    },
    async detect(): Promise<DetectResult> {
      const now = setup.current()
      const installed = setup.installed()
      const loggedIn = now.state === 'ready'
      const detail = !setup.archive ? 'Not available on this system' : !installed ? 'Not installed' : loggedIn ? `antigravity-acp ${setup.version}` : `antigravity-acp ${setup.version} · sign-in required`
      return { tool: DESCRIPTOR.name, installed, loggedIn, detail, setup: now }
    },
    centraluToolOf: agyCentraluTool,
    shape: {
      readCall: readAgyCall,
      isQuestion: isAgyQuestion,
      editRunsAsNewCall: true,
      stderrLine: agyStderrLine,
      signedOut,
      supportsModelOption: true,
      interruptForInput: true,
      reportsFolder: deps.reportsFolder ?? REPORTS_FOLDER,
      onConfigOptions: (options) => {
        const models = toModelOptions(options)
        return models.length > 0 ? saveAgyModels(setup.home, models).catch(() => {}) : undefined
      },
      sessionMeta: (opts) => {
        const append = agentTextOf(opts, !!(opts.centraluTools && opts.centraluBridge))
        return append ? { antigravity: { systemPrompt: { append } } } : undefined
      },
    },
    listModels() {
      return listAgyModels(setup.home, setup.archive, setup, signedOut, DESCRIPTOR.label, DESCRIPTOR.install)
    },
    usageReadStartsAProcess: true,
    listUsage() {
      const archive = setup.archive
      const home = setup.home
      if (!archive || !setup.installed()) return Promise.reject(toolNotInstalled(DESCRIPTOR.label, DESCRIPTOR.install))
      if (setup.current().state !== 'ready') return Promise.reject(signedOut())
      reading ??= readAgyUsage(home, archive, signedOut, { platform: deps.platform, helperPlaces: deps.helperPlaces, ...deps.usage })
        .then((quota) => agyUsageSnapshot(quota, setup.current().plan?.name ?? null))
        .catch((err: unknown) => {
          console.error(`[usage] antigravity: ${err instanceof Error ? err.message : String(err)}`)
          throw err
        })
        .finally(() => {
          reading = null
        })
      return reading
    },
  }
}

export class AntigravityAdapter extends AcpAdapter {
  readonly tool = 'antigravity'
  override readonly setup: AgySetup

  constructor(profile: AgyProfile = antigravityProfile(), spawn?: (spec: AgentSpawnSpec) => AgentProcess) {
    super(profile, spawn)
    this.setup = profile.agySetup
  }

  override readonly update = async (): Promise<null> => {
    await this.setup.checkUpdate()
    return null
  }
}
