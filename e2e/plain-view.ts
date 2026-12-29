import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { footprintOf } from './vm-regions.js'

export type View = { run: (code: string) => Promise<unknown>; collect: () => Promise<unknown>; pid: number; close: () => Promise<unknown> }

const mb = (n: number) => Math.round(n * 10) / 10

export const memoryOf = (pid: number): { mb: number; text: string } => {
  const f = footprintOf(execFileSync('sudo', ['-n', 'footprint', '-p', String(pid)], { maxBuffer: 1 << 24 }).toString())
  if (!f) throw new Error(`footprint printed no total for ${pid}`)
  const regions = Object.entries(f.regionsMB).filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).map(([name, n]) => `${name} ${mb(n)}`)
  return { mb: mb(f.totalMB), text: `${mb(f.totalMB)} MB (${regions.join(', ')})` }
}

export const buildPlainView = (): string => {
  const contents = path.join(mkdtempSync(path.join(tmpdir(), 'plain-view-')), 'PlainView.app', 'Contents')
  const program = path.join(contents, 'MacOS', 'PlainView')
  mkdirSync(path.dirname(program), { recursive: true })
  writeFileSync(
    path.join(contents, 'Info.plist'),
    '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>test.plain-view</string><key>CFBundleExecutable</key><string>PlainView</string><key>NSAppTransportSecurity</key><dict><key>NSAllowsArbitraryLoads</key><true/></dict></dict></plist>',
  )
  execFileSync('swiftc', ['-swift-version', '5', '-o', program, path.join(import.meta.dirname, 'plain-view.swift')], { stdio: 'inherit' })
  return program
}
export const plainView = async (program: string, address: string, env: Record<string, string> = {}): Promise<View> => {
  const child = spawn(program, [address], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env } })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const answer = async (wanted: string): Promise<string> => {
    const line = String((await lines.next()).value)
    if (!line.startsWith(wanted)) throw new Error(`the view said: ${line}`)
    return line
  }
  const pid = Number((await answer('ready ')).slice(6))
  const send = async (line: string) => {
    child.stdin.write(`${line}\n`)
    return (await answer('done')).slice(5)
  }
  return {
    run: (code) => send(Buffer.from(code).toString('base64')),
    collect: () => send('gc'),
    pid,
    close: () => new Promise((r) => child.once('exit', r) && child.stdin.end()),
  }
}
