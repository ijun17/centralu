import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { codexHome } from './home.js'

/**
 * The last compact summary of a dead codex process (#78) — **from the rollout file, with no binary involved**: the
 * first user message in a `compacted` item's replacement_history is the summary text (measured 2026-09-04), and the
 * file is found by **file name** (`rollout-…-<threadId>.jsonl`), so it reads with the API dead or the binary broken.
 * getConversationSummary gives only metadata and needs a live binary; so do the app-server's reads (`thread/read`,
 * `thread/turns/list`, `thread/items/list`), where a compaction is only `{ type: "contextCompaction", id }` (measured
 * 2026-10-03, codex-cli 0.153.4). `Thread.path` (UNSTABLE) gives the same file the name search finds.
 *
 * The rollout format is unofficial, so it is read **only on the disaster path**, never on every compaction (decision
 * for #78). Any failure is null: the record builder then compresses the raw text, and the handoff still proceeds.
 */

/** The minimum length to call something a summary — a fragment a few characters long is not promoted to "summary" */
const MIN_SUMMARY_CHARS = 200

export async function findRolloutPath(
  threadId: string,
  sessionsDir = join(codexHome(), 'sessions'),
): Promise<string | null> {
  try {
    const suffix = `-${threadId}.jsonl`
    const names = await readdir(sessionsDir, { recursive: true })
    // There is exactly one rollout per thread — if there were several (should not happen), take the last by name sort (the most recent timestamp)
    const hits = names.filter((n) => String(n).endsWith(suffix)).sort()
    const hit = hits[hits.length - 1]
    return hit ? join(sessionsDir, String(hit)) : null
  } catch {
    return null
  }
}

/**
 * **A remote compaction keeps its summary encrypted** (measured 2026-10-03, codex-cli 0.153.4,
 * ChatGPT login). Its `message` is empty and replacement_history is the person's own messages,
 * kept as they were, followed by `{ type: "compaction", encrypted_content }`. There is no readable
 * summary, and the first user message is something the person wrote: taking it would head the
 * handoff record with their own words labelled as a summary.
 */
function isEncrypted(payload: unknown): boolean {
  const history = (payload as { replacement_history?: { type?: string }[] }).replacement_history
  return Array.isArray(history) && history.some((item) => item?.type === 'compaction')
}

/** Pulls the summary text out of a single compacted item — if message is empty, uses replacement_history's first user message */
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
    // The first user message is the summary (measured). If too short, it is a preserved ordinary message, not a summary
    return text.trim().length >= MIN_SUMMARY_CHARS ? text : null
  }
  return null
}

/**
 * The **last** compacted item's summary, read from the rollout's end back to it (#2786: streaming a 2.3 GB rollout from the
 * start took 7.6 s of a handoff). Only lines that contain 'compacted' are parsed; memory stays at one line's worth.
 */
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
        // An encrypted compaction supersedes any earlier summary — that one no longer covers the conversation up to here
        if (isEncrypted(j.payload)) return null
        // One too short to be a summary leaves the one before it standing
        const s = summaryOf(j.payload)
        if (s) return s
      } catch {
        // A broken line is skipped — it could be the last line the tool left half-written
      }
    }
    return null
  } catch {
    return null
  }
}

/**
 * A file's lines, last first, split at `\n` only (never at a U+2028 inside a JSON string, `readLines`). A line longer than a
 * chunk is kept as its chunks and joined once, when its start is found
 */
async function* linesFromEnd(path: string, chunkBytes = 1 << 20): AsyncGenerator<Buffer> {
  const file = await open(path, 'r')
  try {
    let pos = (await file.stat()).size
    // The end of the line whose start is further back, its chunks in file order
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
