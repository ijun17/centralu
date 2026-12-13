import { readFile, readdir } from 'node:fs/promises'
import { HOST_PLATFORM, type Platform } from '../os.js'
import { errorMessage } from '@cc/protocol'
import { execText, isExecFailure } from './exec.js'

export async function environmentValues(
  name: string,
  pids: readonly number[] | 'all',
  platform: Platform = HOST_PLATFORM,
  run: typeof execText = execText,
): Promise<Map<number, string>> {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`not a variable name: ${name}`)
  if (platform === 'linux') return procValues(name, pids)
  if (platform !== 'darwin') return new Map()
  if (pids !== 'all' && pids.length === 0) return new Map()
  const which = pids === 'all' ? ['-A'] : ['-p', pids.join(',')]
  try {
    const { stdout } = await run('ps', ['-E', '-ww', '-o', 'pid=,command=', ...which], { timeoutMs: PS_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 })
    return psEnvironmentValues(stdout, name)
  } catch (e) {
    if (isExecFailure(e) && typeof e.code === 'number' && !e.ended) return psEnvironmentValues(e.stdout, name)
    throw new Error(`ps could not list environments: ${isExecFailure(e) ? (e.ended ?? `exit ${String(e.code)}`) : errorMessage(e)}`)
  }
}

const PS_TIMEOUT_MS = 5_000

async function procValues(name: string, pids: readonly number[] | 'all'): Promise<Map<number, string>> {
  const all = pids === 'all' ? (await readdir('/proc')).filter((d) => /^\d+$/.test(d)).map(Number) : pids
  const out = new Map<number, string>()
  await Promise.all(
    all.map(async (pid) => {
      try {
        const value = environValue(await readFile(`/proc/${pid}/environ`, 'utf8'), name)
        if (value !== undefined) out.set(pid, value)
      } catch {}
    }),
  )
  return out
}

export function environValue(environ: string, name: string): string | undefined {
  const prefix = `${name}=`
  for (const entry of environ.split('\0')) if (entry.startsWith(prefix)) return entry.slice(prefix.length)
  return undefined
}

export function psEnvironmentValues(out: string, name: string): Map<number, string> {
  const values = new Map<number, string>()
  const entry = new RegExp(`(?:^|\\s)${name}=(\\S*)`, 'g')
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s(.*)$/.exec(line)
    if (!m) continue
    const found = [...(m[2] ?? '').matchAll(entry)].pop()
    if (found) values.set(Number(m[1]), found[1] ?? '')
  }
  return values
}
