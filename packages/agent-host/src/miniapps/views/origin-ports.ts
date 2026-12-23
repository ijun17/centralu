import { createServer, type RequestListener, type Server } from 'node:http'
import { randomInt } from 'node:crypto'
import { tryParseJson } from '../../kernel/json-value.js'

export type PortBook = {
  assigned: Record<string, number>
  retired: number[]
  [field: string]: unknown
}

export interface PortBookStore {
  load(): PortBook | null
  save(book: PortBook): void
  update?(fn: (current: PortBook | null) => PortBook): void
}

export type OriginPortsOptions = {
  range?: readonly [number, number]
  pick?: (lo: number, hi: number) => number
  attempts?: number
  listen?: (port: number, handler: RequestListener) => Promise<Server>
  log?: (line: string) => void
}

const ORIGIN_PORT_RANGE = [20000, 32767] as const

const validPort = (p: unknown): p is number => Number.isInteger(p) && (p as number) > 0 && (p as number) < 65536

function portsIn(v: unknown, out: number[] = []): number[] {
  if (validPort(v)) out.push(v)
  else if (Array.isArray(v)) for (const x of v) portsIn(x, out)
  else if (v && typeof v === 'object') for (const x of Object.values(v)) portsIn(x, out)
  return out
}

function readBook(raw: PortBook | null): PortBook {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { assigned: {}, retired: [] }
  const { assigned, retired, ...rest } = raw
  const book: PortBook = { ...rest, assigned: {}, retired: [] }
  const unread: number[] = []
  if (assigned && typeof assigned === 'object') {
    for (const [k, v] of Object.entries(assigned)) {
      if (validPort(v)) book.assigned[k] = v
      else portsIn(v, unread)
    }
  }
  if (Array.isArray(retired)) for (const p of retired) (validPort(p) ? book.retired : unread).push(...portsIn(p))
  const used = new Set([...Object.values(book.assigned), ...book.retired])
  for (const p of unread) {
    if (used.has(p)) continue
    used.add(p)
    book.retired.push(p)
  }
  return book
}

export function parsePortBook(raw: string | null, say: (line: string) => void): PortBook | null {
  if (raw === null) return null
  const v = tryParseJson(raw)
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as PortBook
  const retired = [...new Set((raw.match(/\d+/g) ?? []).map(Number).filter(validPort))]
  say(
    `is not a JSON object (${JSON.stringify(raw.slice(0, 80))}): its ${retired.length} port number(s) are retired so none goes to another mini app, and its mini apps get new ports`,
  )
  return { assigned: {}, retired }
}

function listenOn(port: number, handler: RequestListener): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer(handler)
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve(server)
    })
  })
}

const portUnavailable = (e: unknown) => ['EADDRINUSE', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')

export class OriginPorts {
  private readonly listenOn: typeof listenOn
  private readonly range: readonly [number, number]
  private readonly pick: (lo: number, hi: number) => number
  private readonly attempts: number
  private readonly log: (line: string) => void

  constructor(
    private readonly store: PortBookStore,
    opts: OriginPortsOptions = {},
  ) {
    this.range = opts.range ?? ORIGIN_PORT_RANGE
    this.pick = opts.pick ?? ((lo, hi) => randomInt(lo, hi + 1))
    this.attempts = opts.attempts ?? 200
    this.listenOn = opts.listen ?? listenOn
    this.log = opts.log ?? ((line) => console.error(line))
  }

  book(): PortBook {
    return readBook(this.store.load())
  }

  private commit(change: (book: PortBook) => void): void {
    if (this.store.update) {
      this.store.update((current) => {
        const book = readBook(current)
        change(book)
        return book
      })
      return
    }
    const book = this.book()
    change(book)
    this.store.save(book)
  }

  async serve(key: string, handler: RequestListener): Promise<{ port: number; server: Server }> {
    const own = this.book().assigned[key]
    let reserved = false
    if (own !== undefined) {
      try {
        return { port: own, server: await this.listenOn(own, handler) }
      } catch (e) {
        if (!portUnavailable(e)) throw e
        if ((e as NodeJS.ErrnoException).code === 'EACCES') {
          reserved = true
          this.log(`[agent-host] view origin port ${own} for ${key} is reserved by the OS — using another port for this run, the record is kept`)
        } else {
          this.log(
            `[agent-host] view origin port ${own} for ${key} is taken by another program — ` +
              `moving it to a new port; storage the view kept under the old origin is no longer visible`,
          )
          this.commit((book) => {
            if (book.assigned[key] === own) delete book.assigned[key]
            if (!book.retired.includes(own)) book.retired.push(own)
          })
        }
      }
    }
    const busy = new Set<number>()
    const [lo, hi] = this.range
    for (let i = 0; i < this.attempts; i++) {
      const port = this.pick(lo, hi)
      if (port < lo || port > hi || busy.has(port)) continue
      const known = this.book()
      if (Object.values(known.assigned).includes(port) || known.retired.includes(port)) continue
      let server: Server
      try {
        server = await this.listenOn(port, handler)
      } catch (e) {
        if (!portUnavailable(e)) throw e
        busy.add(port)
        continue
      }
      if (reserved) return { port, server }
      let claimed = false
      let displaced: number | undefined
      try {
        this.commit((book) => {
          claimed = !Object.values(book.assigned).includes(port) && !book.retired.includes(port)
          if (!claimed) return
          const prev = book.assigned[key]
          if (prev !== undefined && prev !== port) {
            displaced = prev
            if (!book.retired.includes(prev)) book.retired.push(prev)
          }
          book.assigned[key] = port
        })
      } catch (e) {
        await new Promise<void>((r) => server.close(() => r()))
        throw e
      }
      if (!claimed) {
        await new Promise<void>((r) => server.close(() => r()))
        continue
      }
      if (displaced !== undefined) {
        this.log(`[agent-host] view origin port ${displaced} for ${key} was recorded elsewhere meanwhile — retired it, ${key} uses ${port}`)
      }
      return { port, server }
    }
    throw new Error(`No free view origin port for ${key} in ${lo}-${hi}`)
  }
}

