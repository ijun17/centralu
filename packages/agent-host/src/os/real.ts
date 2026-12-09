import Database from 'better-sqlite3'
import { spawn, spawnSync, type ChildProcess, type SpawnOptions, type StdioOptions } from 'node:child_process'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import { EventEmitter } from 'node:events'
import type { Readable, Writable } from 'node:stream'
import { devNull, homedir, tmpdir, userInfo } from 'node:os'
import { isAbsolute, join, relative } from 'node:path'
import { collectAllOrphansWindows, pidAlive, stopTree, stopTreeWindows, stopTreesWindows } from './kill-tree.js'
import {
  killHandle,
  spawnGrouped,
  sweepLeftovers,
  tracked,
  type GroupedChild,
} from '../dev-services/grouped-child.js'
import { whichTool } from '../env-path.js'
import { HOST_PLATFORM, familyOf, pathsOf, traitsFor } from '../os.js'
import { programPath, resolveCommand } from '../tool-launch.js'
import type {
  CopyTreeOptions,
  Env,
  LinkKind,
  Os,
  OsChild,
  OsDirent,
  OsError,
  OsExit,
  OsFileHandle,
  OsFiles,
  OsFilesAsync,
  OsStats,
  OsStdio,
  RunSyncOptions,
  RunSyncResult,
  StartOptions,
  WatchListener,
} from './port.js'
import {
  commandInterpreter,
  envValue,
  fileUrlToPath,
  isInside,
  retarget,
  listRecursive,
  pathKey,
  pathToFileUrl,
  recursiveListing,
  samePath,
  signalError,
  signalRefusal,
  type OsFamily,
} from './rules.js'
import { abortReason, asOsError, errnoCode } from './errors.js'
import { copyTreeAsync, copyTreeSync } from './copy.js'
import { retryHeld, retryHeldSync, type CannotClear, type HeldRetry } from './held.js'
import { runChild } from './run.js'

/**
 * The `Os` of the machine the host runs on (#1599, docs/plans/os-layer.md §7.1): Node's own calls, and for what
 * differs between OSes the layer modules that already own it (`env-path.ts` and `tool-launch.ts` for finding and
 * starting programs, `kill-tree.ts` and `grouped-child.ts` for containing and ending trees, `os.ts` for the
 * questions). Nothing here decides anything those modules decide.
 */

/** The family of the OS the host runs on, for a test that holds the in-memory OS to this one (`memoryOs({ as: HOST_FAMILY })`) */
export const HOST_FAMILY: OsFamily = familyOf(HOST_PLATFORM)

const traits = traitsFor()

/** A `rename` or `rm` Windows refuses while another process holds the file for a moment is tried again (os/held.ts, #2161) */
const HOLDS = HOST_FAMILY === 'windows'
/**
 * `op`, tried again while Windows refuses it as held, and once elsewhere: the one place that says on which OS a hold is
 * waited out, for the layer's own calls and for a caller's read of a file a scanner may hold (update-resume.ts).
 * `wait` and `retried` as `retryHeldSync`'s
 */
export const held = <T>(op: () => T, wait?: (ms: number) => void, retried?: HeldRetry): T => (HOLDS ? retryHeldSync(op, wait, retried) : op())
/** The layer's own `renameSync` and `rmSync`: `held`, thrown at once when the files show no wait ends the refusal */
const heldSync = <T>(op: () => T, cannotClear: CannotClear): T => (HOLDS ? retryHeldSync(op, undefined, undefined, cannotClear) : op())
const heldAsync = <T>(op: () => Promise<T>, cannotClear: CannotClear): Promise<T> => (HOLDS ? retryHeld(op, undefined, cannotClear) : op())

/**
 * Whether a rename Windows refused is one no wait ends: onto a folder (Windows replaces no folder, with a file or a folder),
 * a folder onto a file, into its own source, or onto a read-only file. A file another process holds is none of these
 */
export function renameCannotClear(from: string, to: string): boolean {
  const target = fs.lstatSync(to, { throwIfNoEntry: false })
  if (target && (target.isDirectory() || fs.lstatSync(from, { throwIfNoEntry: false })?.isDirectory() || (target.mode & 0o200) === 0)) return true
  const inside = relative(from, to)
  return inside !== '' && !inside.startsWith('..') && !isAbsolute(inside)
}

