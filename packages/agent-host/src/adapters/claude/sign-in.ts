import type { ToolSignInWay } from '@cc/protocol'
import { realOs } from '../../os/real.js'
import type { ToolLaunch } from '../../tool-launch.js'
import { runSignInCommand } from '../core/sign-in-command.js'
import type { SignInRunner } from '../core/sign-in.js'
import { CLAUDE_DESCRIPTOR } from './descriptor.js'

export const CLAUDE_SIGN_IN_WAYS = [
  { id: 'claudeai', label: 'Claude subscription', needs: 'browser' },
  { id: 'console', label: 'Anthropic Console', needs: 'browser' },
  { id: 'sso', label: 'Single sign-on (SSO)', needs: 'browser' },
] as const satisfies readonly ToolSignInWay[]

export function claudeSignIn(launch: () => Promise<ToolLaunch>, signedIn: () => void): SignInRunner {
  return async (way, { signal }) => {
    const { command, args } = await launch()
    signal.throwIfAborted()
    const { env } = realOs()
    await runSignInCommand(CLAUDE_DESCRIPTOR.label, { command, args: [...args, 'auth', 'login', `--${way}`], cwd: env.home, env: env.all() }, signal)
    signedIn()
  }
}
