import { existsSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { isRecord } from '@cc/protocol'
import { realOs } from '../os/real.js'
import type { HeldIo, ProcRow } from '../lifecycle/keeper-held.js'

const ASK_TIMEOUT_MS = 3000

export function keeperHeldIo(dataDir: string): HeldIo {
  const children = join(dataDir, 'children.sock')
  return {
    servesChildren: () => (existsSync(children) ? answers(children) : Promise.resolve(false)),
    askKeeper: async (line) => (await askLines(join(dataDir, 'keeper.sock'), [line]))[0] ?? {},
    askChildren: (lines) => askLines(children, lines),
    processes,
    signalGroup: (pgid, sig) => {
      try {
        process.kill(-pgid, sig)
      } catch {}
    },
    self: process.pid,
  }
}

function answers(sock: string): Promise<boolean> {
  return new Promise((resolve) => {
    const c = createConnection(sock)
    const done = (serving: boolean) => {
      clearTimeout(timer)
      c.destroy()
      resolve(serving)
    }
    const timer = setTimeout(() => done(true), ASK_TIMEOUT_MS)
    c.on('connect', () => done(true))
    c.on('error', (e: NodeJS.ErrnoException) => done(e.code !== 'ENOENT' && e.code !== 'ECONNREFUSED'))
  })
}

export function parseProcRows(out: string): ProcRow[] {
  return out.split(/\r?\n/).flatMap((line): ProcRow[] => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*$/.exec(line)
    const [, pid, pgid, tty] = m ?? []
    if (pid === undefined || pgid === undefined || tty === undefined) return []
    return [{ pid: Number(pid), pgid: Number(pgid), tty: /^[?-]+$/.test(tty) ? null : tty }]
  })
}

function processes(): ProcRow[] {
  try {
    const r = realOs().processes.runSync('ps', ['-A', '-o', 'pid=,pgid=,tty='], { timeoutMs: 2000 })
    return r.code === 0 ? parseProcRows(r.stdout) : []
  } catch {
    return []
  }
}

function askLines(sock: string, lines: Record<string, unknown>[]): Promise<Record<string, unknown>[]> {
  return new Promise((resolve, reject) => {
    const answers: Record<string, unknown>[] = []
    const c = createConnection(sock)
    let buf = ''
    let settled = false
    const done = (e: Error | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      c.destroy()
      if (e) reject(e)
      else resolve(answers)
    }
    const timer = setTimeout(() => done(new Error(`no answer on ${sock}`)), ASK_TIMEOUT_MS)
    c.on('connect', () => c.write(lines.map((l) => `${JSON.stringify(l)}\n`).join('')))
    c.on('data', (d: Buffer) => {
      buf += d.toString('utf8')
      let nl
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl)
        buf = buf.slice(nl + 1)
        let v: unknown
        try {
          v = JSON.parse(line)
        } catch {
          return done(new Error(`a line that is not JSON on ${sock}`))
        }
        if (!isRecord(v)) return done(new Error(`a line that is not an object on ${sock}`))
        if (typeof v.event === 'string') continue
        answers.push(v)
        if (answers.length >= lines.length) return done(null)
      }
    })
    c.on('error', (e) => done(e))
    c.on('close', () => done(answers.length >= lines.length ? null : new Error(`${sock} closed before it answered`)))
  })
}
