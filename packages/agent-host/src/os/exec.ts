import type { Env, Os } from './port.js'
import { realOs } from './real.js'
import { errnoCode } from './errors.js'

export type ExecFailure = Error & { stdout: string; stderr: string; code: number | null; ended?: 'timeout' | 'overflow' | 'aborted' | 'stopped' }

export const isExecFailure = (e: unknown): e is ExecFailure => e instanceof Error && 'stdout' in e && 'stderr' in e

export type ProbeOptions = {
  timeoutMs: number; env?: Env; cwd?: string; maxBuffer?: number; input?: string
  name?: string
}

export async function execText(command: string, args: readonly string[], options: ProbeOptions, os: Pick<Os, 'processes'> = realOs()): Promise<{ stdout: string; stderr: string }> {
  const { name, ...run } = options
  let r: Awaited<ReturnType<typeof os.processes.run>>
  try {
    r = await os.processes.run(command, args, { ...run, contained: false })
  } catch (e) {
    if (name === undefined) throw e
    const code = errnoCode(e)
    throw Object.assign(new Error(`${name} could not be started${code ? ` (${code})` : ''}`, { cause: e }), code ? { code } : {})
  }
  return textOf(name ?? command, { ...r, stdout: r.stdout.toString('utf8'), stderr: r.stderr.toString('utf8') })
}

export function execTextSync(command: string, args: readonly string[], options: Omit<ProbeOptions, 'cwd' | 'name'>, os: Pick<Os, 'processes'> = realOs()): { stdout: string; stderr: string } {
  const r = os.processes.runSync(command, args, options)
  if (r.error) throw r.error
  return textOf(command, r)
}

function textOf(command: string, r: { code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string; ended?: ExecFailure['ended'] }): { stdout: string; stderr: string } {
  const { stdout, stderr } = r
  if (r.code === 0 && !r.ended) return { stdout, stderr }
  const why = r.ended ? `ended by its ${r.ended}` : r.signal ? `killed by ${r.signal}` : `exited ${String(r.code)}`
  const failure: ExecFailure = Object.assign(new Error(`${command} ${why}${stderr ? `: ${stderr.trim().slice(0, 300)}` : ''}`), { stdout, stderr, code: r.code, ...(r.ended ? { ended: r.ended } : {}) })
  throw failure
}
