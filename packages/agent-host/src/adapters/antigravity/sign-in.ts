import { z } from 'zod'
import type { AgentProcess, AgentSpawnSpec } from '../contract.js'
import { AcpConnection, AUTH_REQUIRED, METHOD_NOT_FOUND, RpcError } from '../acp/connection.js'
import { startToolProcess } from '../core/tool-process.js'
import { lineSplitter } from '../../transport/json-lines.js'
import { asObj } from '../../kernel/json-value.js'
import type { Platform } from '../../os.js'
import { browserFolder, openInBrowser, type AgyHome, type HelperPlaces } from './agent-files.js'
import { InstallFailure } from './failure.js'
import { agyLaunch } from './launch.js'
import { AGY_RELEASE, type AgyArchive } from './release.js'
import { agyStderrLine } from './shape.js'

const SIGN_IN_TIMEOUT_MS = 330_000

export type SignInResult = { plan: { name: string; upgradeUri?: string } | null }

export type SignInDeps = {
  spawn?: (spec: AgentSpawnSpec) => AgentProcess
  openUrl?: (url: string) => void
  platform?: Platform
  helperPlaces?: HelperPlaces
  timeoutMs?: number
}

const Tier = z.looseObject({ name: z.string(), upgradeUri: z.string().nullish() })
const AuthResult = z.looseObject({ _meta: z.looseObject({ antigravity: z.looseObject({ tier: Tier.nullish() }).nullish() }).nullish() }).nullish()

const URL_LINE = /Open the following link to authenticate the ACP server:\s*(\S+)/

export function signInUrl(raw: string): string | null {
  try {
    const url = new URL(raw.trim())
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') return null
    if (url.hostname !== 'google.com' && !url.hostname.endsWith('.google.com')) return null
    return url.toString()
  } catch {
    return null
  }
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

export function googleAuthorizeUrl(raw: string): URL | null {
  const url = signInUrl(raw)
  if (!url) return null
  const parsed = new URL(url)
  return parsed.hostname === 'accounts.google.com' && parsed.pathname === '/o/oauth2/v2/auth' ? parsed : null
}

export function agentSignInUrl(raw: string): string | null {
  const parsed = googleAuthorizeUrl(raw)
  if (!parsed) return null
  const url = parsed.toString()
  const one = (name: string) => {
    const all = parsed.searchParams.getAll(name)
    return all.length === 1 ? (all[0] ?? null) : null
  }
  if (one('response_type') !== 'code' || one('client_id') !== AGY_RELEASE.oauthClient) return null
  try {
    const back = new URL(one('redirect_uri') ?? '')
    if (back.protocol !== 'http:' || !LOOPBACK.has(back.hostname) || back.username !== '' || back.password !== '') return null
  } catch {
    return null
  }
  return url
}

export async function runSignIn(home: AgyHome, archive: AgyArchive, signal: AbortSignal, deps: SignInDeps = {}): Promise<SignInResult> {
  const folder = await browserFolder(home, deps.platform, deps.helperPlaces)
  if (folder.browser === '') {
    console.error(`[Antigravity] sign-in refused: ${folder.why}`)
    throw new InstallFailure('failed', `Antigravity cannot sign in: ${folder.why}`)
  }
  const openUrl = deps.openUrl ?? ((url: string) => openInBrowser(url, deps.platform))
  let opened = false
  const offer = (raw: string) => {
    if (opened) return
    const url = agentSignInUrl(raw)
    if (!url) {
      console.error('[Antigravity] the sign-in was handed an address that is not its own login request; not opened')
      return
    }
    opened = true
    openUrl(url)
  }
  let conn: AcpConnection | undefined
  const abort = () => void conn?.dispose(500)
  signal.addEventListener('abort', abort, { once: true })
  try {
    if (signal.aborted) throw new InstallFailure('cancelled', 'The sign-in was cancelled')
    const launch = agyLaunch(home, archive, folder)
    const spec: AgentSpawnSpec = { ...launch, cwd: home.root, env: { ...process.env, ...launch.env } }
    const proc = startToolProcess(spec, deps.spawn ? { spawn: deps.spawn } : {})
    const lines = lineSplitter((line) => {
      const m = URL_LINE.exec(line)
      if (m?.[1]) offer(m[1])
    })
    proc.stderr?.on('data', (chunk: Buffer | string) => lines.push(chunk))
    folder.watch(offer)
    conn = new AcpConnection(
      proc,
      {
        onNotification: () => {},
        onRequest: async (_id, method) => {
          throw new RpcError(METHOD_NOT_FOUND, `Method not found: ${method}`)
        },
        onExit: () => {},
      },
      'Antigravity sign-in',
      agyStderrLine,
    )
    await conn.request('initialize', { protocolVersion: 1, clientInfo: { name: 'centralu', version: '1' }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } }, 60_000)
    const answer = AuthResult.parse(await conn.request('authenticate', { methodId: 'oauth-personal' }, deps.timeoutMs ?? SIGN_IN_TIMEOUT_MS))
    const tier = answer?._meta?.antigravity?.tier
    return { plan: tier ? { name: tier.name, ...(tier.upgradeUri ? { upgradeUri: tier.upgradeUri } : {}) } : null }
  } catch (err) {
    throw signInFailure(err, signal)
  } finally {
    signal.removeEventListener('abort', abort)
    await conn?.dispose(1000).catch(() => {})
    await folder.remove()
  }
}

export function signInFailure(err: unknown, signal: AbortSignal): InstallFailure {
  if (err instanceof InstallFailure) return err
  if (signal.aborted) return new InstallFailure('cancelled', 'The sign-in was cancelled')
  const timedOut = new InstallFailure('timed_out', 'Sign-in timed out: the browser did not finish within 5 minutes')
  if (err instanceof RpcError) {
    if (AUTH_FLOW_TIMED_OUT.test(err.message)) return timedOut
    if (err.code === AUTH_REQUIRED && asObj(err.data).reason === 'onboarding_failed') {
      const verify = VERIFY_URL.exec(err.message)?.[1]
      const url = verify ? signInUrl(verify) : null
      return new InstallFailure('ineligible', 'Google did not set up Antigravity for this account', url ?? undefined)
    }
    return new InstallFailure('failed', `Antigravity's sign-in failed: ${scrubbed(err.message)}`)
  }
  const message = err instanceof Error ? err.message : String(err)
  if (/^No response for authenticate$/.test(message)) return timedOut
  return new InstallFailure('failed', `Antigravity's sign-in failed: ${scrubbed(message)}`)
}

const VERIFY_URL = /Verification URL:\s*(\S+)/i

const AUTH_FLOW_TIMED_OUT = /Timed out waiting for the authentication flow/i

function scrubbed(text: string): string {
  return text.replace(/https?:\/\/\S+/gi, '(address)').replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '(email)')
}
