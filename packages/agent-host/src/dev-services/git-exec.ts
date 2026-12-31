import { execFailure } from './exec-error.js'
import { devNull } from 'node:os'
import { randomUUID } from 'node:crypto'
import { programPath } from '../tool-launch.js'
import { raceTimeout } from '../timing.js'
import { execText } from '../os/exec.js'
import { realOs } from '../os/real.js'
import type { OsChild, RunOptions } from '../os/port.js'
import { RUN_STOP_GRACE_MS } from '../os/run.js'
import { GIT_CHILDREN_END_MS } from '../os/stop-bounds.js'
import { rpcError } from '../kernel/rpc-error.js'

export type GitIn = {
  readonly cwd: string
  readonly trusted: boolean
  run(args: string[], opts?: Omit<RunGitOptions, 'allowRepoPrograms'>): Promise<string>
  stream(args: string[], onEntry: (entry: Buffer) => boolean, opts?: Pick<RunGitOptions, 'timeout'>): Promise<StreamGitEnd>
}

export type GitAt = string | GitIn

export function gitIn(at: GitAt): GitIn {
  return typeof at === 'string' ? boundGit(at, false) : at
}

export function boundGit(cwd: string, trusted: boolean): GitIn {
  return {
    cwd,
    trusted,
    run: (args, opts) => runGit(cwd, args, { ...opts, allowRepoPrograms: trusted }),
    stream: (args, onEntry, opts) => streamGit(cwd, args, onEntry, { ...opts, allowRepoPrograms: trusted }),
  }
}

export type RunGitOptions = {
  allowRepoPrograms?: boolean
  input?: string
  timeout?: number
  maxBuffer?: number
  outputFile?: string
  env?: Record<string, string>
  signal?: AbortSignal
}

const DEFAULTS = { timeout: 10_000, maxBuffer: 32 * 1024 * 1024 }

const BASE = ['-c', 'core.quotePath=false']

const LOCKED = [
  '--no-optional-locks',
  '-c', `core.hooksPath=${devNull}`,
  '-c', 'core.fsmonitor=',
  '-c', 'log.showSignature=false',
  '-c', `gpg.program=${devNull}`,
  '-c', `gpg.x509.program=${devNull}`,
  '-c', `gpg.ssh.program=${devNull}`,
  '-c', 'fetch.bundleURI=',
]

const NAME_OF_NO_PROTOCOL = randomUUID()
const NO_REMOTE = { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: NAME_OF_NO_PROTOCOL }

const LOCKED_SUBCOMMAND: Record<string, string[]> = {
  status: ['--ignore-submodules=all'],
  diff: ['--no-textconv', '--no-ext-diff', '--ignore-submodules=all'],
  show: ['--no-textconv', '--no-ext-diff', '--submodule=short'],
  log: ['--no-textconv', '--no-ext-diff'],
}

const TURNED_OFF: Record<string, string[]> = {
  filter: ['clean=', 'smudge=', 'process=', 'required=false'],
  hook: ['enabled=false'],
}

export const WITHOUT_FILTER_OR_HOOK = [
  'rev-parse HEAD',
  'rev-parse --verify *',
  'check-ref-format --branch *',
  'config --get branch.*',
  'config --get core.sshCommand',
  'config --get remote.origin.url',
  'remote',
  'symbolic-ref --quiet --short refs/remotes/origin/HEAD',
  'worktree list --porcelain',
]

function startsFilterOrHook(args: string[]): boolean {
  const call = args.join(' ')
  return !WITHOUT_FILTER_OR_HOOK.some((form) => (form.endsWith('*') ? call.startsWith(form.slice(0, -1)) : call === form))
}

async function namedOverrides(cwd: string): Promise<string[]> {
  const { stdout } = await execText(programPath('git'), [...BASE, ...LOCKED, 'config', '-z', '--name-only', '--list'], {
    cwd,
    timeoutMs: DEFAULTS.timeout,
    maxBuffer: DEFAULTS.maxBuffer,
  })
  const named = new Set(stdout.split('\0').map((key) => key.slice(0, key.lastIndexOf('.'))).filter((name) => /^(filter|hook)\./.test(name)))
  return [...named].flatMap((name) => {
    const [kind = ''] = name.split('.', 1)
    if (/[=\uFFFD]/.test(name)) throw rpcError(`git ${kind} "${name.slice(kind.length + 1)}" cannot be turned off for a read before trust`)
    return (TURNED_OFF[kind] ?? []).flatMap((off) => ['-c', `${name}.${off}`])
  })
}

export async function gitArgv(cwd: string, args: string[], allowRepoPrograms = false): Promise<string[]> {
  if (allowRepoPrograms) return [...BASE, ...args]
  const [sub = '', ...rest] = args
  const overrides = startsFilterOrHook(args) ? await namedOverrides(cwd) : []
  return [...BASE, ...LOCKED, ...overrides, sub, ...(LOCKED_SUBCOMMAND[sub] ?? []), ...rest]
}

