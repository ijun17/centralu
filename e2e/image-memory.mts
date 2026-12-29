import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { webkit } from '@playwright/test'
import { screenshotPng } from './fixtures/heavy-store.js'
import { readFootprint } from './vm-regions.js'

type Way = 'shown' | 'revoked' | 'later' | 'canvas' | 'http' | 'http again'
type Plan = { name: string; way: Way; count: number; width: number; height: number; later?: boolean }
const big = { width: 1440, height: 900 }
const small = { width: 720, height: 450 }
const PLANS: Plan[] = [
  { name: 'URL kept', way: 'shown', count: 240, ...small },
  { name: 'URL kept, 4 times as many', way: 'shown', count: 960, ...small },
  { name: 'revoked with the element still there', way: 'revoked', count: 240, ...small },
  { name: 'revoked after the element was collected', way: 'later', count: 240, ...small },
  { name: 'revoked after the element was collected, 4 times as many', way: 'later', count: 960, ...small },
  { name: 'revoked after the element was collected, large', way: 'later', count: 60, ...big },
  { name: 'canvas, no URL', way: 'canvas', count: 960, ...small },
  { name: 'http, no-store, each its own URL', way: 'http', count: 960, ...small },
  { name: 'http, no-store, 10 URLs again and again', way: 'http again', count: 960, ...small },
]
const quick = process.argv.includes('--quick')
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const mb = (n: number) => Math.round(n * 10) / 10

const served = screenshotPng(3, small.width, small.height)
const server = createServer((req, res) =>
  req.url === '/'
    ? res.setHeader('content-type', 'text/html').end('<!doctype html><body></body>')
    : res.setHeader('cache-control', 'no-store').setHeader('content-type', 'image/png').end(served),
)
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
const address = `http://localhost:${(server.address() as AddressInfo).port}/`

const mac = process.platform === 'darwin'
const pids = (): Map<number, string> => {
  const out = mac
    ? execFileSync('ps', ['-Ao', 'pid=,command='], { maxBuffer: 1 << 26 }).toString()
    : execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)" }'], { maxBuffer: 1 << 26 }).toString()
  return new Map(out.split(/\r?\n/).flatMap((l) => {
    const m = /^\s*(\d+)\s+(.*)$/.exec(l)
    return m && /ms-playwright[\\/]+webkit/.test(m[2]!) ? [[Number(m[1]), m[2]!] as const] : []
  }))
}
const read = (pid: number): string => {
  if (!mac) return `${mb(Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).PrivateMemorySize64`]).toString()) / 1048576)} MB private`
  const f = readFootprint(pid)
  if (!f) return 'not read'
  const regions = Object.entries(f.regionsMB).filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).map(([name, n]) => `${name} ${mb(n)}`)
  return `${mb(f.totalMB)} MB (${regions.join(', ')})`
}

for (const plan of PLANS.filter((p) => !quick || p.count <= 240)) {
  const before = pids()
  const browser = await webkit.launch()
  const page = await browser.newPage({ viewport: big })
  await page.addInitScript('globalThis.__name = (f) => f')
  await page.goto(address)
  const png = screenshotPng(3, plan.width, plan.height)
  await page.evaluate(
    async ({ base64, way, count }) => {
      const kept: unknown[] = []
      ;(window as unknown as { kept: unknown[] }).kept = kept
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
        const url = way === 'http' ? `/image/${n}` : way === 'http again' ? `/image/${n % 10}` : URL.createObjectURL(blob)
        const img = new Image(720, 450)
        await new Promise((r) => {
          img.onload = r
          img.onerror = r
          img.src = url
          document.body.append(img)
        })
        await frames()
        img.remove()
        if (way === 'revoked') URL.revokeObjectURL(url)
        else if (way !== 'http' && way !== 'http again') kept.push(url)
      }
    },
    { base64: png.toString('base64'), way: plan.way, count: plan.count },
  )
  if (plan.way === 'later') {
    await page.requestGC()
    await wait(1_000)
    await page.evaluate(() => {
      for (const url of (window as unknown as { kept: string[] }).kept.splice(0)) URL.revokeObjectURL(url)
    })
  }
  const report = async (when: string) => {
    await page.requestGC()
    await wait(5_000)
    for (const [pid, command] of pids()) {
      if (before.has(pid)) continue
      const role = /WebContent|WebKitWebProcess/.test(command) ? 'page' : /Networking|WebKitNetworkProcess/.test(command) ? 'network' : null
      if (role) console.log(`${plan.name} | ${plan.count} x ${mb(png.length / 1048576)} MB | ${when} | ${role} | ${read(pid)}`)
    }
  }
  await report('after 5 s')
  if (plan.later && !quick) {
    await wait(75_000)
    await report('after 80 s')
  }
  await browser.close()
}
server.close()
