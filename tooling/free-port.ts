import { randomInt } from 'node:crypto'
import { createServer } from 'node:net'

const [LOW, HIGH] = [12000, 16999]
const given = new Set<number>()

export async function freePort(start = randomInt(HIGH - LOW + 1)): Promise<number> {
  const size = HIGH - LOW + 1
  for (let i = 0; i < size; i++) {
    const port = LOW + ((start + i) % size)
    if (given.has(port)) continue
    given.add(port)
    const probe = createServer()
    try {
      await new Promise<void>((resolve, reject) => {
        probe.once('error', reject)
        probe.listen(port, '127.0.0.1', resolve)
      })
    } catch (e) {
      given.delete(port)
      if (e instanceof Error && 'code' in e && (e.code === 'EADDRINUSE' || e.code === 'EACCES')) continue
      throw e
    }
    await new Promise<void>((resolve) => probe.close(() => resolve()))
    return port
  }
  throw new Error(`No free port in ${LOW}-${HIGH}`)
}