/** Whether an `rm` Windows refused is one no wait ends: a folder without `recursive`, or a read-only file */
export function rmCannotClear(p: string, o?: { recursive?: boolean }): boolean {
  const s = fs.lstatSync(p, { throwIfNoEntry: false })
  return !!s && (s.isDirectory() ? !o?.recursive : (s.mode & 0o200) === 0)
}

const NS_PER_MS = 1_000_000n

function toStats(s: fs.BigIntStats): OsStats {
  return {
    isFile: () => s.isFile(),
    isDirectory: () => s.isDirectory(),
    isSymbolicLink: () => s.isSymbolicLink(),
    size: Number(s.size),
    mode: Number(s.mode),
    uid: Number(s.uid),
    nlink: Number(s.nlink),
    dev: s.dev,
    ino: s.ino,
    atimeMs: Number(s.atimeNs / NS_PER_MS),
    mtimeMs: Number(s.mtimeNs / NS_PER_MS),
    mtimeNs: s.mtimeNs,
    ctimeMs: Number(s.ctimeNs / NS_PER_MS),
    birthtimeMs: Number(s.birthtimeNs / NS_PER_MS),
  }
}

const constants = {
  O_RDONLY: fs.constants.O_RDONLY,
  O_WRONLY: fs.constants.O_WRONLY,
  O_RDWR: fs.constants.O_RDWR,
  O_CREAT: fs.constants.O_CREAT,
  O_EXCL: fs.constants.O_EXCL,
  O_TRUNC: fs.constants.O_TRUNC,
  O_APPEND: fs.constants.O_APPEND,
  // Windows has neither: Node leaves them undefined there
  O_NOFOLLOW: fs.constants.O_NOFOLLOW ?? 0,
  O_NONBLOCK: fs.constants.O_NONBLOCK ?? 0,
  COPYFILE_EXCL: fs.constants.COPYFILE_EXCL,
}

const handle = (h: fsp.FileHandle): OsFileHandle => ({
  fd: h.fd,
  stat: async () => toStats(await h.stat({ bigint: true })),
  read: async (buffer, offset, length, position) => ({
    bytesRead: (await h.read(buffer, offset, length, position)).bytesRead,
  }),
  write: async (data) => void (typeof data === 'string' ? await h.write(data) : await h.write(data)),
  chmod: (mode) => h.chmod(mode),
  close: () => h.close(),
})

/**
 * A recursive listing by the layer's rule (`listRecursive`): breadth first as Node's, never into a link. Node's own
 * enters a junction on Windows, and one leading to a folder above it cut the listing off without a word.
 */
async function readdirRecursiveAsync(p: string, withFileTypes: boolean): Promise<string[] | OsDirent[]> {
  const walk = recursiveListing<fs.Dirent>(p, join)
  let step = walk.next()
  while (!step.done) step = walk.next(await fsp.readdir(step.value, { withFileTypes: true }))
  return withFileTypes ? step.value.map((e) => e.entry) : step.value.map((e) => e.rel)
}

function readdirRecursiveSync(p: string, withFileTypes: boolean): string[] | OsDirent[] {
  const listed = listRecursive(p, (dir) => fs.readdirSync(dir, { withFileTypes: true }), join)
  return withFileTypes ? listed.map((e) => e.entry) : listed.map((e) => e.rel)
}

function readdirAsync(p: string, o?: { recursive?: boolean }): Promise<string[]>
function readdirAsync(p: string, o: { withFileTypes: true; recursive?: boolean }): Promise<OsDirent[]>
function readdirAsync(
  p: string,
  o?: { withFileTypes?: boolean; recursive?: boolean },
): Promise<string[] | OsDirent[]> {
  if (o?.recursive) return readdirRecursiveAsync(p, !!o.withFileTypes)
  return o?.withFileTypes ? fsp.readdir(p, { withFileTypes: true }) : fsp.readdir(p, { encoding: 'utf8' })
}
function readFileAsync(p: string): Promise<Buffer>
function readFileAsync(p: string, encoding: 'utf8'): Promise<string>
function readFileAsync(p: string, encoding?: 'utf8'): Promise<Buffer | string> {
  return encoding ? fsp.readFile(p, encoding) : fsp.readFile(p)
}