function gitEnv({ env, allowRepoPrograms }: RunGitOptions): NodeJS.ProcessEnv {
  return { ...process.env, ...env, ...(allowRepoPrograms ? {} : NO_REMOTE), LC_ALL: 'C.UTF-8', LANGUAGE: 'C' }
}

const live = new Set<OsChild>()

const running = (child: OsChild) => child.exitCode === null && child.signalCode === null

function runOptions(cwd: string, opts: RunGitOptions, timeoutMs: number): RunOptions {
  return {
    cwd,
    env: gitEnv(opts),
    timeoutMs,
    signal: opts.signal,
    onChild: (child) => {
      live.add(child)
      const gone = () => live.delete(child)
      child.once('exit', gone)
      child.once('error', gone)
    },
  }
}

export const GIT_STOP_GRACE_MS = RUN_STOP_GRACE_MS

export async function stopGitChildren(graceMs = GIT_STOP_GRACE_MS): Promise<void> {
  const children = [...live].filter(running)
  if (children.length === 0) return
  const stopsMs = graceMs + 1000
  await raceTimeout(realOs().processes.stopAll(children, graceMs).catch(() => {}), stopsMs, undefined)
  await raceTimeout(Promise.all(children.map((c) => c.exited)), GIT_CHILDREN_END_MS - stopsMs, undefined)
}

export async function runGit(cwd: string, args: string[], opts: RunGitOptions = {}): Promise<string> {
  const argv = await gitArgv(cwd, args, opts.allowRepoPrograms)
  if (opts.signal?.aborted) throw gitCancelled()
  const timeout = opts.timeout ?? DEFAULTS.timeout
  const r = await realOs().processes.run(programPath('git'), argv, {
    ...runOptions(cwd, opts, timeout),
    input: opts.input ?? '',
    maxBuffer: opts.maxBuffer ?? DEFAULTS.maxBuffer,
    stdoutFile: opts.outputFile,
  })
  const out = r.stdout.toString('utf8')
  const err = r.stderr.toString('utf8')
  const { code, signal, ended } = r
  if ((!ended || ended === 'aborted') && code === 0) return out
  if (ended === 'aborted') throw Object.assign(gitCancelled(), { signal, stdout: out, stderr: err })
  if (ended === 'timeout' || ended === 'overflow') {
    const message = ended === 'timeout' ? `git did not answer within ${timeout} ms` : 'Git output exceeded maxBuffer'
    throw Object.assign(new Error(message), { code, signal, stdout: '', stderr: '', ...(ended === 'timeout' ? { timedOut: true, killed: true } : {}) })
  }
  throw Object.assign(new Error(err || `Git exited with ${code ?? signal}`), { code, signal, stdout: out, stderr: err })
}

export function gitCancelled(): Error & { code: 'ABORT_ERR'; aborted: true } {
  return Object.assign(new Error('Cancelled'), { code: 'ABORT_ERR' as const, aborted: true as const })
}

export function isGitCancelled(e: unknown): boolean {
  return execFailure(e).aborted === true
}

export type StreamGitEnd = 'done' | 'stopped'


export async function streamGit(
  cwd: string,
  args: string[],
  onEntry: (entry: Buffer) => boolean,
  opts: Pick<RunGitOptions, 'allowRepoPrograms' | 'timeout'> = {},
): Promise<StreamGitEnd> {
  const argv = await gitArgv(cwd, args, opts.allowRepoPrograms)
  let rest: Buffer = Buffer.alloc(0)
  let stopped = false
  const r = await realOs().processes.run(programPath('git'), argv, {
    ...runOptions(cwd, { ...opts, env: { GIT_OPTIONAL_LOCKS: '0' } }, opts.timeout ?? DEFAULTS.timeout),
    stderrKeep: { bytes: 64 * 1024, from: 'head' },
    onStdout: (chunk) => {
      let buf = rest.length > 0 ? Buffer.concat([rest, chunk]) : chunk
      for (let nul = buf.indexOf(0); nul >= 0 && !stopped; nul = buf.indexOf(0)) {
        stopped = onEntry(buf.subarray(0, nul))
        buf = buf.subarray(nul + 1)
      }
      rest = stopped ? Buffer.alloc(0) : Buffer.from(buf)
      return stopped
    },
  })
  const message = r.stderr.toString('utf8')
  if (stopped) return 'stopped'
  if (r.ended === 'timeout') throw Object.assign(new Error('git did not answer in time'), { timedOut: true, stderr: '' })
  if (r.code === 0) return rest.length > 0 && onEntry(rest) ? 'stopped' : 'done'
  throw Object.assign(new Error(message || `Git exited with ${r.code ?? r.signal}`), { code: r.code, stderr: message })
}

export function cloneEnv(env: NodeJS.ProcessEnv = process.env, ownSshCommand = false): Record<string, string> {
  const out: Record<string, string> = {
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    SSH_ASKPASS_REQUIRE: 'never',
    GCM_INTERACTIVE: 'never',
  }
  if (!env.GIT_SSH_COMMAND && !env.GIT_SSH && !ownSshCommand) out.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes'
  return out
}
