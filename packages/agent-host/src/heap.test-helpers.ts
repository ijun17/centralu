import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'

export const MB = 1024 * 1024

setFlagsFromString('--expose-gc')
const collect = runInNewContext('gc') as () => void

export function heapMB(): number {
  collect()
  return process.memoryUsage().heapUsed / MB
}