const promises: OsFilesAsync = {
  access: (p) => fsp.access(p),
  stat: async (p) => toStats(await fsp.stat(p, { bigint: true })),
  lstat: async (p) => toStats(await fsp.lstat(p, { bigint: true })),
  readdir: readdirAsync,
  readFile: readFileAsync,
  writeFile: (p, data, o) => fsp.writeFile(p, data, o),
  appendFile: (p, data, o) => fsp.appendFile(p, data, o),
  mkdir: async (p, o) => void (await fsp.mkdir(p, o)),
  mkdtemp: (prefix) => fsp.mkdtemp(prefix),
  rename: (a, b) => heldAsync(() => fsp.rename(a, b), () => renameCannotClear(a, b)),
  copyFile: (a, b, mode) => fsp.copyFile(a, b, mode),
  cp: (a, b, o?: CopyTreeOptions) => copyTreeAsync(promises, a, b, o, HOST_FAMILY, pathsOf()),
  unlink: (p) => fsp.unlink(p),
  rmdir: (p) => fsp.rmdir(p),
  rm: (p, o) => heldAsync(() => fsp.rm(p, o), () => rmCannotClear(p, o)),
  symlink: (target, p, kind?: LinkKind) => fsp.symlink(target, p, kind),
  readlink: (p) => fsp.readlink(p),
  realpath: (p) => fsp.realpath(p),
  link: (a, b) => fsp.link(a, b),
  chmod: (p, mode) => fsp.chmod(p, mode),
  utimes: (p, a, m) => fsp.utimes(p, a, m),
  open: async (p, flags, mode) => handle(await fsp.open(p, flags, mode)),
}

function statSync(p: string): OsStats
function statSync(p: string, o: { throwIfNoEntry: false }): OsStats | undefined
function statSync(p: string, o?: { throwIfNoEntry: false }): OsStats | undefined {
  const s = fs.statSync(p, { bigint: true, throwIfNoEntry: o?.throwIfNoEntry ?? true })
  return s ? toStats(s) : undefined
}
function lstatSync(p: string): OsStats
function lstatSync(p: string, o: { throwIfNoEntry: false }): OsStats | undefined
function lstatSync(p: string, o?: { throwIfNoEntry: false }): OsStats | undefined {
  const s = fs.lstatSync(p, { bigint: true, throwIfNoEntry: o?.throwIfNoEntry ?? true })
  return s ? toStats(s) : undefined
}
function readdirSync(p: string, o?: { recursive?: boolean }): string[]
function readdirSync(p: string, o: { withFileTypes: true; recursive?: boolean }): OsDirent[]
function readdirSync(p: string, o?: { withFileTypes?: boolean; recursive?: boolean }): string[] | OsDirent[] {
  if (o?.recursive) return readdirRecursiveSync(p, !!o.withFileTypes)
  return o?.withFileTypes
    ? fs.readdirSync(p, { withFileTypes: true })
    : fs.readdirSync(p, { encoding: 'utf8' })
}
function readFileSync(p: string): Buffer
function readFileSync(p: string, encoding: 'utf8'): string
function readFileSync(p: string, encoding?: 'utf8'): Buffer | string {
  return encoding ? fs.readFileSync(p, encoding) : fs.readFileSync(p)
}

const files: OsFiles = {
  constants,
  existsSync: (p) => fs.existsSync(p),
  statSync,
  lstatSync,
  readdirSync,
  readFileSync,
  writeFileSync: (p, data, o) => fs.writeFileSync(p, data, o),
  appendFileSync: (p, data, o) => fs.appendFileSync(p, data, o),
  mkdirSync: (p, o) => void fs.mkdirSync(p, o),
  mkdtempSync: (prefix) => fs.mkdtempSync(prefix),
  renameSync: (a, b) => heldSync(() => fs.renameSync(a, b), () => renameCannotClear(a, b)),
  copyFileSync: (a, b, mode) => fs.copyFileSync(a, b, mode),
  cpSync: (a, b, o) => copyTreeSync(files, a, b, o, HOST_FAMILY, pathsOf()),
  unlinkSync: (p) => fs.unlinkSync(p),
  rmdirSync: (p) => fs.rmdirSync(p),
  rmSync: (p, o) => heldSync(() => fs.rmSync(p, o), () => rmCannotClear(p, o)),
  symlinkSync: (target, p, kind) => fs.symlinkSync(target, p, kind),
  readlinkSync: (p) => fs.readlinkSync(p),
  realpathSync: (p) => fs.realpathSync(p),
  realpathNativeSync: (p) => fs.realpathSync.native(p),
  linkSync: (a, b) => fs.linkSync(a, b),
  chmodSync: (p, mode) => fs.chmodSync(p, mode),
  utimesSync: (p, a, m) => fs.utimesSync(p, a, m),
  openSync: (p, flags, mode) => fs.openSync(p, flags, mode),
  readSync: (fd, buffer, offset, length, position) => fs.readSync(fd, buffer, offset, length, position),
  writeSync: (fd, data) => (typeof data === 'string' ? fs.writeSync(fd, data) : fs.writeSync(fd, data)),
  fstatSync: (fd) => toStats(fs.fstatSync(fd, { bigint: true })),
  fchmodSync: (fd, mode) => fs.fchmodSync(fd, mode),
  fsyncSync: (fd) => fs.fsyncSync(fd),
  fsyncDirSync: (p) => {
    if (HOST_FAMILY === 'windows') return
    const fd = fs.openSync(p, 'r')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
  },
  closeSync: (fd) => fs.closeSync(fd),
  freeBytesSync: (p) => {
    try {
      // What an account without special rights may write (`bavail`), not everything free (`bfree`)
      const s = fs.statfsSync(p)
      return s.bavail * s.bsize
    } catch {
      return null
    }
  },
  createReadStream: (p, o) => fs.createReadStream(p, o),
  watch: (p, o, listener: WatchListener) =>
    fs.watch(p, { recursive: o.recursive }, (event, name) =>
      listener(event, name === null ? null : String(name)),
    ),
  promises,
}

