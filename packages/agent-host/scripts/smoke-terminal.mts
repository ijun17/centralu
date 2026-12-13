import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TerminalService } from '../src/terminal/terminal.js'

const cwd = mkdtempSync(join(tmpdir(), 'cc-term-smoke-'))
writeFileSync(join(cwd, 'MARKER.txt'), 'x')

const svc = new TerminalService(() => {})
const h = svc.create(cwd, 80, 24)
console.log(`terminal created: ${h.id} · alive=${h.alive}`)

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
await wait(900)
svc.input(h.id, 'ls\n')
await wait(1200)
svc.input(h.id, 'pwd\n')
await wait(1200)

const out = h.history()
const sawMarker = out.includes('MARKER.txt')
const sawCwd = out.includes(cwd.replace('/private', '')) || out.includes(cwd)

const again = svc.list(cwd)[0]
const sameId = again?.id === h.id
const keptHistory = again?.history().includes('MARKER.txt') ?? false

const other = mkdtempSync(join(tmpdir(), 'cc-term-other-'))
const b = svc.create(other, 80, 24)

console.log('\nVerdict:')
console.log('  did a shell actually come up:', h.alive ? 'O' : 'X')
console.log('  did the command run (ls):', sawMarker ? 'O' : 'X')
console.log('  is cwd correct (pwd):', sawCwd ? 'O' : 'X')
console.log('  reattaching gives the same terminal:', sameId ? 'O' : 'X')
console.log('  history is kept:', keptHistory ? 'O' : 'X')
console.log('  a different directory gets a different terminal:', b.id !== h.id ? 'O' : 'X')

svc.disposeAll()
rmSync(cwd, { recursive: true, force: true })
rmSync(other, { recursive: true, force: true })
process.exit(sawMarker && h.alive && sameId ? 0 : 1)
