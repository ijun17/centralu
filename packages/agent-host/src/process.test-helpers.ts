import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { eventually } from '../../../tooling/test-timing.js'
import { pidAlive } from './os/kill-tree.js'

export const fileHolding = <T>(file: string, parse: (text: string) => T, ms = 10_000): Promise<T> => eventually(() => parse(readFileSync(file, 'utf8')), ms)

export const pidIn = (file: string, ms?: number): Promise<number> => fileHolding(file, (text) => (/^\d+\s*$/.test(text) ? Number(text) : 0), ms)

export const alive = (pid: number): boolean => pidAlive(pid)

export const parentOf = (pid: number): number => Number(spawnSync('ps', ['-o', 'ppid=', '-p', String(pid)]).stdout)

export async function processIn(cwd: string): Promise<() => Promise<void>> {
  const child = spawn(process.execPath, ['-e', 'process.stdout.write("up"); setInterval(() => {}, 1000)'], { cwd, stdio: ['ignore', 'pipe', 'ignore'] })
  const ended = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  await new Promise((resolve) => child.stdout.once('data', resolve))
  return () => (child.kill(), ended)
}

const UNTIL_THE_PARENT_IS_NO_SHELL = 'while read -r name < /proc/$$/comm && [ "$name" = sh ]; do :; done'

export async function withZombie<T>(use: (ended: number, parent: number) => T | Promise<T>): Promise<T> {
  const parent = spawn('sh', ['-c', `${UNTIL_THE_PARENT_IS_NO_SHELL} & echo $!; exec sleep 30`], { stdio: ['ignore', 'pipe', 'ignore'] })
  try {
    const ended = Number((await new Promise<string>((resolve) => parent.stdout.once('data', (d: Buffer) => resolve(d.toString())))).trim())
    await eventually(() => readFileSync(`/proc/${ended}/stat`, 'utf8').split(') ').at(-1)?.[0] === 'Z')
    if (parent.pid === undefined) throw new Error('the shell that holds the zombie did not start')
    return await use(ended, parent.pid)
  } finally {
    parent.kill('SIGKILL')
  }
}

export function ownProcesses(isAlive: (pid: number) => boolean = alive) {
  const seenEnd = new Set<number>()
  return {
    alive(pid: number): boolean {
      const here = isAlive(pid)
      if (!here) seenEnd.add(pid)
      return here
    },
    sawEnd(pid: number): void {
      seenEnd.add(pid)
    },
    async endAfter(pids: Iterable<number>, ms: number, opts: { signal?: NodeJS.Signals; group?: boolean } = {}): Promise<void> {
      const list = [...pids].filter((pid) => pid > 0)
      const deadline = Date.now() + ms
      const left = () => list.filter((pid) => !seenEnd.has(pid) && this.alive(pid))
      while (left().length > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25))
      this.end(list, opts)
    },
    end(pids: Iterable<number>, opts: { signal?: NodeJS.Signals; group?: boolean } = {}): void {
      for (const pid of pids) {
        if (!(pid > 0) || seenEnd.has(pid)) continue
        try {
          process.kill(opts.group ? -pid : pid, opts.signal ?? 'SIGKILL')
        } catch {}
      }
    },
    forget(pids: Iterable<number>): void {
      for (const pid of pids) seenEnd.delete(pid)
    },
  }
}