/**
 * A Node child as an `OsChild`: its events and fields passed on. A start Node refuses at once (`EINVAL` for a Windows
 * batch file) becomes a child that never started and says so with `'error'`, as one that is not found does.
 */
class RealChild extends EventEmitter implements OsChild {
  readonly exited: Promise<OsExit & { error?: OsError }>
  readonly node: ChildProcess | null
  readonly spawnedAt: number
  constructor(
    /** Its start and exit times, for the sweep after it (`sweepLeftovers`); null when it never started */
    readonly started: GroupedChild | null,
    spawnedAt: number,
    failed?: OsError,
  ) {
    super()
    this.node = started?.child ?? null
    this.spawnedAt = spawnedAt
    const node = this.node
    // `exited` carries a start that failed: an `'error'` nobody else listens to is no crash
    this.on('error', () => {})
    this.exited = new Promise((resolve) => {
      if (!node) {
        process.nextTick(() => {
          const error = failed ?? asOsError(new Error('not started'))
          this.emit('error', error)
          resolve({ code: null, signal: null, error })
        })
        return
      }
      node.once('spawn', () => this.emit('spawn'))
      node.once('exit', (code, signal) => {
        this.emit('exit', code, signal)
        resolve({ code, signal })
      })
      node.once('close', (code: number | null, signal: NodeJS.Signals | null) =>
        this.emit('close', code, signal),
      )
      node.on('error', (e) => {
        const error = asOsError(e)
        this.emit('error', error)
        if (node.pid === undefined) resolve({ code: null, signal: null, error })
      })
    })
  }
  get pid() {
    return this.node?.pid
  }
  get stdin() {
    return this.node?.stdin ?? null
  }
  get stdout() {
    return this.node?.stdout ?? null
  }
  get stderr() {
    return this.node?.stderr ?? null
  }
  get stdio() {
    return this.node ? this.node.stdio.map((s): Readable | Writable | null => s ?? null) : [null, null, null]
  }
  get exitCode() {
    return this.node?.exitCode ?? null
  }
  get signalCode() {
    return this.node?.signalCode ?? null
  }
  get killed() {
    return this.node?.killed ?? false
  }
  /** Node's `kill`, after the layer's rule for the signal (`signalRefusal`): on Windows only TERM, KILL, INT and QUIT are sent */
  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    const refused = signalRefusal(signal, HOST_FAMILY)
    if (refused === 'ERR_UNKNOWN_SIGNAL') throw signalError(signal, refused)
    const node = this.node
    if (!node || node.exitCode !== null || node.signalCode !== null) return false
    if (refused) throw signalError(signal, refused)
    return node.kill(signal)
  }
  unref(): void {
    this.node?.unref()
  }
}

function asChild(start: () => GroupedChild): RealChild {
  const before = Date.now()
  try {
    const started = start()
    return new RealChild(started, started.spawnedAt)
  } catch (e) {
    return new RealChild(null, before, asOsError(e))
  }
}

