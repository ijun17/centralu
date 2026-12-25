import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { isObj } from '../packages/agent-host/src/kernel/json-value.js'
import { environmentValues } from '../packages/agent-host/src/os/process-env.js'
import { TEST_HOST_ENV } from '../packages/agent-host/src/updates/updates.test-helpers.js'
import { SLOW } from './test-timing.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const HOST_MARK = 'CENTRALU_E2E_HOST_RUN'
const READY_LIMIT_MS = 50_000 * SLOW
const CHILDREN_LIMIT_MS = 15_000 * SLOW

export const fromSource = (entry = 'packages/agent-host/src/main.ts'): string[] => ['--import', 'tsx', entry]

export type HostProcess = {
  child: ChildProcessWithoutNullStreams
  ready: Promise<number>
  exited: Promise<number | null>
  stderr(): string
  kill(signal?: NodeJS.Signals): Promise<void>
}

const running = new Set<ChildProcess>()
const endWithWorker = () => running.forEach((c) => resumeAndSignal(c, 'SIGKILL'))

function resumeAndSignal(child: ChildProcess, signal: NodeJS.Signals): void {
  if (process.platform !== 'win32') child.kill('SIGCONT')
  child.kill(signal)
}

export function keepingPowerShellCacheAtHome<E extends NodeJS.ProcessEnv>(env: E): E {
  if (process.platform === 'win32' && env.USERPROFILE) mkdirSync(join(env.USERPROFILE, 'AppData', 'Local'), { recursive: true })
  return env
}

export function startHostProcess(o: { args: string[]; env: NodeJS.ProcessEnv & { CC_DATA_DIR: string }; node?: string[]; what?: string }): HostProcess {
  const { args, env, node = fromSource(), what = 'the host' } = o
  const run = randomUUID()
  const child = spawn(process.execPath, [...node, ...args], { cwd: ROOT, env: { ...keepingPowerShellCacheAtHome(env), ...TEST_HOST_ENV, [HOST_MARK]: run }, stdio: 'pipe' })
  if (!process.listeners('exit').includes(endWithWorker)) process.on('exit', endWithWorker)
  running.add(child)
  let stderr = ''
  child.stderr.on('data', (d: Buffer) => (stderr += String(d)))
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve))
  void exited.then(() => running.delete(child))
  const ready = new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} did not become ready within ${READY_LIMIT_MS} ms\n${stderr}`)), READY_LIMIT_MS)
    void exited.then((code) => {
      clearTimeout(timer)
      reject(new Error(`${what} exited (${code}) before its ready line:\n${stderr}`))
    })
    createInterface({ input: child.stdout }).on('line', (line) => {
      const port = readyPort(line)
      if (port === null) return
      clearTimeout(timer)
      resolve(port)
    })
  })
  ready.catch(() => {})
  return {
    child,
    ready,
    exited,
    stderr: () => stderr,
    async kill(signal = 'SIGTERM') {
      if (child.exitCode === null && child.signalCode === null) resumeAndSignal(child, signal)
      await exited
      await gone(run)
    },
  }
}

export async function endAll(hosts: Pick<HostProcess, 'kill'>[]): Promise<void> {
  const ended = await Promise.allSettled(hosts.splice(0).map((host) => host.kill('SIGKILL')))
  const failed = ended.find((e) => e.status === 'rejected')
  if (failed) throw failed.reason
}

function readyPort(line: string): number | null {
  if (!line.startsWith('{')) return null
  try {
    const said: unknown = JSON.parse(line)
    return isObj(said) && said.ready === true ? Number(said.port ?? 0) : null
  } catch {
    return null
  }
}

async function marked(run: string): Promise<number[]> {
  const values = await environmentValues(HOST_MARK, 'all').catch(() => new Map<number, string>())
  return [...values].filter(([, value]) => value === run).map(([pid]) => pid)
}

async function gone(run: string): Promise<void> {
  const deadline = Date.now() + CHILDREN_LIMIT_MS
  for (let left = await marked(run); left.length > 0; left = await marked(run)) {
    if (Date.now() > deadline) throw new Error(`what the host started (${left.join(', ')}) was still running ${CHILDREN_LIMIT_MS} ms after it exited`)
    await new Promise((r) => setTimeout(r, 50))
  }
}
