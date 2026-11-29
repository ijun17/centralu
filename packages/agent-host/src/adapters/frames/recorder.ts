import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { errorMessage } from '@cc/protocol'
/** Which way a line went: to the tool, or from it */
type FrameDirection = 'in' | 'out'

export type FrameRecorder = {
  frame: (direction: FrameDirection, line: string) => void
  exit: (code: number | null, signal: string | null) => void
}

/**
 * The frame recorder (docs/plans/acp-adapter.md §10.1, #1498): a dev-only switch, `CC_RECORD_FRAMES=<folder>`, writes every
 * line a session sends its tool and receives from it (any line protocol: ACP, a stream-json CLI), in order and with its time, and how its process ended, to
 * `<folder>/<session id>.<n>.jsonl`, one file per process: a process that is killed after its grace reports its end after the
 * next one has started (measured: Cursor does not exit on stdin EOF), so one file per session would interleave them. The file is raw: paths, ids and whatever the person typed are in it, so it becomes a
 * fixture only through `scripts/frames-scrub.mts`.
 */
const processes = new Map<string, number>()

/**
 * The session a lookup's process (no session of its own: a list of past conversations, a history read, a fork) is recorded
 * under, `CC_RECORD_LOOKUPS_AS=<session id>`, so a scenario's recording holds its lookups in the order they started among its
 * session's processes; undefined when not recording
 */
export function lookupRecording(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.CC_RECORD_FRAMES && env.CC_RECORD_LOOKUPS_AS ? env.CC_RECORD_LOOKUPS_AS : undefined
}

export function frameRecorder(sessionId: string, env: NodeJS.ProcessEnv = process.env): FrameRecorder | undefined {
  const dir = env.CC_RECORD_FRAMES
  if (!dir) return undefined
  mkdirSync(dir, { recursive: true })
  // The count is this host's; one already on disk is an earlier host's process (a restart, a swap), never appended to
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
