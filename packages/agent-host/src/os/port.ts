import type Database from 'better-sqlite3'
import type { PlatformPath } from 'node:path'
import type { Duplex, Readable, Writable } from 'node:stream'
import type { OsTraits, ToolLaunch } from './rules.js'

type HostPath = string

export type Env = Record<string, string | undefined>

export type OsError = Error & { code: string; syscall?: string; path?: string; dest?: string }

export interface OsStats {
  isFile(): boolean
  isDirectory(): boolean
  isSymbolicLink(): boolean
  readonly size: number
  readonly mode: number
  readonly uid: number
  readonly nlink: number
  readonly dev: bigint
  readonly ino: bigint
  readonly atimeMs: number
  readonly mtimeMs: number
  readonly mtimeNs: bigint
  readonly ctimeMs: number
  readonly birthtimeMs: number
}

export interface OsDirent {
  readonly name: string
  readonly parentPath: string
  isFile(): boolean
  isDirectory(): boolean
  isSymbolicLink(): boolean
}

export type LinkKind = 'file' | 'dir' | 'junction'

export type MkdirOptions = { recursive?: boolean; mode?: number }
export type WriteOptions = { mode?: number; flag?: 'w' | 'wx' | 'a' | 'ax' }
export type RmOptions = { recursive?: boolean; force?: boolean }
export type CopyTreeOptions = {
  recursive?: boolean
  verbatimSymlinks?: boolean
  preserveTimestamps?: boolean
  force?: boolean
  errorOnExist?: boolean
  links?: { from: string; to: string }
  stepMs?: number
}
export type OpenFlags = 'r' | 'r+' | 'w' | 'wx' | 'a' | 'ax' | number

export interface OsFileHandle {
  readonly fd: number
  stat(): Promise<OsStats>
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number | null,
  ): Promise<{ bytesRead: number }>
  write(data: string | Uint8Array): Promise<void>
  chmod(mode: number): Promise<void>
  close(): Promise<void>
}

export interface OsWatcher {
  close(): void
  on(event: 'error', listener: (error: Error) => void): this
}
export type WatchListener = (event: 'rename' | 'change', name: string | null) => void

export interface OsFileConstants {
  readonly O_RDONLY: number
  readonly O_WRONLY: number
  readonly O_RDWR: number
  readonly O_CREAT: number
  readonly O_EXCL: number
  readonly O_TRUNC: number
  readonly O_APPEND: number
  readonly O_NOFOLLOW: number
  readonly O_NONBLOCK: number
  readonly COPYFILE_EXCL: number
}

export interface OsFiles {
  readonly constants: OsFileConstants
  existsSync(path: HostPath): boolean
  statSync(path: HostPath): OsStats
  statSync(path: HostPath, options: { throwIfNoEntry: false }): OsStats | undefined
  lstatSync(path: HostPath): OsStats
  lstatSync(path: HostPath, options: { throwIfNoEntry: false }): OsStats | undefined
  readdirSync(path: HostPath, options?: { recursive?: boolean }): string[]
  readdirSync(path: HostPath, options: { withFileTypes: true; recursive?: boolean }): OsDirent[]
  readFileSync(path: HostPath): Buffer
  readFileSync(path: HostPath, encoding: 'utf8'): string
  writeFileSync(path: HostPath, data: string | Uint8Array, options?: WriteOptions): void
  appendFileSync(path: HostPath, data: string | Uint8Array, options?: { mode?: number }): void
  mkdirSync(path: HostPath, options?: MkdirOptions): void
  mkdtempSync(prefix: HostPath): HostPath
  renameSync(from: HostPath, to: HostPath): void
  copyFileSync(from: HostPath, to: HostPath, mode?: number): void
  unlinkSync(path: HostPath): void
  rmdirSync(path: HostPath): void
  rmSync(path: HostPath, options?: RmOptions): void
  symlinkSync(target: string, path: HostPath, kind?: LinkKind): void
  readlinkSync(path: HostPath): string
  realpathSync(path: HostPath): HostPath
  realpathNativeSync(path: HostPath): HostPath
  linkSync(existing: HostPath, to: HostPath): void
  chmodSync(path: HostPath, mode: number): void
  utimesSync(path: HostPath, atime: number | Date, mtime: number | Date): void
  openSync(path: HostPath, flags: OpenFlags, mode?: number): number
  readSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number | null): number
  writeSync(fd: number, data: string | Uint8Array): number
  fstatSync(fd: number): OsStats
  fchmodSync(fd: number, mode: number): void
  fsyncSync(fd: number): void
  fsyncDirSync(path: HostPath): void
  closeSync(fd: number): void
  freeBytesSync(path: HostPath): number | null
  createReadStream(path: HostPath, options?: { encoding?: 'utf8'; start?: number; end?: number }): Readable
  watch(path: HostPath, options: { recursive?: boolean }, listener: WatchListener): OsWatcher
  readonly promises: OsFilesAsync
}

