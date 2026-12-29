import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { webkit } from '@playwright/test'
import { screenshotPng } from './fixtures/heavy-store.js'
import { footprintOf } from './vm-regions.js'

type Way = 'nothing' | 'shown' | 'later' | 'canvas' | 'http'
type Plan = { name: string; way: Way; count: number; width: number; height: number }
type View = { run: (code: string) => Promise<unknown>; collect: () => Promise<unknown>; pid: number; close: () => Promise<unknown> }
const big = { width: 1440, height: 900 }
const small = { width: 720, height: 450 }
const PLANS: Plan[] = [
  { name: 'nothing', way: 'nothing', count: 0, ...big },
  { name: 'URL kept', way: 'shown', count: 60, ...big },
  { name: 'URL kept', way: 'shown', count: 240, ...big },
  { name: 'URL revoked', way: 'later', count: 60, ...big },
  { name: 'URL revoked', way: 'later', count: 240, ...big },
  { name: 'URL revoked, small', way: 'later', count: 240, ...small },
  { name: 'http, no-store', way: 'http', count: 240, ...big },
  { name: 'canvas', way: 'canvas', count: 240, ...big },
]
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const mb = (n: number) => Math.round(n * 10) / 10

const served = screenshotPng(3, big.width, big.height)
const server = createServer((req, res) =>
  req.url === '/'
    ? res.setHeader('content-type', 'text/html').end('<!doctype html><body></body>')
    : res.setHeader('cache-control', 'no-store').setHeader('content-type', 'image/png').end(served),
)
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
const address = `http://localhost:${(server.address() as AddressInfo).port}/`

const mac = process.platform === 'darwin'
const pagePids = (): number[] => {
  const out = mac
    ? execFileSync('ps', ['-Ao', 'pid=,command='], { maxBuffer: 1 << 26 }).toString()
    : execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }'], { maxBuffer: 1 << 26 }).toString()
  return out.split(/\r?\n/).filter((l) => /ms-playwright[\\/]+webkit.*(WebContent|WebKitWebProcess)/.test(l)).map((l) => parseInt(l, 10))
}
const read = (pid: number): string => {
  if (!mac) return `${mb(Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).PrivateMemorySize64`]).toString()) / 1048576)} MB private`
  const f = footprintOf(execFileSync('sudo', ['-n', 'footprint', '-p', String(pid)], { maxBuffer: 1 << 24 }).toString())
  if (!f) return 'not read'
  const regions = Object.entries(f.regionsMB).filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).map(([name, n]) => `${name} ${mb(n)}`)
  return `${mb(f.totalMB)} MB (${regions.join(', ')})`
}

const withInspector = async (): Promise<View> => {
  const before = pagePids()
  const browser = await webkit.launch()
  const page = await browser.newPage({ viewport: big })
  await page.goto(address)
  return {
    run: (code) => page.evaluate(`(async () => { ${code} })()`),
    collect: () => page.requestGC(),
    pid: pagePids().find((p) => !before.includes(p))!,
    close: () => browser.close(),
  }
}
const buildPlainView = (): string => {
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
const plainView = async (program: string): Promise<View> => {
  const child = spawn(program, [address], { stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const answer = async (wanted: string): Promise<string> => {
    const line = String((await lines.next()).value)
    if (!line.startsWith(wanted)) throw new Error(`the view said: ${line}`)
    return line
  }
  const pid = Number((await answer('ready ')).slice(6))
  const send = (line: string) => {
    child.stdin.write(`${line}\n`)
    return answer('done')
  }
  return {
    run: (code) => send(Buffer.from(`${code}; return true`).toString('base64')),
    collect: () => send('gc'),
    pid,
    close: () => new Promise((r) => child.once('exit', r) && child.stdin.end()),
  }
}

const show = async ({ base64, way, count }: { base64: string; way: Way; count: number }) => {
  const kept: string[] = []
  ;(window as unknown as { kept: string[] }).kept = kept
  const frames = async () => {
    for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r))
  }
  for (let n = 0; n < count; n++) {
    const text = atob(base64)
    const bytes = new Uint8Array(text.length)
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
    const blob = new Blob([bytes], { type: 'image/png' })
    if (way === 'canvas') {
      const bitmap = await createImageBitmap(blob)
      const canvas = document.createElement('canvas')
      canvas.width = 720
      canvas.height = 450
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0, 720, 450)
      bitmap.close()
      document.body.append(canvas)
      await frames()
      canvas.remove()
      canvas.width = 0
      continue
    }
    const url = way === 'http' ? `/image/${n}` : URL.createObjectURL(blob)
    const img = new Image(720, 450)
    await new Promise((r) => {
      img.onload = r
      img.onerror = r
      img.src = url
      document.body.append(img)
    })
    if (!img.naturalWidth) throw new Error(`image ${n} did not load`)
    await frames()
    img.remove()
    if (way !== 'http') kept.push(url)
  }
}
const revoke = () => {
  for (const url of (window as unknown as { kept: string[] }).kept.splice(0)) URL.revokeObjectURL(url)
}
const oneMore = async () => {
  const img = new Image(20, 20)
  document.body.append(img)
  await new Promise((r) => {
    img.onload = r
    img.onerror = r
    img.src = `/image/more-${performance.now()}`
  })
}
const call = (fn: (...args: never[]) => unknown, args?: unknown) =>
  `globalThis.__name = (f) => f; await (${fn.toString()})(${args === undefined ? '' : JSON.stringify(args)})`

const program = mac ? buildPlainView() : null
const ways = [['inspector', withInspector], ...(program ? [['plain view', () => plainView(program)] as const] : [])] as const
for (const plan of PLANS) {
  const png = screenshotPng(3, plan.width, plan.height)
  for (const [driver, open] of ways) {
    const view = await open()
    const report = async (when: string) => {
      await view.collect()
      await wait(5_000)
      console.log(`${driver} | ${plan.name} | ${plan.count} x ${mb(png.length / 1048576)} MB | ${when} | ${read(view.pid)}`)
    }
    await view.run(call(show, { base64: png.toString('base64'), way: plan.way, count: plan.count }))
    if (plan.way === 'later') {
      await view.collect()
      await wait(1_000)
      await view.run(call(revoke))
    }
    await report('after 5 s')
    await view.run(call(oneMore))
    await report('after one more image')
    await view.close()
  }
}
server.close()
