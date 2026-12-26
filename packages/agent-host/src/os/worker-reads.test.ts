import Database from 'better-sqlite3'
import { spawnSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { SLOW } from '../../../../tooling/test-timing.js'
import { removeTree, tempRoot } from '../temp-dir.test-helpers.js'
import { realOs } from './real.js'
import { MAY_STOP } from './worker-reads.js'

const LONG = `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 20000000) SELECT count(*) FROM c WHERE ${MAY_STOP}(x)`

let dir: string
let file: string
let workers = 0
const counted = () => workers++
const make = () => {
  const db = new Database(file)
  db.exec(`CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (3), (1), (2)`)
  db.close()
}
beforeEach(() => {
  dir = tempRoot('cc-worker-reads-')
  file = join(dir, 'x.db')
  workers = 0
  process.on('worker', counted)
})
afterEach(async () => {
  process.off('worker', counted)
  await removeTree(dir)
})

it('starts its thread at the first read, keeps it for the next, and answers in the order asked', async () => {
  make()
  const reads = realOs().sqlite.onWorker(file)
  expect(workers).toBe(0)
  const answers = await Promise.all([reads.all('SELECT n FROM t WHERE n > ? ORDER BY n', [1]), reads.all('SELECT max(n) AS n FROM t', [])])
  expect(answers).toEqual([[{ n: 2 }, { n: 3 }], [{ n: 3 }]])
  await reads.all('SELECT n FROM t', [])
  expect(workers).toBe(1)
  await reads.stop()
})

it('asks one question at a time, and one that goes first before those that wait', async () => {
  make()
  const reads = realOs().sqlite.onWorker(file)
  const answered: string[] = []
  const ask = (name: string, first?: boolean) => reads.all('SELECT 1', [], first).then(() => answered.push(name))
  await Promise.all([ask('running'), ask('waits'), ask('waits too'), ask('goes first', true)])
  expect(answered).toEqual(['running', 'goes first', 'waits', 'waits too'])
  await reads.stop()
})

it('leaves the host its turns during a read', async () => {
  make()
  const reads = realOs().sqlite.onWorker(file)
  await reads.all('SELECT 1', [])
  const order: string[] = []
  const read = reads.all('SELECT n FROM t', []).then(() => order.push('read'))
  await new Promise<void>((resolve) => setImmediate(() => resolve(void order.push('turn'))))
  await read
  expect(order).toEqual(['turn', 'read'])
  await reads.stop()
})

it('a stop ends a long read under way, fails it and the one behind it, and lets go of the file', { timeout: 30_000 * SLOW }, async () => {
  make()
  const reads = realOs().sqlite.onWorker(file)
  expect(await reads.all(`SELECT ${MAY_STOP}(7) AS n`, [])).toEqual([{ n: 1 }])
  const waiting = Promise.allSettled([reads.all(LONG, []), reads.all('SELECT 1', [])])
  await reads.stop()
  expect((await waiting).map((w) => w.status)).toEqual(['rejected', 'rejected'])
  await expect(reads.all('SELECT 1', [])).rejects.toThrow('closed')
  expect(workers).toBe(1)
  rmSync(file)
  expect(existsSync(file)).toBe(false)
})

it('a read that fails does not take the next one with it', async () => {
  make()
  const reads = realOs().sqlite.onWorker(file)
  const [bad, good] = await Promise.allSettled([reads.all('SELECT nothing FROM t', []), reads.all('SELECT count(*) AS n FROM t', [])])
  expect(bad.status).toBe('rejected')
  expect(good).toEqual({ status: 'fulfilled', value: [{ n: 3 }] })
  await expect(reads.all('DELETE FROM t RETURNING n', [])).rejects.toThrow(/readonly/)
  expect(workers).toBe(1)
  await reads.stop()
})

it('a file it cannot open fails each read that needed it, and the next read tries again', async () => {
  const reads = realOs().sqlite.onWorker(file)
  const waiting = await Promise.allSettled([reads.all('SELECT 1', []), reads.all('SELECT 1', [])])
  expect(waiting.map((w) => w.status)).toEqual(['rejected', 'rejected'])
  expect(existsSync(file)).toBe(false)
  make()
  expect(await reads.all('SELECT count(*) AS n FROM t', [])).toEqual([{ n: 3 }])
  expect(workers).toBe(3)
  await reads.stop()
})

it('a thread that cannot be made fails each read that needed it, and a stop does not wait for one', async () => {
  const reads = realOs().sqlite.onWorker((() => {}) as never)
  const failed = await Promise.allSettled([reads.all('SELECT 1', []), reads.all('SELECT 1', [])])
  expect(failed.map((w) => w.status)).toEqual(['rejected', 'rejected'])
  await reads.stop()
})

it('a read asked before a stop is not begun after it', async () => {
  make()
  const reads = realOs().sqlite.onWorker(file)
  const waiting = Promise.allSettled([reads.all('SELECT 1', [])])
  await reads.stop()
  expect((await waiting)[0]?.status).toBe('rejected')
})

it('its thread does not keep a process alive that has nothing else to do', { timeout: 60_000 * SLOW }, () => {
  make()
  const module = pathToFileURL(join(import.meta.dirname, 'worker-reads.ts')).href
  const script = `const { WorkerReads } = await import(${JSON.stringify(module)}); const hold = setInterval(() => {}, 1000); console.log(JSON.stringify(await new WorkerReads(${JSON.stringify(file)}).all('SELECT count(*) AS n FROM t', []))); clearInterval(hold)`
  const ran = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 40_000 * SLOW })
  expect({ out: ran.stdout.trim(), code: ran.status, err: ran.stderr }).toEqual({ out: '[{"n":3}]', code: 0, err: '' })
})
