import type { OsChild, OsClock, OsFiles, OsProcesses, RunOptions, RunResult } from './port.js'
import { STOPS_SETTLE_MS } from './stop-bounds.js'

export const CLOSE_AFTER_EXIT_MS = 1000

export const RUN_STOP_GRACE_MS = 2000

export function runChild(
  os: {
    processes: Pick<OsProcesses, 'stop'>
    clock: OsClock
    files: Pick<OsFiles, 'openSync' | 'closeSync'>
  },
  start: (stdio: ['pipe' | 'ignore', 'pipe' | number, 'pipe']) => OsChild,
  options: Omit<RunOptions, 'cwd' | 'env'> = {},
): Promise<RunResult> {
  const fd = options.stdoutFile === undefined ? undefined : os.files.openSync(options.stdoutFile, 'w', 0o600)
  let child: OsChild
  try {
    child = start([options.input === undefined ? 'ignore' : 'pipe', fd ?? 'pipe', 'pipe'])
  } finally {
    if (fd !== undefined) os.files.closeSync(fd)
  }
  options.onChild?.(child)
  return new Promise<RunResult>((resolve, reject) => {
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let ended: RunResult['ended']
    let settled = false
    let stopping: Promise<unknown> | undefined
    const timers: Array<{ cancel(): void }> = []
    const stopFor = (why: NonNullable<RunResult['ended']>) => {
      if (ended || settled) return
      ended = why
      const stop = os.processes.stop(child, options.stopGraceMs ?? RUN_STOP_GRACE_MS, { sweep: why !== 'stopped' }).catch(() => {})
      if (why !== 'stopped') stopping = stop
    }
    const stopIfRunning = (why: 'aborted' | 'timeout') => {
      if (child.exitCode === null && child.signalCode === null) stopFor(why)
    }
    const onAbort = () => stopIfRunning('aborted')
    const done = (finish: () => void) => {
      if (settled) return
      settled = true
      for (const t of timers) t.cancel()
      options.signal?.removeEventListener('abort', onAbort)
      child.stdout?.destroy()
      child.stderr?.destroy()
      if (!stopping) return finish()
      let finished = false
      const once = () => {
        if (finished) return
        finished = true
        bound.cancel()
        finish()
      }
      const bound = os.clock.setTimeout(once, STOPS_SETTLE_MS)
      void stopping.then(once)
    }
    const collect = (into: Buffer[]) => {
      let bytes = 0
      return (chunk: Buffer | string) => {
        if (ended === 'overflow') return
        const b = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
        into.push(b)
        bytes += b.length
        if (options.maxBuffer !== undefined && bytes > options.maxBuffer) stopFor('overflow')
      }
    }
    const keep = (into: Buffer[], { bytes: limit, from }: NonNullable<RunOptions['stderrKeep']>) => {
      let kept = 0
      return (chunk: Buffer | string) => {
        const b = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
        if (limit <= 0) return
        if (from === 'head') {
          if (kept >= limit) return
          into.push(b.subarray(0, limit - kept))
          kept += Math.min(b.length, limit - kept)
          return
        }
        into.push(b)
        kept += b.length
        while (into.length > 1 && kept - (into[0]?.length ?? 0) >= limit) kept -= into.shift()?.length ?? 0
      }
    }
    const handOver = (chunk: Buffer | string) => {
      if (ended) return
      if (options.onStdout?.(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)) stopFor('stopped')
    }
    child.stdout?.on('data', options.onStdout ? handOver : collect(stdout))
    child.stderr?.on('data', options.stderrKeep ? keep(stderr, options.stderrKeep) : collect(stderr))
    const result = (code: number | null, signal: NodeJS.Signals | null): RunResult => {
      const err = Buffer.concat(stderr)
      const tailBytes = options.stderrKeep?.from === 'tail' ? options.stderrKeep.bytes : undefined
      return {
        code,
        signal,
        stdout: Buffer.concat(stdout),
        stderr: tailBytes === undefined ? err : err.subarray(Math.max(0, err.length - tailBytes)),
        ...(ended ? { ended } : {}),
      }
    }
    child.once('error', (error) => {
      if (child.pid === undefined) done(() => reject(error))
    })
    child.once('exit', (code, signal) => {
      timers.push(os.clock.setTimeout(() => done(() => resolve(result(code, signal))), CLOSE_AFTER_EXIT_MS))
    })
    child.once('close', (code, signal) => done(() => resolve(result(code, signal))))
    if (options.timeoutMs !== undefined)
      timers.push(os.clock.setTimeout(() => setImmediate(stopIfRunning, 'timeout'), options.timeoutMs))
    if (options.signal) {
      if (options.signal.aborted) stopFor('aborted')
      else options.signal.addEventListener('abort', onAbort, { once: true })
    }
    if (options.input !== undefined && child.stdin) {
      child.stdin.on('error', () => {})
      child.stdin.end(options.input)
    }
  })
}
