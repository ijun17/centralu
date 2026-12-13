import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { codexHome } from './home.js'

const MIN_SUMMARY_CHARS = 200

export async function findRolloutPath(
  threadId: string,
  sessionsDir = join(codexHome(), 'sessions'),
): Promise<string | null> {
  try {
    const suffix = `-${threadId}.jsonl`
    const names = await readdir(sessionsDir, { recursive: true })
    const hits = names.filter((n) => String(n).endsWith(suffix)).sort()
    const hit = hits[hits.length - 1]
    return hit ? join(sessionsDir, String(hit)) : null
  } catch {
    return null
  }
}

function isEncrypted(payload: unknown): boolean {
  const history = (payload as { replacement_history?: { type?: string }[] }).replacement_history
  return Array.isArray(history) && history.some((item) => item?.type === 'compaction')
}

function summaryOf(payload: unknown): string | null {
  const p = payload as {
    message?: unknown
    replacement_history?: { type?: string; role?: string; content?: { type?: string; text?: string }[] }[]
  }
  if (typeof p.message === 'string' && p.message.trim().length >= MIN_SUMMARY_CHARS) return p.message
  for (const item of p.replacement_history ?? []) {
    if (item.type !== 'message' || item.role !== 'user') continue
    const text = (item.content ?? [])
      .filter((c) => c.type === 'input_text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('\n')
    return text.trim().length >= MIN_SUMMARY_CHARS ? text : null
  }
  return null
}

export async function lastCompactSummary(
  threadId: string,
  sessionsDir?: string,
  chunkBytes?: number,
): Promise<string | null> {
  const path = await findRolloutPath(threadId, sessionsDir)
  if (!path) return null
  try {
    for await (const line of linesFromEnd(path, chunkBytes)) {
      if (!line.includes('"compacted"')) continue
      try {
        const j = JSON.parse(line.toString('utf8')) as { type?: string; payload?: unknown }
        if (j.type !== 'compacted') continue
        if (isEncrypted(j.payload)) return null
        const s = summaryOf(j.payload)
        if (s) return s
      } catch {}
    }
    return null
  } catch {
    return null
  }
}

async function* linesFromEnd(path: string, chunkBytes = 1 << 20): AsyncGenerator<Buffer> {
  const file = await open(path, 'r')
  try {
    let pos = (await file.stat()).size
    let rest: Buffer[] = []
    while (pos > 0) {
      const size = Math.min(chunkBytes, pos)
      pos -= size
      const buf = Buffer.alloc(size)
      await file.read(buf, 0, size, pos)
      let end = size
      for (let nl = buf.lastIndexOf(0x0a, end - 1); nl >= 0; nl = end > 0 ? buf.lastIndexOf(0x0a, end - 1) : -1) {
        const line = Buffer.concat([buf.subarray(nl + 1, end), ...rest])
        rest = []
        if (line.length) yield line
        end = nl
      }
      rest = [buf.subarray(0, end), ...rest]
    }
    const first = Buffer.concat(rest)
    if (first.length) yield first
  } finally {
    await file.close()
  }
}