export interface OsFilesAsync {
  access(path: HostPath): Promise<void>
  stat(path: HostPath): Promise<OsStats>
  lstat(path: HostPath): Promise<OsStats>
  readdir(path: HostPath, options?: { recursive?: boolean }): Promise<string[]>
  readdir(path: HostPath, options: { withFileTypes: true; recursive?: boolean }): Promise<OsDirent[]>
  readFile(path: HostPath): Promise<Buffer>
  readFile(path: HostPath, encoding: 'utf8'): Promise<string>
  writeFile(path: HostPath, data: string | Uint8Array, options?: WriteOptions): Promise<void>
  appendFile(path: HostPath, data: string | Uint8Array, options?: { mode?: number }): Promise<void>
  mkdir(path: HostPath, options?: MkdirOptions): Promise<void>
  mkdtemp(prefix: HostPath): Promise<HostPath>
  rename(from: HostPath, to: HostPath): Promise<void>
  copyFile(from: HostPath, to: HostPath, mode?: number): Promise<void>
  cp(from: HostPath, to: HostPath, options?: CopyTreeOptions): Promise<void>
  unlink(path: HostPath): Promise<void>
  rmdir(path: HostPath): Promise<void>
  rm(path: HostPath, options?: RmOptions): Promise<void>
  symlink(target: string, path: HostPath, kind?: LinkKind): Promise<void>
  readlink(path: HostPath): Promise<string>
  realpath(path: HostPath): Promise<HostPath>
  link(existing: HostPath, to: HostPath): Promise<void>
  chmod(path: HostPath, mode: number): Promise<void>
  utimes(path: HostPath, atime: number | Date, mtime: number | Date): Promise<void>
  open(path: HostPath, flags: OpenFlags, mode?: number): Promise<OsFileHandle>
}

interface OsPaths {
  readonly path: PlatformPath
  readonly devNull: HostPath
  same(a: HostPath, b: HostPath): boolean
  inside(root: HostPath, candidate: HostPath): boolean
  retarget(path: HostPath, links: { from: HostPath; to: HostPath }): HostPath | null
  key(path: HostPath): string
  fromFileUrl(url: string | URL): HostPath
  toFileUrl(path: HostPath): URL
}

export type OsExit = { code: number | null; signal: NodeJS.Signals | null }

export type OsStdio = 'pipe' | 'ignore' | 'inherit' | 'overlapped' | number

export type StartOptions = {
  cwd?: HostPath
  env?: Env
  stdio?: readonly OsStdio[]
  contained?: boolean
}

