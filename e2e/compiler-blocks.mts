import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { buildPlainView, memoryOf, plainView } from './plain-view.js'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const run = (program: string, ...args: string[]) => execFileSync(program, args, { maxBuffer: 1 << 26 }).toString()
const server = createServer((_, res) => res.setHeader('content-type', 'text/html').end('<!doctype html><body></body>'))
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
const address = `http://localhost:${(server.address() as AddressInfo).port}/`

console.log(run('sw_vers').trim().replace(/\s+/g, ' '))
console.log(`WebKit ${run('defaults', 'read', '/System/Library/Frameworks/WebKit.framework/Resources/Info', 'CFBundleVersion').trim()}`)

const view = await plainView(buildPlainView(), address)
const blocks = () => run('sudo', '-n', 'vmmap', '--wide', String(view.pid)).split('\n').filter((l) => /^(?:VM_ALLOCATE|Untagged)\s.*\[\s*512K\s/.test(l))
const threads = () => run('ps', '-M', '-p', String(view.pid)).trim().split('\n').length - 1
const read = (when: string) => {
  const now = blocks()
  console.log(`${when} | blocks of 512 KB: ${now.length} | threads ${threads()} | ${memoryOf(view.pid).text}${now[0] ? ` | ${now[0].replace(/\s+/g, ' ')}` : ''}`)
}
let made = 0
const compile = () =>
  view.run(
    Array.from({ length: 4 }, () => `{ const f = new Function('n', 'let s = ${++made}; for (let i = 0; i < n; i++) s = (s * 31 + i) | 0; return s'); for (let i = 0; i < 4000; i++) f(100) }`).join('\n') + '\nreturn true',
  )
const bursts = async (count: number, apart: number) => {
  for (let n = 0; n < count; n++) {
    await compile()
    await wait(apart)
  }
  await wait(13_000)
  read(`${count} bursts of new code, ${apart / 1_000} s apart`)
}
const logged = async (notice: string) => {
  run('notifyutil', '-p', notice)
  await wait(4_000)
}

await wait(13_000)
read('empty page')
await bursts(12, 1_000)
await bursts(12, 13_000)
await wait(30_000)
read('30 s of rest')
await logged('com.apple.WebKit.fullGC')
read('after com.apple.WebKit.fullGC')
await logged('com.apple.WebKit.logMemStats')
console.log(run('log', 'show', '--last', '1m', '--style', 'compact', '--predicate', 'category == "MemoryPressure" OR eventMessage CONTAINS "javascript_gc"'))
await logged('org.WebKit.lowMemory')
read('after org.WebKit.lowMemory')
await view.close()
process.exit(0)
