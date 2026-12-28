import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { ToolSignInWay } from '@cc/protocol'
import { asObj, jsonObject, str, tryParseJson } from '../../kernel/json-value.js'
import { lineSplitter } from '../../kernel/stream-text.js'
import { askHttpUntilAnswered } from '../../os/ask-http.js'
import type { Os } from '../../os/port.js'
import { realOs } from '../../os/real.js'
import { withTimeout } from '../../timing.js'
import type { ToolLaunch } from '../../tool-launch.js'
import { httpsPage, type SignInRunner } from '../core/sign-in.js'
import { startToolProcess, stopToolProcess } from '../core/tool-process.js'

export const OPENCODE_SIGN_IN_WAYS = [
  { id: 'openai', label: 'ChatGPT', needs: 'code' },
  { id: 'github-copilot', label: 'GitHub Copilot', needs: 'code' },
  { id: 'xai', label: 'SuperGrok', needs: 'code' },
] as const satisfies readonly ToolSignInWay[]

type Provider = { method: string; host: string; inputs?: Record<string, string> }

const PROVIDERS: Partial<Record<string, Provider>> = {
  openai: { method: 'ChatGPT Pro/Plus (headless)', host: 'auth.openai.com' },
  'github-copilot': { method: 'Login with GitHub Copilot', host: 'github.com', inputs: { deploymentType: 'github.com' } },
  xai: { method: 'SuperGrok Subscription', host: 'accounts.x.ai' },
}

export const OPENCODE_PAGE_HOSTS = Object.values(PROVIDERS).flatMap((provider) => (provider ? [provider.host] : []))

const START_MS = 30_000

const Methods = z.array(z.looseObject({ type: z.string(), label: z.string() })).catch([])
const Started = z.looseObject({ url: z.string(), instructions: z.string() }).catch({ url: '', instructions: '' })

type Ask = (method: 'GET' | 'POST', path: string, body?: Record<string, unknown>) => Promise<unknown>

export function openCodeSignIn(label: string, launch: () => ToolLaunch | null, { env }: Pick<Os, 'env'> = realOs()): SignInRunner {
  return async (id, { signal, show }) => {
    const found = launch()
    const provider = PROVIDERS[id]
    if (!found || !provider) throw new Error(`${label} could not be found`)
    await withOpenCodeServer(label, serverStart(found, env), signal, async (ask) => {
      const offered = Methods.parse(asObj(await ask('GET', '/provider/auth'))[id])
      const method = offered.findIndex((m) => m.type === 'oauth' && m.label === provider.method)
      if (method < 0) throw new Error(`this version of ${label} does not offer it with a code`)
      const started = Started.parse(await ask('POST', `/provider/${id}/oauth/authorize`, { method, ...(provider.inputs ? { inputs: provider.inputs } : {}) }))
      const page = httpsPage(started.url, (host) => host === provider.host)
      const code = /code:\s*([A-Z0-9][A-Z0-9-]*)\s*$/i.exec(started.instructions)?.[1]
      if (!page || !code) throw new Error(`${label} gave no code to sign in with`)
      show({ url: page.toString(), code })
      await ask('POST', `/provider/${id}/oauth/callback`, { method })
    })
  }
}

export function signedInWays(authFile: string): string[] {
  const entries = jsonObject(authFile)
  return OPENCODE_SIGN_IN_WAYS.filter((w) => asObj(entries[w.id]).type === 'oauth').map((w) => w.label)
}

const USER = 'opencode'

function serverStart(launch: ToolLaunch, env: Os['env']) {
  const password = randomBytes(24).toString('hex')
  return {
    password,
    spec: {
      command: launch.command,
      args: [...launch.args, 'serve', '--hostname', '127.0.0.1', '--port', '0'],
      cwd: env.home,
      env: { ...env.all(), OPENCODE_SERVER_USERNAME: USER, OPENCODE_SERVER_PASSWORD: password, OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_AUTOUPDATE: '1' },
    },
  }
}

async function withOpenCodeServer(label: string, { password, spec }: ReturnType<typeof serverStart>, signal: AbortSignal, use: (ask: Ask) => Promise<void>): Promise<void> {
  signal.throwIfAborted()
  const proc = startToolProcess(spec)
  const gone = new Promise<void>((resolve) => {
    proc.on('exit', () => resolve())
    proc.on('error', () => resolve())
  })
  const ended = gone.then(() => {
    throw new Error(`${label} reported an error`)
  })
  ended.catch(() => {})
  const listening = new Promise<string>((resolve) => {
    const lines = lineSplitter((line) => {
      const address = /http:\/\/127\.0\.0\.1:\d+/.exec(line)
      if (address) resolve(address[0])
    })
    proc.stdout.on('data', (chunk: Buffer | string) => lines.push(chunk))
  })
  proc.stderr?.resume()
  proc.stdin.on('error', () => {})
  const stop = () => void stopToolProcess(proc, { graceMs: 0 })
  signal.addEventListener('abort', stop, { once: true })
  try {
    const address = await withTimeout(Promise.race([listening, ended]), START_MS, () => `${label} did not start in time`)
    await Promise.race([use(askerAt(label, address, password)), ended])
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
    await gone
  }
}

const askerAt = (label: string, address: string, password: string): Ask => async (method, path, body) => {
  const unfinished = `${label} did not finish the sign-in`
  const ask = { method, auth: `${USER}:${password}`, ...(body === undefined ? {} : { json: JSON.stringify(body) }) }
  const answer = await askHttpUntilAnswered(new URL(path, address), ask).catch(() => {
    throw new Error(unfinished)
  })
  if (answer.status === 200) return tryParseJson(answer.text)
  throw new Error(str(asObj(jsonObject(answer.text).data).message) || unfinished)
}