const stdioFor = (stdio: readonly OsStdio[] | undefined): StdioOptions =>
  stdio ? [...stdio] : ['pipe', 'pipe', 'pipe']

/**
 * The shell a command line goes through, as the in-memory OS names it: on Windows ComSpec when it is a full path, else
 * System32's cmd.exe (`commandInterpreter`), read from the child's environment (Node's `shell: true` reads the host's)
 */
const shellFor = (env: Env): string => (HOST_FAMILY === 'windows' ? commandInterpreter(env) : '/bin/sh')

function start(command: string, args: readonly string[], o: StartOptions = {}, shell = false): RealChild {
  const env = o.env ?? process.env
  const options: SpawnOptions = {
    cwd: o.cwd,
    env,
    stdio: stdioFor(o.stdio),
    shell: shell ? shellFor(env) : false,
    windowsHide: true,
  }
  if (o.contained === false) {
    return asChild(() => {
      const spawnedAt = Date.now()
      return tracked(spawn(command, [...args], { ...options, windowsHide: true }), spawnedAt)
    })
  }
  return asChild(() => spawnGrouped(command, args, options))
}

/**
 * Windows (#2142): the child itself is ended first, alone (`kill`, which terminates it there), and then what it started,
 * parents before children (`stopTreeWindows`), from the process table read before the child was ended. `taskkill /T /F`
 * on the child ends the tree in no order: a program ended by taskkill reports success to an MSYS shell (Git for Windows'
 * `sh` sees status 0 from a `sleep` ended so), so a parent still running could take a stopped script's success and go
 * on, as git made the commit a stop was meant to prevent (#2141). With the child gone first, nothing above a process
 * outlives it. Read after, the table would miss a grandchild whose parent Node ended with the child (#2142).
 *
 * The price: a stop waits for the table (0.3–0.75 s), where `taskkill /T` took about 60 ms. A table that cannot be read,
 * or not within `STOP_LIST_MS` (a machine starved of CPU took over 10 s, #1773), leaves `taskkill /T`. `sweep` then finds
 * what the child started after the table was read, as everywhere.
 */
async function stop(child: OsChild, graceMs: number, o: { sweep?: boolean } = {}): Promise<OsExit> {
  if (!(child instanceof RealChild))
    throw new TypeError('realOs().processes.stop: a child the real OS started')
  const node = child.node
  const running = () => node !== null && node.exitCode === null && node.signalCode === null
  const groups = traits.hasProcessGroups
  if (node?.pid !== undefined && running()) {
    if (groups) stopTree(killHandle(node), graceMs, running)
    else await stopTreeWindows({ pid: node.pid, spawnedAt: child.started?.spawnedAt ?? child.spawnedAt }, () => void (running() && node.kill()))
  }
  const exit = await child.exited
  // What it left, created between its spawn and its exit as seen then: never up to now, when its pid may be another's
  if (child.started && o.sweep !== false) await sweepLeftovers(child.started)
  return { code: exit.code, signal: exit.signal }
}

/**
 * `stop` for several children at once, each swept after. On Windows one reading of the table before and one sweep after
 * serve them all (#2142): a PowerShell per child, twice, made a shutdown with many git calls slow
 */
async function stopAll(children: readonly OsChild[], graceMs: number): Promise<void> {
  if (traits.hasProcessGroups) {
    await Promise.all(children.map((c) => stop(c, graceMs).catch(() => {})))
    return
  }
  const real = children.map((c) => {
    if (!(c instanceof RealChild)) throw new TypeError('realOs().processes.stopAll: children the real OS started')
    return c
  })
  const alive = (node: ChildProcess) => node.exitCode === null && node.signalCode === null
  const roots = real.flatMap((c) => {
    const node = c.node
    if (node?.pid === undefined || !alive(node)) return []
    return [{ pid: node.pid, spawnedAt: c.started?.spawnedAt ?? c.spawnedAt, endRoot: () => void (alive(node) && node.kill()) }]
  })
  await stopTreesWindows(roots)
  await Promise.all(real.map((c) => c.exited))
  const ended = real.flatMap((c) => {
    const pid = c.started?.child.pid
    return c.started && pid !== undefined ? [{ pid, spawnedAt: c.started.spawnedAt, exitedAt: c.started.exitedAt() ?? Date.now() }] : []
  })
  await collectAllOrphansWindows(ended)
}

