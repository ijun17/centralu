import { execFileSync } from 'node:child_process'
import { constants } from 'node:os'

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGBREAK']
const CONTROL_C_EXIT = 0xc000013a

export function endedByInterrupt(e) {
  if (SIGNALS.includes(e?.signal)) return true
  if (typeof e?.status !== 'number') return false
  return e.status >>> 0 === CONTROL_C_EXIT || SIGNALS.some((s) => constants.signals[s] !== undefined && e.status === 128 + constants.signals[s])
}

let interrupts = 0

export const interruptsSoFar = () => interrupts

export function runTool(file, args, options) {
  try {
    return execFileSync(file, args, options)
  } catch (e) {
    if (endedByInterrupt(e)) interrupts++
    throw e
  }
}
