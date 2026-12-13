import { durationText } from '../../timing.js'
import { randomBytes } from 'node:crypto'
import { closeSync, copyFileSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { execText, isExecFailure } from '../../os/exec.js'
import { realOs } from '../../os/real.js'

const PLACEHOLDER_MAX_BYTES = 1_000_000

const INSTALLER_TIMEOUT_MS = 30_000

const VERSION_TIMEOUT_MS = 10_000

export class ClaudePlaceholderError extends Error {
  override readonly name = 'ClaudePlaceholderError'
}

export type ExeFs = {
  stat(path: string): { size: number; mtimeMs: number }
  head(path: string, n: number): Buffer
  read(path: string): string
  link(from: string, to: string): void
  copy(from: string, to: string): void
  rename(from: string, to: string): void
  list(dir: string): string[]
  mkdir(dir: string): void
  removeDir(dir: string): void
  removeFile(path: string): void
  runInstaller(installer: string, timeoutMs: number): Promise<{ status: number | null; output: string }>
  nativeSize(installer: string): number | null
  runProgram(path: string, args: string[], timeoutMs: number): Promise<{ status: number | null }>
}

async function runNode(file: string, args: string[], cwd: string | undefined, timeoutMs: number): Promise<{ status: number | null; output: string }> {
  try {
    const r = await execText(file, args, { cwd, timeoutMs, maxBuffer: 1 << 20 })
    return { status: 0, output: `${r.stdout}${r.stderr}`.trim() }
  } catch (e) {
    if (isExecFailure(e)) {
      if (e.ended === 'timeout') return { status: null, output: `it did not finish within ${durationText(timeoutMs)}` }
      return { status: e.code, output: `${e.stdout}${e.stderr}`.trim() }
    }
    return { status: null, output: e instanceof Error ? e.message : String(e) }
  }
}

export const realExeFs: ExeFs = {
  stat: (p) => statSync(p),
  head: (p, n) => {
    const fd = openSync(p, 'r')
    try {
      const buf = Buffer.alloc(n)
      const got = readSync(fd, buf, 0, n, 0)
      return buf.subarray(0, got)
    } finally {
      closeSync(fd)
    }
  },
  read: (p) => readFileSync(p, 'utf8'),
  link: (a, b) => linkSync(a, b),
  copy: (a, b) => copyFileSync(a, b),
  rename: (a, b) => realOs().files.renameSync(a, b),
  list: (d) => readdirSync(d),
  mkdir: (d) => void mkdirSync(d, { recursive: true }),
  removeDir: (d) => realOs().files.rmSync(d, { recursive: true, force: true }),
  removeFile: (p) => realOs().files.rmSync(p, { force: true }),
  runInstaller: (installer, timeoutMs) => runNode(process.execPath, [installer], dirname(installer), timeoutMs),
  nativeSize: (installer) => {
    try {
      const pkg = createRequire(installer).resolve(`@anthropic-ai/claude-code-win32-${process.arch}/package.json`)
      return statSync(join(dirname(pkg), 'claude.exe')).size
    } catch {
      return null
    }
  },
  runProgram: async (path, args, timeoutMs) => ({ status: (await runNode(path, args, undefined, timeoutMs)).status }),
}

function installerFor(exe: string, fs: ExeFs = realExeFs): string | null {
  if (basename(dirname(exe)).toLowerCase() !== 'bin') return null
  const installer = join(dirname(dirname(exe)), 'install.cjs')
  try {
    fs.stat(installer)
    return installer
  } catch {
    return null
  }
}

function placeholderProblem(exe: string, size: number, fs: ExeFs = realExeFs, tried: string | null = null): string | null {
  if (size >= PLACEHOLDER_MAX_BYTES) return null
  let head: Buffer
  try {
    head = fs.head(exe, 2)
  } catch {
    return null
  }
  if (head.toString('latin1') === 'MZ') return null
  return [
    `Claude Code is not installed completely: ${exe} is a ${size}-byte placeholder, not the Claude program (about 250 MB).`,
    "Claude Code's setup step puts the real program there after npm installs the package; it did not finish, usually because a running Claude Code held the file during an install or update.",
    ...(tried ? [tried] : []),
    fixAdvice(installerFor(exe, fs)),
  ].join(' ')
}

function fixAdvice(installer: string | null): string {
  return installer
    ? `To fix it, close every Claude Code (Centralu's Claude sessions, terminals, editors) and run \`node "${installer}"\`, or reinstall with \`npm i -g @anthropic-ai/claude-code\` while no Claude Code is running.`
    : 'To fix it, close every Claude Code (Centralu\'s Claude sessions, terminals, editors) and reinstall it with `npm i -g @anthropic-ai/claude-code`.'
}

function unprovenProblem(exe: string, size: number, why: string, tried: string, installer: string): string {
  return [`Claude Code is not installed completely: ${exe} is ${size} bytes and ${why}.`, tried, fixAdvice(installer)].join(' ')
}

function claudeKey(exe: string, stat: { size: number; mtimeMs: number }, fs: ExeFs = realExeFs): string {
  let version: string | null = null
  try {
    const pkg = JSON.parse(fs.read(join(dirname(dirname(exe)), 'package.json'))) as { name?: unknown; version?: unknown }
    if (pkg.name === '@anthropic-ai/claude-code' && typeof pkg.version === 'string' && pkg.version) version = pkg.version
  } catch {}
  const raw = version ? `${version}-${stat.size}` : `${stat.size}-${Math.floor(stat.mtimeMs)}`
  return raw.replace(/[^A-Za-z0-9._-]/g, '_')
}

export type ClaudeRun = {
  path: string
  key: string | null
}

export function windowsStart(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32'
}

type Options = {
  platform?: NodeJS.Platform
  root: () => string
  fs?: ExeFs
  log?: (line: string) => void
  installerTimeoutMs?: number
}

export class ClaudeLinks {
  private readonly fs: ExeFs
  private readonly log: (line: string) => void
  private readonly uses = new Map<string, number>()
  private readonly repairs = new Map<string, Promise<void>>()
  private readonly outcomes = new Map<string, { note: string; unproven: { size: number; mtimeMs: number; why: string } | null }>()
  private current: string | null = null

  constructor(private readonly opts: Options) {
    this.fs = opts.fs ?? realExeFs
    this.log = opts.log ?? ((line) => console.error(line))
  }

  get enabled(): boolean {
    return windowsStart(this.opts.platform)
  }

  private base(): string {
    return join(this.opts.root(), 'tools', 'claude')
  }

  async ensure(exe: string): Promise<ClaudeRun> {
    await this.repair(exe)
    return this.prepare(exe)
  }

  prepare(exe: string): ClaudeRun {
    const direct = { path: exe, key: null }
    if (!this.enabled || !/\.exe$/i.test(exe)) return direct
    let stat: { size: number; mtimeMs: number }
    try {
      stat = this.fs.stat(exe)
    } catch {
      return direct
    }
    const installer = installerFor(exe, this.fs)
    const outcome = installer ? this.outcomes.get(installer) : undefined
    let problem = placeholderProblem(exe, stat.size, this.fs, outcome?.note ?? null)
    const bad = outcome?.unproven
    if (!problem && installer && outcome && bad && bad.size === stat.size && bad.mtimeMs === stat.mtimeMs) problem = unprovenProblem(exe, stat.size, bad.why, outcome.note, installer)
    if (problem) throw new ClaudePlaceholderError(problem)

    const key = claudeKey(exe, stat, this.fs)
    const dir = join(this.base(), key)
    const target = join(dir, 'claude.exe')
    const ready = (): boolean => {
      try {
        return this.fs.stat(target).size === stat.size
      } catch {
        return false
      }
    }
    if (ready()) return this.use(key, target)
    const tmp = join(dir, `claude-${randomBytes(4).toString('hex')}.tmp`)
    try {
      this.fs.mkdir(dir)
      try {
        this.fs.link(exe, tmp)
      } catch (err) {
        this.log(`[claude] could not hard-link ${exe} (${code(err)}); copying it to ${dir}`)
        this.fs.copy(exe, tmp)
      }
      try {
        this.fs.rename(tmp, target)
      } catch (err) {
        this.fs.removeFile(tmp)
        if (!ready()) throw err
      }
      return this.use(key, target)
    } catch (err) {
      try {
        this.fs.removeFile(tmp)
      } catch {}
      this.log(`[claude] could not place claude.exe in ${dir} (${code(err)}); starting it from ${exe}, which an update cannot replace while it runs`)
      return direct
    }
  }

  private repair(exe: string): Promise<void> {
    if (!this.enabled || !/\.exe$/i.test(exe)) return Promise.resolve()
    let size: number
    try {
      size = this.fs.stat(exe).size
    } catch {
      return Promise.resolve()
    }
    if (placeholderProblem(exe, size, this.fs) === null) return Promise.resolve()
    const installer = installerFor(exe, this.fs)
    if (!installer) return Promise.resolve()
    let run = this.repairs.get(installer)
    if (!run) {
      run = this.runSetupStep(exe, installer).catch((err) => {
        this.log(`[claude] the setup step could not be run: ${code(err)}`)
        this.outcomes.set(installer, { note: `Centralu tried to run that setup step (\`node "${installer}"\`) and could not: ${code(err)}.`, unproven: null })
      })
      this.repairs.set(installer, run)
    }
    return run
  }

  private async runSetupStep(exe: string, installer: string): Promise<void> {
    this.log(`[claude] ${exe} is npm's placeholder; running Claude Code's own setup step, ${installer}`)
    const run = await this.fs.runInstaller(installer, this.opts.installerTimeoutMs ?? INSTALLER_TIMEOUT_MS)
    const step = `Centralu ran that setup step itself (\`node "${installer}"\`)`
    const verdict = await this.proven(exe, installer)
    if (verdict.ok) {
      this.log(`[claude] repaired ${exe}`)
      this.outcomes.set(installer, { note: `Centralu already ran that setup step once since it started (\`node "${installer}"\`) and does not run it again.`, unproven: null })
      return
    }
    const ran = run.status === null ? run.output : run.status === 0 ? '' : `exit code ${run.status}: ${firstLine(run.output)}`
    if (verdict.stat) {
      this.log(`[claude] the setup step left ${verdict.stat.size} bytes at ${exe} that are not proven to be the program (${verdict.why})${ran ? `; ${ran}` : ''}`)
      this.outcomes.set(installer, { note: `${step} and it did not finish the copy${ran ? `: ${ran}` : ''}.`, unproven: { ...verdict.stat, why: verdict.why } })
    } else if (/\b(EBUSY|EPERM|EACCES)\b/.test(run.output)) {
      this.log(`[claude] the setup step could not replace ${exe}; a running program holds it: ${firstLine(run.output)}`)
      this.outcomes.set(installer, { note: `${step} and the file is still a placeholder: it could not be replaced, usually because a running Claude Code held it.`, unproven: null })
    } else {
      const why = ran || firstLine(run.output) || 'it left the placeholder in place'
      this.log(`[claude] the setup step did not repair ${exe}: ${why}`)
      this.outcomes.set(installer, { note: `${step} and it did not repair the file: ${why}.`, unproven: null })
    }
  }

  private async proven(exe: string, installer: string): Promise<{ ok: true } | { ok: false; stat?: { size: number; mtimeMs: number }; why: string }> {
    let stat: { size: number; mtimeMs: number }
    try {
      stat = this.fs.stat(exe)
    } catch {
      return { ok: false, why: 'the file is gone' }
    }
    if (placeholderProblem(exe, stat.size, this.fs) !== null) return { ok: false, why: 'it is still the placeholder' }
    const native = this.fs.nativeSize(installer)
    if (native !== null) return stat.size === native ? { ok: true } : { ok: false, stat, why: `not the ${native} bytes of the Claude program it was copied from` }
    const version = await this.fs.runProgram(exe, ['--version'], VERSION_TIMEOUT_MS)
    return version.status === 0 ? { ok: true } : { ok: false, stat, why: 'it does not run (`--version` failed)' }
  }

  private use(key: string, path: string): ClaudeRun {
    if (key !== this.current) {
      this.current = key
      this.sweep()
    }
    return { path, key }
  }

  acquire(key: string | null): void {
    if (key) this.uses.set(key, (this.uses.get(key) ?? 0) + 1)
  }

  release(key: string | null): void {
    if (!key) return
    const left = (this.uses.get(key) ?? 1) - 1
    if (left > 0) this.uses.set(key, left)
    else this.uses.delete(key)
    this.sweep()
  }

  sweep(): void {
    if (!this.enabled) return
    let names: string[]
    try {
      names = this.fs.list(this.base())
    } catch {
      return
    }
    for (const name of names) {
      if (name === this.current || this.uses.has(name)) continue
      try {
        this.fs.removeDir(join(this.base(), name))
      } catch {}
    }
  }

  keep(exe: string | null): void {
    if (!this.enabled || !exe || !/\.exe$/i.test(exe)) return
    try {
      this.current = claudeKey(exe, this.fs.stat(exe), this.fs)
    } catch {}
  }
}

function firstLine(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim())?.trim() ?? ''
  return line.length > 240 ? `${line.slice(0, 240)}...` : line
}

function code(err: unknown): string {
  return (err as NodeJS.ErrnoException)?.code ?? (err as Error)?.message ?? String(err)
}
