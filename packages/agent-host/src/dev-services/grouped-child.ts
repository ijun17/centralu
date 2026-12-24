import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { constants } from 'node:os'
import { startFolder } from '../os.js'
import { KILL_GRACE_MS, collectOrphansWindows, hasProcessGroups, stopGroup, type EndedRoot, type KillablePty, type LeftoverOs } from '../os/kill-tree.js'

export type GroupedChild = {
  child: ChildProcess
  spawnedAt: number
  exitedAt(): number | null
}

export function tracked(child: ChildProcess, spawnedAt: number): GroupedChild {
  let exitedAt: number | null = null
  child.once('exit', () => {
    exitedAt = Date.now()
  })
  return { child, spawnedAt, exitedAt: () => exitedAt }
}

export function spawnGrouped(command: string, args: readonly string[], opts: SpawnOptions, platform?: NodeJS.Platform): GroupedChild {
  const spawnedAt = Date.now()
  const child = spawn(command, [...args], { ...opts, cwd: startFolder(opts.cwd, platform), detached: hasProcessGroups(platform), windowsHide: true })
  return tracked(child, spawnedAt)
}

const isSignal = (name: string): name is NodeJS.Signals => Object.prototype.hasOwnProperty.call(constants.signals, name)

function signalNamed(name: string): NodeJS.Signals {
  if (!isSignal(name)) throw new TypeError(`Unknown signal: ${name}`)
  return name
}

export function killHandle(child: ChildProcess): KillablePty {
  return { pid: child.pid, kill: (signal?: string) => void child.kill(signal === undefined ? undefined : signalNamed(signal)) }
}

function sweepExited(root: EndedRoot, platform?: NodeJS.Platform, os?: LeftoverOs): Promise<number[]> {
  if (hasProcessGroups(platform)) {
    stopGroup(root.pid, KILL_GRACE_MS)
    return Promise.resolve([])
  }
  return collectOrphansWindows(root, os).catch(() => [])
}

export function sweepLeftovers(started: GroupedChild, platform?: NodeJS.Platform, os?: LeftoverOs): Promise<number[]> {
  const pid = started.child.pid
  if (pid === undefined) return Promise.resolve([])
  return sweepExited({ pid, spawnedAt: started.spawnedAt, exitedAt: started.exitedAt() ?? Date.now() }, platform, os)
}
