import type { ToolSignInWay } from '@cc/protocol'
import type { Os } from '../../os/port.js'
import { runSignInCommand } from '../core/sign-in-command.js'
import type { SignInRunner } from '../core/sign-in.js'
import { findAgy } from './install.js'

export const AGY_SIGN_IN_WAYS = [{ id: 'google', label: 'Google account', needs: 'browser' }] as const satisfies readonly ToolSignInWay[]

export function agySignIn(label: string, os: Pick<Os, 'env' | 'paths' | 'files' | 'tools'>): SignInRunner {
  return async (_way, { signal }) => {
    const launch = findAgy(os)
    if (!launch) throw new Error(`${label} could not be found`)
    await runSignInCommand(label, { command: launch.command, args: [...launch.args, 'login'], cwd: os.env.home, env: os.env.all() }, signal)
  }
}
