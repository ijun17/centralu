import Database from 'better-sqlite3'
import { spawn, spawnSync, type ChildProcess, type SpawnOptions, type StdioOptions } from 'node:child_process'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import { EventEmitter } from 'node:events'
import type { Readable, Writable } from 'node:stream'
import { devNull, homedir, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { collectAllOrphansWindows, pidAlive, stopTree, stopTreeWindows, stopTreesWindows } from './kill-tree.js'
import {
  killHandle,
  spawnGrouped,
  sweepLeftovers,
  tracked,
  type GroupedChild,
} from '../dev-services/grouped-child.js'
import { whichTool } from '../env-path.js'
import { HOST_PLATFORM, familyOf, losesWatchedChanges, pathsOf, startFolder, traitsFor } from '../os.js'
import { programPath, resolveCommand } from '../tool-launch.js'
import { WorkerReads } from './worker-reads.js'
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
import { copyTreeAsync } from './copy.js'
import { retryHeld, retryHeldSync, type CannotClear, type HeldRetry } from './held.js'
import { runChild } from './run.js'
import { watchAgain } from './watch-again.js'

export const HOST_FAMILY: OsFamily = familyOf(HOST_PLATFORM)

const traits = traitsFor()

const HOLDS = HOST_FAMILY === 'windows'
export const held = <T>(op: () => T, wait?: (ms: number) => void, retried?: HeldRetry, cannotClear?: CannotClear): T =>
  HOLDS ? retryHeldSync(op, wait, retried, cannotClear) : op()
const heldAsync = <T>(op: () => Promise<T>, cannotClear?: CannotClear): Promise<T> => (HOLDS ? retryHeld(op, undefined, cannotClear) : op())

function renameCannotClear(from: string, to: string): boolean {
  try {
    const source = fs.lstatSync(from, { bigint: true, throwIfNoEntry: false })
    if (!source?.isSymbolicLink() && isInside(from, to, HOST_FAMILY) && !samePath(from, to, HOST_FAMILY)) return true
    const target = fs.lstatSync(to, { bigint: true, throwIfNoEntry: false })
    if (!target || target.ino === source?.ino) return false
    return target.isDirectory() || (target.mode & 0o200n) === 0n
  } catch {
    return false
  }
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
  rm: (p, o) => heldAsync(() => fsp.rm(p, o)),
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

const watchOnce: OsFiles['watch'] = (p, o, listener) =>
  fs.watch(p, { recursive: o.recursive }, (event, name) =>
    listener(event, name === null ? null : String(name)),
  )

const modifiedAt = (p: string): bigint | null => {
  try {
    return statSync(p).mtimeNs
  } catch {
    return null
  }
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
  renameSync: (a, b) => held(() => fs.renameSync(a, b), undefined, undefined, () => renameCannotClear(a, b)),
  copyFileSync: (a, b, mode) => fs.copyFileSync(a, b, mode),
  unlinkSync: (p) => fs.unlinkSync(p),
  rmdirSync: (p) => fs.rmdirSync(p),
  rmSync: (p, o) => held(() => fs.rmSync(p, o)),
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
      const s = fs.statfsSync(p)
      return s.bavail * s.bsize
    } catch {
      return null
    }
  },
  createReadStream: (p, o) => fs.createReadStream(p, o),
  watch: losesWatchedChanges() ? watchAgain(watchOnce, modifiedAt) : watchOnce,
  promises,
}

class RealChild extends EventEmitter implements OsChild {
  readonly exited: Promise<OsExit & { error?: OsError }>
  readonly node: ChildProcess | null
  readonly spawnedAt: number
  constructor(
    readonly started: GroupedChild | null,
    spawnedAt: number,
    failed?: OsError,
  ) {
    super()
    this.node = started?.child ?? null
    this.spawnedAt = spawnedAt
    const node = this.node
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
      return tracked(spawn(command, [...args], { ...options, cwd: startFolder(o.cwd), windowsHide: true }), spawnedAt)
    })
  }
  return asChild(() => spawnGrouped(command, args, options))
}

async function stop(child: OsChild, graceMs: number, o: { sweep?: boolean } = {}): Promise<OsExit> {
  if (!(child instanceof RealChild))
    throw new TypeError('realOs().processes.stop: a child the real OS started')
  const node = child.node
  const running = () => node !== null && node.exitCode === null && node.signalCode === null
  const groups = traits.hasProcessGroups
  if (node?.pid !== undefined && running()) {
    if (groups) stopTree(killHandle(node), graceMs, running)
    else await stopTreeWindows({ pid: node.pid, spawnedAt: child.started?.spawnedAt ?? child.spawnedAt, startedHidden: true }, () => void (running() && node.kill()))
  }
  const exit = await child.exited
  if (child.started && o.sweep !== false) await sweepLeftovers(child.started)
  return { code: exit.code, signal: exit.signal }
}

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
    return [{ pid: node.pid, spawnedAt: c.started?.spawnedAt ?? c.spawnedAt, startedHidden: true, endRoot: () => void (alive(node) && node.kill()) }]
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
    open: (path, { readonly, fileMustExist, timeout } = {}) =>
      new Database(path, {
        ...(readonly !== undefined && { readonly }),
        ...(fileMustExist !== undefined && { fileMustExist }),
        ...(timeout !== undefined && { timeout }),
      }),
    onWorker: (path) => new WorkerReads(path),
  },
  traits,
}

export function realOs(): Os {
  return realOsValue
}
