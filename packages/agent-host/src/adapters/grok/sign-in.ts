import type { ToolSignInWay } from '@cc/protocol'
import type { Os } from '../../os/port.js'
import { runSignInCommand } from '../core/sign-in-command.js'
import { httpsPage, type SignInHow, type SignInRunner } from '../core/sign-in.js'
import { findGrok } from './install.js'

export const GROK_PAGE_HOST = 'accounts.x.ai'

export const GROK_SIGN_IN_WAYS = [
  { id: 'xai', label: 'xAI account', needs: 'browser' },
  { id: 'xai-code', label: 'xAI account with a code', needs: 'code' },
] as const satisfies readonly ToolSignInWay[]

export function grokSignIn(label: string, os: Pick<Os, 'env' | 'paths' | 'files' | 'tools'>): SignInRunner {
  return async (way, { signal, show }) => {
    const launch = findGrok(os)
    if (!launch) throw new Error(`${label} could not be found`)
    const withCode = way === 'xai-code'
    const command = { command: launch.command, args: [...launch.args, 'login', withCode ? '--device-auth' : '--oauth'], cwd: os.env.home, env: os.env.all() }
    await runSignInCommand(label, command, signal, withCode ? showDeviceCode(show) : undefined)
  }
}

function showDeviceCode(show: SignInHow['show']): (line: string) => void {
  return (line) => {
    const page = httpsPage(line, (host) => host === GROK_PAGE_HOST)
    const code = page?.searchParams.get('user_code')
    if (page && code) show({ url: page.toString(), code })
  }
}
