import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'vitest'
import { powershell } from '../os.js'
import { alive } from '../process.test-helpers.js'

export function plantTreeScript(dir: string): string {
  const script = join(dir, 'tree.cjs')
  writeFileSync(
    script,
    [
      "const { spawn } = require('node:child_process')",
      "const { appendFileSync } = require('node:fs')",
      'const [pidFile, depth] = process.argv.slice(2)',
      "process.on('SIGHUP', () => {})",
      'if (Number(depth) > 0) {',
      "  spawn(process.execPath, [__filename, pidFile, String(Number(depth) - 1)], { detached: true, stdio: 'ignore', windowsHide: true }).unref()",
      '}',
      "appendFileSync(pidFile, depth + ' ' + process.pid + '\\n')",
      'setInterval(() => {}, 1000)',
    ].join('\n'),
  )
  return script
}

export function consoleHosts(): number[] {
  const query = `Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid} AND (Name='conhost.exe' OR Name='OpenConsole.exe')" | ForEach-Object { $_.ProcessId }`
  const out = execFileSync(powershell(), ['-NoProfile', '-NonInteractive', '-Command', query], { encoding: 'utf8', timeout: 60_000, windowsHide: true })
  return out.split(/\r?\n/).filter(Boolean).map(Number)
}

export function processCounters(): { threads: number; handles: number; privateMb: number } {
  const query = `$p = Get-Process -Id ${process.pid}; "$($p.Threads.Count) $($p.HandleCount) $($p.PrivateMemorySize64)"`
  const [threads, handles, bytes] = execFileSync(powershell(), ['-NoProfile', '-NonInteractive', '-Command', query], { encoding: 'utf8', timeout: 60_000, windowsHide: true })
    .trim()
    .split(/\s+/)
    .map(Number)
  return { threads: threads!, handles: handles!, privateMb: Math.round(bytes! / 1048576) }
}

export function treePids(pidFile: string): number[] {
  if (!existsSync(pidFile)) return []
  return readFileSync(pidFile, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [depth, pid] = line.split(' ').map(Number)
      return { depth: depth!, pid: pid! }
    })
    .sort((a, b) => b.depth - a.depth)
    .map((row) => row.pid)
}

export { alive }

export async function settle<T>(read: () => T, ok: (v: T) => boolean, ms: number): Promise<T> {
  const deadline = Date.now() + ms
  let v = read()
  while (!ok(v) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25))
    v = read()
  }
  return v
}

export async function cleanUp(pids: readonly number[], test: TestContext): Promise<void> {
  if (test.task.result?.state !== 'fail') return
  for (const pid of pids) {
    try {
      process.kill(pid)
    } catch {}
  }
  await settle(() => pids.filter(alive), (left) => left.length === 0, 5_000)
}