export interface OsChild {
  readonly pid: number | undefined
  readonly spawnedAt: number
  readonly stdin: Writable | null
  readonly stdout: Readable | null
  readonly stderr: Readable | null
  readonly stdio: ReadonlyArray<Readable | Writable | Duplex | null>
  readonly exitCode: number | null
  readonly signalCode: NodeJS.Signals | null
  readonly killed: boolean
  readonly exited: Promise<OsExit & { error?: OsError }>
  kill(signal?: NodeJS.Signals): boolean
  unref(): void
  on(event: 'spawn', listener: () => void): this
  on(event: 'exit' | 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
  on(event: 'error', listener: (error: OsError) => void): this
  once(event: 'spawn', listener: () => void): this
  once(event: 'exit' | 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
  once(event: 'error', listener: (error: OsError) => void): this
  off(event: 'spawn', listener: () => void): this
  off(event: 'exit' | 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
  off(event: 'error', listener: (error: OsError) => void): this
}

export type PastHostRun = { launch: ToolLaunch; cwd: string; env: Env; out: string; err: string; started: (pid: number) => void }

export type RunPastHost = (run: PastHostRun) => Promise<number | null>

export type RunOptions = {
  cwd?: HostPath
  env?: Env
  input?: string | Uint8Array
  timeoutMs?: number
  maxBuffer?: number
  signal?: AbortSignal
  stdoutFile?: HostPath
  onChild?: (child: OsChild) => void
  onStdout?: (chunk: Buffer) => boolean | void
  stderrKeep?: { bytes: number; from: 'head' | 'tail' }
  stopGraceMs?: number
  contained?: boolean
}

export type RunResult = OsExit & {
  stdout: Buffer
  stderr: Buffer
  ended?: 'timeout' | 'overflow' | 'aborted' | 'stopped'
}

export type RunSyncOptions = Omit<RunOptions, 'cwd' | 'signal' | 'stdoutFile'> & {
  encoding?: 'utf8' | 'buffer'
}

export type RunSyncResult<T extends string | Buffer = string> = OsExit & {
  stdout: T
  stderr: T
  error?: OsError
}

export interface OsProcesses {
  start(command: string, args: readonly string[], options?: StartOptions): OsChild
  run(command: string, args: readonly string[], options?: RunOptions): Promise<RunResult>
  runSync(
    command: string,
    args: readonly string[],
    options?: RunSyncOptions & { encoding?: 'utf8' },
  ): RunSyncResult
  runSync(
    command: string,
    args: readonly string[],
    options: RunSyncOptions & { encoding: 'buffer' },
  ): RunSyncResult<Buffer>
  runShell(commandLine: string, options?: Omit<RunOptions, 'stdoutFile'>): Promise<RunResult>
  stop(child: OsChild, graceMs: number, options?: { sweep?: boolean }): Promise<OsExit>
  stopAll(children: readonly OsChild[], graceMs: number): Promise<void>
  alive(pid: number): boolean
  signal(pid: number, signal: NodeJS.Signals): boolean
  readonly pid: number
}

interface OsTools {
  find(name: string): HostPath | null
  program(name: string): HostPath
  resolve(command: string, options?: { cwd?: HostPath; env?: Env }): ToolLaunch
}

interface OsEnv {
  get(name: string): string | undefined
  all(): Env
  set(name: string, value: string | undefined): void
  readonly home: HostPath
  readonly temp: HostPath
  readonly execPath: HostPath
  readonly username: string
  cwd(): HostPath
}

type Timer = { cancel(): void }

export interface OsClock {
  now(): number
  setTimeout(callback: () => void, ms: number): Timer
  sleep(ms: number, options?: { signal?: AbortSignal }): Promise<void>
}

type SqliteOptions = { readonly?: boolean; fileMustExist?: boolean; timeout?: number }

export interface SqliteReads {
  all<Row>(sql: string, args: readonly unknown[], first?: boolean): Promise<Row[]>
  stop(): Promise<void>
}

interface OsSqlite {
  open(path: HostPath, options?: SqliteOptions): Database.Database
  onWorker(path: HostPath): SqliteReads
}

export interface Os {
  readonly files: OsFiles
  readonly paths: OsPaths
  readonly processes: OsProcesses
  readonly tools: OsTools
  readonly env: OsEnv
  readonly clock: OsClock
  readonly sqlite: OsSqlite
  readonly traits: OsTraits
}
