import type { Readable } from 'node:stream'
import { ownProcesses } from '../process.test-helpers.js'

export function fakeAgentCli(opts: { ignoreTerm?: boolean; crash?: boolean; pidFile?: string } = {}): { command: string; args: string[] } {
  const ignore = opts.ignoreTerm ? "process.on('SIGTERM', () => {});" : ''
  const toFile = opts.pidFile ? `require('node:fs').writeFileSync(${JSON.stringify(opts.pidFile)}, String(helper.pid));` : ''
  const script = [
    "const { spawn } = require('node:child_process')",
    ignore,
    `const helper = spawn(process.execPath, ['-e', ${JSON.stringify(`${ignore}console.log('up'); setInterval(() => {}, 1000)`)}], { stdio: ['ignore', 'pipe', 'ignore'], detached: process.platform === 'win32' })`,
    `helper.stdout.once('data', () => { ${toFile} process.stdout.write(helper.pid + '\\n'); helper.stdout.destroy(); ${opts.crash ? 'setTimeout(() => process.exit(3), 100)' : ''} })`,
    "process.stdin.on('end', () => process.exit(0))",
    'process.stdin.resume()',
    'setInterval(() => {}, 1000)',
  ].join('\n')
  return { command: process.execPath, args: ['-e', script] }
}

export function helperPid(stdout: Readable): Promise<number> {
  return new Promise((resolve, reject) => {
    let got = ''
    const t = setTimeout(() => reject(new Error(`the fake CLI printed no pid: ${got}`)), 10_000)
    const onData = (d: Buffer | string) => {
      got += d.toString()
      const nl = got.indexOf('\n')
      if (nl < 0) return
      clearTimeout(t)
      stdout.off('data', onData)
      const pid = Number(got.slice(0, nl).trim())
      seen.forget([pid])
      resolve(pid)
    }
    stdout.on('data', onData)
  })
}

const seen = ownProcesses()

export const alive = (pid: number): boolean => seen.alive(pid)

export function ownCli(cli: { pid?: number; once(event: 'exit', listener: () => void): unknown }): number {
  const pid = cli.pid!
  seen.forget([pid])
  cli.once('exit', () => seen.sawEnd(pid))
  return pid
}

export function ownPid(pid: number): number {
  seen.forget([pid])
  return pid
}

export async function goneWithin(pid: number, ms: number): Promise<boolean> {
  const end = Date.now() + ms
  while (alive(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 25))
  return !alive(pid)
}

export function killLeftovers(pids: number[]): void {
  const left = pids.splice(0)
  seen.end(left)
  seen.forget(left)
}
