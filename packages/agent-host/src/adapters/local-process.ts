import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough, Readable, type Writable } from 'node:stream'
import { KILL_GRACE_MS, groupsChanged, hasProcessGroups, killTree, noteGroups, stopGroup, stopTree, type KillOs, type NotedGroups } from '../os/kill-tree.js'
import { killHandle, spawnGrouped, sweepLeftovers, tracked, type GroupedChild } from '../dev-services/grouped-child.js'
import { ExitAfterDrain } from '../exit-after-drain.js'
import { Tail } from '../kernel/stream-text.js'
import { errorMessage } from '@cc/protocol'
import type { AgentProcess, AgentSpawnSpec } from './contract.js'

export type LocalProcessOs = KillOs

export type LocalSpawnSpec = AgentSpawnSpec & {
  signal?: AbortSignal
}

export const FIND_CLI =
  'case $1 in */*) [ -e "$1" ] || { echo enoent >&4; exit 127; }; ' +
  'if [ -d "$1" ] || [ ! -x "$1" ]; then echo eacces >&4; exit 126; fi;; ' +
  '*) (IFS=:; set -f; e=2; for d in ${PATH+$PATH:}/dev/null; do f=${d:-.}/$1; if [ -f "$f" ] && [ -x "$f" ]; then exit 0; fi; ' +
  '[ -e "$f" ] && e=1; done; exit $e); case $? in 1) echo eacces >&4; exit 126;; 2) echo enoent >&4; exit 127;; esac;; esac; '

export const HOST_WATCH =
  'trap "" TERM; g=; while read -r l; do case $l in =) exit;; +*) g="$g ${l#+}";; -*) n=; for p in $g; do [ "$p" = "${l#-}" ] || n="$n $p"; done; g=$n;; esac; done <&3; kill -STOP -"$1"; for p in $g $(' +
  watchTreeGroups() +
  ') "$1"; do kill -9 -"$p"; done'

function startWatch(pid: number, input: Writable, env: AgentSpawnSpec['env'], platform?: NodeJS.Platform): ChildProcess | null {
  const unwatched = (e: unknown) => console.error(`[agent] nothing watches over pid ${pid}: ${errorMessage(e)}`)
  try {
    const { child } = spawnGrouped('/bin/sh', ['-c', HOST_WATCH, 'centralu-watch', String(pid)], { cwd: '/', env, stdio: ['ignore', 'ignore', 'ignore', 'pipe', input] }, platform)
    child.on('error', unwatched)
    child.stdio[3]?.on('error', () => {})
    return child
  } catch (e) {
    unwatched(e)
    return null
  }
}

function watchTreeGroups(): string {
  return (
    'ps -A -o pid= -o ppid= -o pgid= 2>/dev/null | awk -v r="$1" \'{ p[$1] = $2; g[$1] = $3 } END { d[r] = 1; ' +
    'do { c = 0; for (k in p) if (!(k in d) && (p[k] in d)) { d[k] = 1; c = 1 } } while (c); ' +
    'for (k in d) if (g[k] != g[r] && g[k] > 1) print g[k] }\''
  )
}

const GROUP_CHECK_MS = 2_000

const STDERR_TAIL = 8 * 1024

export class LocalAgentProcess extends EventEmitter implements AgentProcess {
  readonly stdin: Writable
  readonly stdout: Readable
  readonly stderr: Readable | null
  killed = false
  private readonly watch: ChildProcess | null
  private readonly tail = new Tail(STDERR_TAIL)
  private groups: NotedGroups = new Set()
  private groupClock: ReturnType<typeof setInterval> | null = null
  private noting: Promise<void> | null = null
  private readonly status: Promise<void>
  private readonly exitReport = new ExitAfterDrain(() => this.emit('exit', this.child.exitCode, this.child.signalCode))

  private constructor(
    private readonly child: ChildProcess,
    private readonly started: GroupedChild,
    private readonly os: LocalProcessOs | undefined,
    private readonly spec: AgentSpawnSpec,
  ) {
    super()
    this.stdin = child.stdin!
    this.stdout = child.stdout!
    this.stderr = child.stderr
    child.stderr?.on('data', (d: Buffer) => this.tail.push(d))
    child.stdin?.on('error', () => {})
    this.watch = spec.endsWithHost && this.grouped && child.pid !== undefined ? startWatch(child.pid, this.stdin, spec.env, os?.platform) : null
    this.status = this.readStatus(child.stdio[4])
    child.on('error', (e) => {
      this.emit('error', e)
      if (child.pid === undefined) this.onExit()
    })
    child.once('exit', () => void this.status.then(() => this.onExit()))
  }

  static spawn(spec: LocalSpawnSpec, os?: LocalProcessOs): LocalAgentProcess {
    let started: ReturnType<typeof spawnGrouped>
    try {
      const watched = !!spec.endsWithHost && hasProcessGroups(os?.platform)
      started = watched
        ? spawnGrouped('/bin/sh', ['-c', FIND_CLI + 'exec "$@" 3<&- 4>&-', 'centralu-agent', spec.command, ...spec.args], { cwd: spec.cwd, env: spec.env, stdio: ['pipe', 'pipe', 'pipe', 'ignore', 'pipe'] }, os?.platform)
        : spawnGrouped(spec.command, spec.args, { cwd: spec.cwd, env: spec.env, stdio: ['pipe', 'pipe', 'pipe'] }, os?.platform)
    } catch (err) {
      started = tracked(notStarted(err as Error), Date.now())
    }
    const p = new LocalAgentProcess(started.child, started, os, spec)
    if (spec.signal) {
      if (spec.signal.aborted) p.kill('SIGTERM')
      else spec.signal.addEventListener('abort', () => p.kill('SIGTERM'), { once: true })
    }
    return p
  }

