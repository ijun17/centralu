import { durationText } from '../timing.js'
import { realOs } from '../os/real.js'
import type { OsChild } from '../os/port.js'
import { RUN_STOP_GRACE_MS } from '../os/run.js'
import { Tail } from '../kernel/stream-text.js'

export type SshRunResult = { code: number | null; stdout: string; stderr: string }

export type SshRunFailureKind = 'timeout' | 'output' | 'spawn' | 'expected'

export class SshRunFailure extends Error {
  constructor(
    readonly kind: SshRunFailureKind,
    message: string,
    readonly stage: number | null = null,
  ) {
    super(message)
  }
}

export type SshExpectedLine = { marker: string; withinMs: number; message: string; endedMessage?: string; endedCodes?: readonly number[] }

export type SshRunOptions = {
  ssh?: string
  args: readonly string[]
  env?: NodeJS.ProcessEnv
  stdin?: string
  expect?: readonly SshExpectedLine[]
  timeoutMs: number
  stdoutLimit?: number
  stderrKeep?: number
  label: string
  onChild?: (child: OsChild) => void
}

const SSH_STDOUT_LIMIT = 1024 * 1024
const SSH_STDERR_KEEP = 64 * 1024
export async function endChild(child: OsChild, graceMs = RUN_STOP_GRACE_MS): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  await realOs().processes.stop(child, graceMs, { sweep: false }).catch(() => {})
}

export function runSsh(opts: SshRunOptions): Promise<SshRunResult> {
  const stdoutLimit = opts.stdoutLimit ?? SSH_STDOUT_LIMIT
  return new Promise((resolve, reject) => {
    const child = realOs().processes.start(opts.ssh ?? 'ssh', opts.args, {
      env: opts.env ?? process.env,
      stdio: [opts.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      contained: false,
    })
    if (opts.stdin !== undefined) {
      child.stdin!.on('error', () => {})
      child.stdin!.end(opts.stdin)
    }
    opts.onChild?.(child)
    let stdout = ''
    const stderr = new Tail(opts.stderrKeep ?? SSH_STDERR_KEEP)
    let settled = false
    const fail = (kind: SshRunFailureKind, message: string, stage: number | null = null) => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      clearTimeout(expectDeadline)
      if (kind !== 'spawn') void endChild(child)
      reject(new SshRunFailure(kind, message, stage))
    }
    const deadline = setTimeout(() => fail('timeout', `ssh to ${opts.label} did not finish within ${durationText(opts.timeoutMs)}`), opts.timeoutMs)
    const expected = opts.expect ?? []
    let next = 0
    let expectDeadline: ReturnType<typeof setTimeout> | undefined
    const waitFor = (i: number) => {
      clearTimeout(expectDeadline)
      const line = expected[i]
      expectDeadline = line ? setTimeout(() => fail('expected', line.message, i), line.withinMs) : undefined
    }
    waitFor(0)
    child.stdout!.setEncoding('utf8')
    child.stderr!.setEncoding('utf8')
    child.stdout!.on('data', (d: string) => {
      if (settled) return
      stdout += d
      for (let e = expected[next]; e && stdout.includes(e.marker); e = expected[next]) waitFor(++next)
      if (stdout.length > stdoutLimit) fail('output', `ssh to ${opts.label} printed more than ${stdoutLimit / 1024 / 1024} MiB`)
    })
    child.stderr!.on('data', (d: string) => stderr.push(d))
    child.once('error', (e) => fail('spawn', e.message))
    child.once('close', (code) => {
      if (settled) return
      const missing = next > 0 ? expected[next] : undefined
      if (missing?.endedMessage && code !== null && missing.endedCodes?.includes(code)) return fail('expected', missing.endedMessage, next)
      settled = true
      clearTimeout(deadline)
      clearTimeout(expectDeadline)
      resolve({ code, stdout, stderr: stderr.text })
    })
  })
}
