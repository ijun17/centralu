import type { ToolDescriptor, ToolSetup } from '@cc/protocol'
import { execText } from '../../os/exec.js'
import { realOs } from '../../os/real.js'
import type { DetectResult } from '../contract.js'
import { ToolSignIn } from '../core/sign-in.js'
import { keptFor } from '../kept-for.js'
import { findOpenCode } from './install.js'
import { OPENCODE_SIGN_IN_WAYS, openCodeSignIn, signedInWays } from './sign-in.js'

const VERSION_FOR_MS = 60_000

const READY: ToolSetup = { state: 'ready', install: 'terminal', signIn: 'none' }

const readVersion = async (): Promise<string | null> => {
  const l = findOpenCode()
  return l ? await execText(l.command, [...l.args, '--version'], { timeoutMs: 20_000 }).then((r) => r.stdout.trim() || null, () => null) : null
}

export function openCodeDetection({ name, label }: ToolDescriptor, authFile: string, givenVersion?: () => Promise<string | null>) {
  const kept = keptFor(VERSION_FOR_MS, readVersion)
  const version = givenVersion ?? kept
  const setup = new ToolSignIn({ label, ways: OPENCODE_SIGN_IN_WAYS, run: openCodeSignIn(label, () => findOpenCode()) })
  setup.detected(READY)
  const signedIn = () => realOs().files.promises.readFile(authFile, 'utf8').then(signedInWays, () => [])
  const detect = async (): Promise<DetectResult> => {
    if (!findOpenCode()) return { tool: name, installed: false, loggedIn: false, detail: 'OpenCode not found (npm i -g opencode-ai)', setup: setup.detected({ ...READY, state: 'not_installed' }) }
    const [v, to] = await Promise.all([version(), signedIn()])
    const detail = [v ? `opencode ${v}` : 'opencode', ...(to.length > 0 ? [`signed in to ${to.join(', ')}`] : []), 'run opencode auth login in a terminal to add other providers'].join(' · ')
    return { tool: name, installed: true, loggedIn: true, detail, setup: setup.detected(READY) }
  }
  return { setup, detect, version, readVersion, forgetVersion: () => kept.forget() }
}
