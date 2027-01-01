import Database from 'better-sqlite3'
import { parentPort, workerData } from 'node:worker_threads'

const db = new Database(workerData.path, { readonly: true })
db.pragma(workerData.cache)
const mayStop = () => {
  if (Atomics.load(workerData.stop, 0)) throw new Error('The search was stopped')
  return 1
}
db.function(workerData.mayStop, { varargs: true }, mayStop)

parentPort.on('message', ({ sql, args }) => {
  try {
    mayStop()
    parentPort.postMessage({ rows: db.prepare(sql).all(...args) })
  } catch (error) {
    parentPort.postMessage({ error })
  }
})
