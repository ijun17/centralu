import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { errorMessage } from '@cc/protocol'
type FrameDirection = 'in' | 'out' | 'stderr'

export type FrameRecorder = {
  frame: (direction: FrameDirection, line: string) => void
  exit: (code: number | null, signal: string | null) => void
}

const processes = new Map<string, number>()

export function lookupRecording(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.CC_RECORD_FRAMES && env.CC_RECORD_LOOKUPS_AS ? env.CC_RECORD_LOOKUPS_AS : undefined
}

export function frameRecorder(sessionId: string, env: NodeJS.ProcessEnv = process.env): FrameRecorder | undefined {
  const dir = env.CC_RECORD_FRAMES
  if (!dir) return undefined
  mkdirSync(dir, { recursive: true })
  let n = (processes.get(sessionId) ?? 0) + 1
  while (existsSync(join(dir, `${sessionId}.${n}.jsonl`))) n++
  processes.set(sessionId, n)
  const file = join(dir, `${sessionId}.${n}.jsonl`)
  const start = Date.now()
  const write = (entry: Record<string, unknown>) => {
    try {
      appendFileSync(file, `${JSON.stringify({ t: Date.now() - start, ...entry })}\n`)
    } catch (e) {
      console.error('[frames] recorder could not write', file, errorMessage(e))
    }
  }
  return {
    frame: (direction, line) => write({ dir: direction, line }),
    exit: (code, signal) => write({ dir: 'exit', msg: { code, sig: signal } }),
  }
}
