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

type AccountRead = { loggedIn: boolean | null; fingerprint: string | null; expiresAt?: string }

async function readAccount(bin: ToolLaunch): Promise<AccountRead> {
  const said = await execText(bin.command, [...bin.args, 'auth', 'status', '--json'], { timeoutMs: 5000 }).then((r) => r.stdout, (e: unknown) => str(asObj(e).stdout))
  const status = jsonObject(said)
  const { loggedIn } = status
  return { loggedIn: typeof loggedIn === 'boolean' ? loggedIn : null, fingerprint: accountFingerprint(status), ...(str(status.loginExpiresAt) ? { expiresAt: str(status.loginExpiresAt) } : {}) }
}

export class ClaudeAccount {
  readonly setup: ToolSignIn
  private cached: AccountRead | null = null

  constructor(private readonly launch: () => Promise<ToolLaunch>) {
    this.setup = new ToolSignIn({ label: CLAUDE_DESCRIPTOR.label, ways: CLAUDE_SIGN_IN_WAYS, run: claudeSignIn(launch, () => this.forget()) })
  }

  async detect(): Promise<DetectResult> {
    const path = whichTool('claude')
    try {
      let launch: ToolLaunch
      try {
        launch = await this.launch()
      } catch (err) {
        if (!(err instanceof ClaudePlaceholderError)) throw err
        return this.setup.missing(CLAUDE_DESCRIPTOR, err.message)
      }
      const { stdout } = await execText(launch.command, [...launch.args, '--version'], { timeoutMs: 5000 })
      const version = `${stdout.trim()} · ${path ?? 'PATH'}`
      const { loggedIn, expiresAt } = this.cached = await readAccount(launch)
      return this.setup.installed('claude', version, loggedIn ?? true, expiresAt)
    } catch {
      return this.setup.missing(CLAUDE_DESCRIPTOR)
    }
  }

  async read(): Promise<AccountRead> {
    return (this.cached ??= await this.launch().then(readAccount).catch(() => ({ loggedIn: null, fingerprint: null })))
  }

  forget(): void {
    this.cached = null
  }
}