function runSync(
  command: string,
  args: readonly string[],
  o?: RunSyncOptions & { encoding?: 'utf8' },
): RunSyncResult
function runSync(
  command: string,
  args: readonly string[],
  o: RunSyncOptions & { encoding: 'buffer' },
): RunSyncResult<Buffer>
function runSync(
  command: string,
  args: readonly string[],
  o: RunSyncOptions = {},
): RunSyncResult<string | Buffer> {
  const r = spawnSync(command, [...args], {
    cwd: o.cwd,
    env: o.env ?? process.env,
    input: o.input,
    timeout: o.timeoutMs,
    maxBuffer: o.maxBuffer,
    windowsHide: true,
  })
  const text = (b: Buffer | null) =>
    o.encoding === 'buffer' ? (b ?? Buffer.alloc(0)) : (b ?? Buffer.alloc(0)).toString('utf8')
  return {
    code: r.status,
    signal: r.signal,
    stdout: text(r.stdout),
    stderr: text(r.stderr),
    ...(r.error ? { error: asOsError(r.error) } : {}),
  }
}

const family = HOST_FAMILY
const clock: Os['clock'] = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => {
    const t = setTimeout(callback, ms)
    t.unref()
    return { cancel: () => clearTimeout(t) }
  },
  sleep: (ms, o) =>
    new Promise((resolve, reject) => {
      const signal = o?.signal
      if (signal?.aborted) return reject(abortReason(signal))
      const t = setTimeout(resolve, ms)
      signal?.addEventListener('abort', () => (clearTimeout(t), reject(abortReason(signal))), { once: true })
    }),
}

let username: string | undefined

const realOsValue: Os = {
  files,
  paths: {
    path: pathsOf(),
    devNull,
    same: (a, b) => samePath(a, b, family),
    inside: (root, p) => isInside(root, p, family),
    retarget: (p, links) => retarget(p, links, family),
    key: (p) => pathKey(p, family),
    fromFileUrl: (url) => fileUrlToPath(url, family),
    toFileUrl: (p) => pathToFileUrl(p, family),
  },
  processes: {
    start: (command, args, o) => start(command, args, o),
    run: (command, args, o = {}) =>
      runChild(
        { processes: { stop }, clock, files },
        (stdio) => start(command, args, { cwd: o.cwd, env: o.env, stdio, contained: o.contained }),
        o,
      ),
    runSync,
    runShell: (line, o = {}) =>
      runChild(
        { processes: { stop }, clock, files },
        (stdio) => start(line, [], { cwd: o.cwd, env: o.env, stdio, contained: o.contained }, true),
        o,
      ),
    stop,
    stopAll,
    alive: pidAlive,
    signal: (pid, signal) => {
      const refused = signalRefusal(signal, HOST_FAMILY)
      if (refused === 'ERR_UNKNOWN_SIGNAL') throw signalError(signal, refused)
      try {
        // A signal Windows cannot send is refused only to a process that is there (Node's order: ESRCH first)
        process.kill(pid, refused ? 0 : signal)
        if (refused) throw signalError(signal, refused)
        return true
      } catch (e) {
        if (errnoCode(e) === 'ESRCH') return false
        throw asOsError(e)
      }
    },
    pid: process.pid,
  },
  tools: {
    find: (name) => whichTool(name),
    program: (name) => programPath(name),
    resolve: (command, o = {}) => resolveCommand(command, o.env ?? process.env, undefined, o.cwd),
  },
  env: {
    get: (name) => envValue(process.env, name, family),
    all: () => ({ ...process.env }),
    set: (name, value) => {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    },
    get home() {
      return homedir()
    },
    get temp() {
      return tmpdir()
    },
    execPath: process.execPath,
    get username() {
      if (username === undefined) {
        try {
          username = userInfo().username
        } catch {
          username = envValue(process.env, family === 'windows' ? 'USERNAME' : 'USER', family) ?? ''
        }
      }
      return username
    },
    cwd: () => process.cwd(),
  },
  clock,
  sqlite: {
    // The port's three and only those that are set: better-sqlite3 refuses one that is named and undefined
    open: (path, { readonly, fileMustExist, timeout } = {}) =>
      new Database(path, {
        ...(readonly !== undefined && { readonly }),
        ...(fileMustExist !== undefined && { fileMustExist }),
        ...(timeout !== undefined && { timeout }),
      }),
  },
  traits,
}

/** The machine's own OS. One for the process: it holds no state of its own. */
export function realOs(): Os {
  return realOsValue
}