  private readStatus(pipe: Readable | Writable | null | undefined): Promise<void> {
    if (!(pipe instanceof Readable)) return Promise.resolve()
    const r = pipe
    let said = ''
    r.on('data', (d: Buffer) => (said += d.toString()))
    return new Promise((resolve) => {
      const done = () => {
        const code = said.includes('enoent') ? 'ENOENT' : said.includes('eacces') ? 'EACCES' : null
        if (code) this.emit('error', startError(code, this.spec))
        resolve()
      }
      r.once('end', done)
      r.once('error', () => resolve())
    })
  }

  get pid(): number | undefined {
    return this.child.pid
  }

  get exitCode(): number | null {
    return this.child.exitCode
  }

  get signalCode(): NodeJS.Signals | null {
    return this.child.signalCode
  }

  noteTree(): Promise<void> {
    if (this.noting) return this.noting.then(() => this.noting ?? this.noteTree())
    const pid = this.child.pid
    if (pid === undefined || this.ended || !this.grouped) return Promise.resolve()
    this.noting = noteGroups(pid, this.groups)
      .then((below) => {
        if (this.ended) return
        const groups = this.stdin.writableEnded ? new Set([...this.groups, ...below]) : below
        this.tellWatch(this.groups, groups)
        this.groups = groups
        if (groups.size === 0) this.stopGroupClock()
        else if (!this.groupClock) {
          this.groupClock = setInterval(() => void (groupsChanged(this.groups) && this.noteTree()), GROUP_CHECK_MS)
          this.groupClock.unref?.()
        }
      })
      .finally(() => {
        this.noting = null
      })
    return this.noting
  }

  private tellWatch(before: NotedGroups, after: NotedGroups): void {
    const watch = this.watch?.stdio[3]
    if (!watch || !('write' in watch) || watch.destroyed) return
    const lines = [...[...after].filter((g) => !before.has(g)).map((g) => `+${g}`), ...[...before].filter((g) => !after.has(g)).map((g) => `-${g}`)]
    if (lines.length) watch.write(lines.join('\n') + '\n')
  }

  private stopGroupClock(): void {
    if (this.groupClock) clearInterval(this.groupClock)
    this.groupClock = null
  }

  stderrTail(): string {
    return this.tail.text
  }

  private get ended(): boolean {
    return this.child.exitCode !== null || this.child.signalCode !== null
  }

  private get grouped(): boolean {
    return hasProcessGroups(this.os?.platform)
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    if (this.ended || this.child.pid === undefined) return false
    this.killed = true
    if (!this.grouped || signal === 'SIGKILL') killTree(killHandle(this.child), 'SIGKILL', this.os)
    else if (signal === 'SIGTERM') stopTree(killHandle(this.child), KILL_GRACE_MS, () => !this.ended, this.os)
    else {
      try {
        process.kill(-this.child.pid, signal)
      } catch {
        this.child.kill(signal)
      }
    }
    return true
  }

  private onExit(): void {
    const watch = this.watch?.stdio[3]
    if (this.spec.opensBrowser && !this.killed) {
      if (watch && 'write' in watch) watch.end('=\n')
    } else this.sweep()
    if (!this.stdout.readableEnded) this.stdout.once('end', () => this.exitReport.drained())
    this.exitReport.exited(this.stdout.readableEnded)
  }

  private sweep(): void {
    const pid = this.child.pid
    if (pid === undefined) return
    this.stopGroupClock()
    for (const g of this.groups) stopGroup(g, KILL_GRACE_MS)
    setTimeout(() => this.watch?.kill('SIGKILL'), KILL_GRACE_MS).unref()
    void sweepLeftovers(this.started, this.os?.platform, this.os).then((ended) => {
      if (ended.length > 0) console.error(`[agent] ended ${ended.length} process(es) pid ${pid} left running: ${ended.join(', ')}`)
    })
  }
}

function startError(code: 'ENOENT' | 'EACCES', spec: AgentSpawnSpec): Error {
  const errno = code === 'ENOENT' ? -2 : -13
  return Object.assign(new Error(`spawn ${spec.command} ${code}`), { code, errno, syscall: `spawn ${spec.command}`, path: spec.command, spawnargs: spec.args })
}

function notStarted(err: Error): ChildProcess {
  const stand = new EventEmitter() as ChildProcess
  const stdout = new PassThrough()
  stdout.end()
  const stdin = new PassThrough()
  Object.assign(stand, { stdin, stdout, stderr: null, stdio: [stdin, stdout, null], pid: undefined, exitCode: null, signalCode: null, kill: () => false })
  process.nextTick(() => stand.emit('error', err))
  return stand
}

export function spawnLocalAgent(spec: LocalSpawnSpec, os?: LocalProcessOs): LocalAgentProcess {
  return LocalAgentProcess.spawn(spec, os)
}
