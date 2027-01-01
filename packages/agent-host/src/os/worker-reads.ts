import { Worker } from 'node:worker_threads'
import type { SqliteReads } from './port.js'

type AskedRead = { sql: string; args: readonly unknown[]; resolve(rows: never[]): void; reject(why: unknown): void }
type Answer = { rows: never[] } | { error: unknown }

export const MAY_STOP = 'may_stop'

export const SQLITE_CACHE = 'cache_size = -2000'

export class WorkerReads implements SqliteReads {
  private worker: Worker | null = null
  private asked: AskedRead | undefined
  private waiting: AskedRead[] = []
  private last: Promise<unknown> = Promise.resolve()
  private readonly stopping = new Int32Array(new SharedArrayBuffer(4))

  constructor(private readonly path: string) {}

  all<Row>(sql: string, args: readonly unknown[], first = false): Promise<Row[]> {
    const read = new Promise<Row[]>((resolve, reject) => {
      this.waiting[first ? 'unshift' : 'push']({ sql, args, resolve, reject })
      if (!this.asked) this.next()
    })
    this.last = Promise.allSettled([this.last, read]).then(() => {})
    return read
  }

  async stop(): Promise<void> {
    Atomics.store(this.stopping, 0, 1)
    await this.last
    await this.worker?.terminate()
  }

  private next(): void {
    if (this.stopping[0]) for (const q of this.waiting.splice(0)) q.reject(new Error('The store is closed'))
    this.asked = this.waiting.shift()
    if (!this.asked) return
    try {
      this.worker ??= this.start()
      this.worker.postMessage({ sql: this.asked.sql, args: this.asked.args })
    } catch (why) {
      this.asked.reject(why)
      this.next()
    }
  }

  private start(): Worker {
    const worker = new Worker(new URL('./sqlite-worker.mjs', import.meta.url), { execArgv: [], workerData: { path: this.path, mayStop: MAY_STOP, cache: SQLITE_CACHE, stop: this.stopping } })
    worker.on('message', (answer: Answer) => {
      if ('rows' in answer) this.asked?.resolve(answer.rows)
      else this.asked?.reject(answer.error)
      this.next()
    })
    worker.on('error', (why) => {
      this.worker = null
      this.asked?.reject(why)
      this.next()
    })
    worker.unref()
    return worker
  }
}
