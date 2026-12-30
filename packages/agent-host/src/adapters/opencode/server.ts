import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { jsonObject, str, tryParseJson } from '../../kernel/json-value.js'
import { lineSplitter } from '../../kernel/stream-text.js'
import { askHttpUntilAnswered } from '../../os/ask-http.js'
import type { Os } from '../../os/port.js'
import { withTimeout } from '../../timing.js'
import type { ToolLaunch } from '../../tool-launch.js'
import { startToolProcess, stopToolProcess } from '../core/tool-process.js'

export const START_MS = 30_000
const ASK_AGAIN_MS = 250
const USER = 'opencode'

export type Ask = (method: 'GET' | 'POST', path: string, body?: Record<string, unknown>) => Promise<unknown>

type ServerOs = Pick<Os, 'env' | 'clock'>

export type OpenCodeServer = { ask: Ask; until: <T>(path: string, read: (answer: unknown) => T | null) => Promise<T> }

export async function withOpenCodeServer(label: string, launch: ToolLaunch, os: ServerOs, use: (server: OpenCodeServer) => Promise<void>, signal?: AbortSignal): Promise<void> {
  const password = randomBytes(24).toString('hex')
  const proc = startToolProcess({
    command: launch.command,
    args: [...launch.args, 'serve', '--stdio', '--port', '0'],
    cwd: os.env.home,
    env: { ...os.env.all(), OPENCODE_PASSWORD: password, OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_AUTOUPDATE: '1' },
  })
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
  signal?.addEventListener('abort', stop, { once: true })
  try {
    const address = await withTimeout(Promise.race([listening, ended]), START_MS, () => `${label} did not start in time`)
    const ask = askerAt(label, address, password)
    const until: OpenCodeServer['until'] = async (path, read) => {
      for (;;) {
        const found = read(await ask('GET', path))
        if (found !== null) return found
        await os.clock.sleep(ASK_AGAIN_MS)
      }
    }
    await Promise.race([use({ ask, until }), ended])
  } finally {
    signal?.removeEventListener('abort', stop)
    stop()
    await gone
  }
}

const askerAt = (label: string, address: string, password: string): Ask => async (method, path, body) => {
  const ask = { method, auth: `${USER}:${password}`, ...(body === undefined ? {} : { json: JSON.stringify(body) }) }
  const answer = await askHttpUntilAnswered(new URL(path, address), ask).catch(() => {
    throw new Error(`${label} did not answer`)
  })
  if (answer.status === 200) return tryParseJson(answer.text)
  if (answer.status === 404 && !answer.text) return null
  throw new Error(str(jsonObject(answer.text).message) || `${label} did not answer`)
}

const Credentials = z.object({ data: z.array(z.object({ id: z.string(), integrationID: z.string(), value: z.object({ type: z.string() }) })) }).catch({ data: [] })
const Import = z.object({ status: z.string() }).catch({ status: '' })
const IMPORTING = ['required', 'running']

export type OpenCodeStart = { signIns: z.infer<typeof Credentials>['data']; imported: Promise<void> }

export function startOpenCode(label: string, launch: ToolLaunch, os: ServerOs): Promise<OpenCodeStart> {
  return new Promise((resolve, reject) => {
    const imported = withOpenCodeServer(label, launch, os, async ({ ask, until }) => {
      resolve({ signIns: Credentials.parse(await withTimeout(ask('GET', '/api/credential'), START_MS, () => `${label} did not answer`)).data, imported })
      await until('/api/experimental/migration/v1', (answer) => !IMPORTING.includes(Import.parse(answer).status) || null)
    })
    imported.catch(reject)
  })
}
