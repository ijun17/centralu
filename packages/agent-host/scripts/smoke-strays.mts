import { spawn, execSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { findStrays, markOwnChildren, stopStrays } from '../src/terminal/strays.js'
const require = createRequire(import.meta.url)
const pty = require('node-pty')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

const root = mkdtempSync(join(tmpdir(), 'cc-stray-'))
markOwnChildren(join(root, 'store.db'))
const pidfile = join(root, 'pid')
const sh = spawn('/bin/sh', ['-c', `node -e 'require("fs").writeFileSync("${pidfile}", String(process.pid));setInterval(()=>{},1e3)' &`], {
  cwd: root, stdio: 'ignore', detached: true,
})
sh.unref()
for (let i = 0; i < 20 && !existsSync(pidfile); i++) await sleep(300)
const orphanPid = Number(readFileSync(pidfile, 'utf8'))

const p = pty.spawn('/bin/zsh', ['-l'], { name: 'xterm-256color', cols: 80, rows: 24, cwd: root })
let buf = ''
p.onData((d: string) => (buf += d))
p.write(`node -e 'setInterval(()=>{},1e3)' & echo MINE=$!\n`)
await sleep(2500)
const mine = Number(/MINE=(\d+)/.exec(buf)?.[1])
console.log('orphan:', execSync(`ps -o pid=,ppid=,tty= -p ${orphanPid}`).toString().trim())
console.log('human :', execSync(`ps -o pid=,ppid=,tty= -p ${mine}`).toString().trim())

const found = await findStrays([root])
console.log('found:', found.map((s) => `${s.pid}`).join(',') || '(none)')
console.log('was the orphan caught:', found.some((s) => s.pid === orphanPid), '/ was the human one not caught:', !found.some((s) => s.pid === mine))

console.log('stopStrays:', await stopStrays([orphanPid], [root]))
await sleep(1200)
console.log('is the orphan dead:', !alive(orphanPid), '/ is the human one alive:', alive(mine))
const cleanup = (pid: number) => {
  try {
    process.kill(pid, 'SIGKILL')
  } catch {}
}
cleanup(mine)
cleanup(orphanPid)
p.kill()
rmSync(root, { recursive: true, force: true })
const ok = found.some((s) => s.pid === orphanPid) && !found.some((s) => s.pid === mine)
console.log(ok ? '[strays] OK' : '[strays] failed — see the lines above')
process.exit(ok ? 0 : 1)
