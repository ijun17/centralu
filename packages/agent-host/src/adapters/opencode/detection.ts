import { errorMessage, type ToolDescriptor, type ToolSetup } from '@cc/protocol'
import { realOs } from '../../os/real.js'
import type { DetectResult } from '../contract.js'
import { ToolSignIn } from '../core/sign-in.js'
import { keptFor } from '../kept-for.js'
import { findOpenCode, installedOpenCode, unsupported } from './install.js'
import { startOpenCode, type OpenCodeStart } from './server.js'
import { OPENCODE_SIGN_IN_WAYS, openCodeSignIn } from './sign-in.js'

const KEPT_MS = 60_000

const READY: ToolSetup = { state: 'ready', install: 'terminal', signIn: 'none' }

export function openCodeDetection(descriptor: ToolDescriptor) {
  const { name, label } = descriptor
  const installed = keptFor(KEPT_MS, installedOpenCode)
  const started = keptFor(KEPT_MS, async (): Promise<OpenCodeStart | null> => {
    const launch = findOpenCode()
    if (!launch) return null
    const start = await startOpenCode(label, launch, realOs())
    start.imported.catch(() => started.forget())
    return start
  })
  const forget = () => {
    installed.forget()
    started.forget()
  }
  const usable = async () => {
    const install = await installed()
    const refused = install && unsupported(install.version)
    if (!refused) return install
    installed.forget()
    throw new Error(refused)
  }
  const ready = async () => {
    const install = await usable()
    if (install) await (await started())?.imported
    return install?.launch ?? null
  }
  const signIn = openCodeSignIn(label, () => findOpenCode())
  const setup = new ToolSignIn({ label, ways: OPENCODE_SIGN_IN_WAYS, run: (way, how) => signIn(way, how).finally(() => started.forget()) })
  setup.detected(READY)
  const detect = async (): Promise<DetectResult> => {
    const install = await usable().catch(errorMessage)
    if (!install || typeof install === 'string') {
      return setup.missing(descriptor, install ?? undefined)
    }
    const signIns = await started().then((start) => start?.signIns ?? [], () => [])
    const to = OPENCODE_SIGN_IN_WAYS.filter((w) => signIns.some((s) => s.integrationID === w.id && s.value.type === 'oauth')).map((w) => w.label)
    const detail = [`opencode ${install.version}`, ...(to.length > 0 ? [`signed in to ${to.join(', ')}`] : []), 'run opencode auth login in a terminal to add other providers'].join(' · ')
    return { tool: name, installed: true, loggedIn: true, detail, setup: setup.detected(READY), ...(signIns.length > 0 ? { signInStamp: signIns.map((s) => s.id).join(' ') } : {}) }
  }
  return { setup, detect, ready, forget, version: async () => (await installed())?.version ?? null }
}
