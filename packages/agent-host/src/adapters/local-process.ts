import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough, Readable, type Writable } from 'node:stream'
import { KILL_GRACE_MS, groupsChanged, hasProcessGroups, killTree, noteGroups, pidAlive, stopGroup, stopTree, type KillOs, type NotedGroups } from '../os/kill-tree.js'
import { killHandle, spawnGrouped, sweepLeftovers, tracked, type GroupedChild } from '../dev-services/grouped-child.js'
import { ExitAfterDrain } from '../exit-after-drain.js'
import { Tail } from '../kernel/stream-text.js'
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
  FIND_CLI +
  '{ g=; while read -r l; do case $l in =) exit;; +*) g="$g ${l#+}";; -*) n=; for p in $g; do [ "$p" = "${l#-}" ] || n="$n $p"; done; g=$n;; esac; done; ' +
  'for p in $g $(' +
  watchTreeGroups() +
  '); do kill -9 -"$p" 2>/dev/null; done; kill -9 0 2>/dev/null; } <&3 >/dev/null 2>&1 4>&- & exec "$@" 3<&- 4>&-'

function watchTreeGroups(): string {
  return (
    'ps -A -o pid= -o ppid= -o pgid= 2>/dev/null | awk -v r="$$" \'{ p[$1] = $2; g[$1] = $3 } END { d[r] = 1; ' +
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
  private readonly tail = new Tail(STDERR_TAIL)
  private groups: NotedGroups = new Map()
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
    child.stdio[3]?.on('error', () => {})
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
        ? spawnGrouped('/bin/sh', ['-c', HOST_WATCH, 'centralu-agent', spec.command, ...spec.args], { cwd: spec.cwd, env: spec.env, stdio: ['pipe', 'pipe', 'pipe', 'pipe', 'pipe'] }, os?.platform)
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

  noteTree(heldOnly = false): Promise<void> {
    const pid = this.child.pid
    if (pid === undefined || this.ended || !this.grouped) return Promise.resolve()
    this.noting ??= noteGroups(pid, this.groups, this.os?.platform, heldOnly)
      .then((groups) => {
        if (this.ended) return
        if (!heldOnly) this.tellWatch(this.groups, groups)
        this.groups = groups
        if (groups.size === 0) this.stopGroupClock()
        else if (!this.groupClock) {
          this.groupClock = setInterval(() => void (groupsChanged(this.groups) && this.noteTree(heldOnly)), GROUP_CHECK_MS)
          this.groupClock.unref?.()
        }
      })
      .finally(() => {
        this.noting = null
      })
    return this.noting
  }

  commandsLeft(): boolean {
    return [...this.groups.values()].some((g) => g.left)
  }

  private tellWatch(before: NotedGroups, after: NotedGroups): void {
    const watch = this.child.stdio[3]
    if (!watch || !('write' in watch) || watch.destroyed) return
    const lines = [...[...after.keys()].filter((g) => !before.has(g)).map((g) => `+${g}`), ...[...before.keys()].filter((g) => !after.has(g)).map((g) => `-${g}`)]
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
    const watch = this.child.stdio[3]
    if (this.spec.opensBrowser && !this.killed) {
      if (watch && 'write' in watch) watch.end('=\n')
    } else {
      if (watch && 'destroy' in watch) watch.destroy()
      this.sweep()
    }
    if (!this.stdout.readableEnded) this.stdout.once('end', () => this.exitReport.drained())
    this.exitReport.exited(this.stdout.readableEnded)
  }

  private sweep(): void {
    const pid = this.child.pid
    if (pid === undefined) return
    this.stopGroupClock()
    for (const [g, { heldOnly }] of this.groups) if (!heldOnly || pidAlive(g)) stopGroup(g, KILL_GRACE_MS)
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
