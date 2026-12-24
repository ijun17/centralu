import { setupOfDetection } from '@cc/protocol'
import { whichTool } from '../../env-path.js'
import { asObj, jsonObject, str } from '../../kernel/json-value.js'
import { execText } from '../../os/exec.js'
import type { ToolLaunch } from '../../tool-launch.js'
import type { DetectResult } from '../contract.js'
import { ToolSignIn } from '../core/sign-in.js'
import { CLAUDE_DESCRIPTOR } from './descriptor.js'
import { ClaudePlaceholderError } from './exe-link.js'
import { CLAUDE_SIGN_IN_WAYS, claudeSignIn } from './sign-in.js'
import { accountFingerprint } from './usage.js'

type AccountRead = { loggedIn: boolean | null; fingerprint: string | null }

const ACCOUNT_CACHE_MS = 60_000

async function readAccount(bin: ToolLaunch): Promise<AccountRead> {
  const said = await execText(bin.command, [...bin.args, 'auth', 'status', '--json'], { timeoutMs: 5000 }).then((r) => r.stdout, (e: unknown) => str(asObj(e).stdout))
  const status = jsonObject(said)
  const { loggedIn } = status
  return { loggedIn: typeof loggedIn === 'boolean' ? loggedIn : null, fingerprint: accountFingerprint(status) }
}

export class ClaudeAccount {
  readonly setup: ToolSignIn
  private cached: { value: AccountRead; at: number } | null = null

  constructor(
    private readonly launch: () => Promise<ToolLaunch>,
    changed: () => void,
  ) {
    const signedIn = () => {
      this.cached = null
      changed()
    }
    this.setup = new ToolSignIn({ label: CLAUDE_DESCRIPTOR.label, ways: CLAUDE_SIGN_IN_WAYS, run: claudeSignIn(launch, signedIn) })
  }

  async detect(): Promise<DetectResult> {
    const path = whichTool('claude')
    try {
      let launch: ToolLaunch
      try {
        launch = await this.launch()
      } catch (err) {
        if (!(err instanceof ClaudePlaceholderError)) throw err
        return this.notInstalled(err.message)
      }
      const { stdout } = await execText(launch.command, [...launch.args, '--version'], { timeoutMs: 5000 })
      const version = `${stdout.trim()} · ${path ?? 'PATH'}`
      const loggedIn = (await readAccount(launch)).loggedIn ?? true
      return {
        tool: 'claude',
        installed: true,
        loggedIn,
        detail: loggedIn ? version : `${version} · login required`,
        setup: this.setup.detected(setupOfDetection(true, loggedIn)),
      }
    } catch {
      return this.notInstalled('claude CLI not found (check with `which claude` in a terminal)')
    }
  }

  private notInstalled(detail: string): DetectResult {
    return { tool: 'claude', installed: false, loggedIn: false, detail, setup: this.setup.detected(setupOfDetection(false, false)) }
  }

  async read(): Promise<AccountRead> {
    if (this.cached && Date.now() - this.cached.at < ACCOUNT_CACHE_MS) return this.cached.value
    const value = await this.launch().then(readAccount).catch(() => ({ loggedIn: null, fingerprint: null }))
    this.cached = { value, at: Date.now() }
    return value
  }
}
