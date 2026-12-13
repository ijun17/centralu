import { FS_EXISTS_MAX_PATHS } from '@cc/protocol/client'
import type { FsPort } from '@cc/platform/ports'
import { useEffect, useSyncExternalStore } from 'react'

/*
 * Whether a path a reply names is a file of the project, asked of the session's host (`fs.exists`): only a file that is
 * there becomes a link, so a bare `index.md` or an image outside the project stays code rather than a link to nothing.
 * Every path drawn in one commit is asked in one call per folder, and an answer is kept for a minute: a row the
 * virtual list draws again shows its answer at once and asks again only once it is old, keeping it until then.
 */

/** How long a file found stands before a row drawn again asks again: one deleted since shows within it */
const KEPT_MS = 60_000
/** The answers held at once, oldest let go first: a window open for days over many conversations stays small */
const MAX_ANSWERS = 4_000

type Answer = { found: boolean; at: number }
type Files = Pick<FsPort, 'exists'>
type Batch = { fs: Files; projectId: string; sessionId: string | null; paths: Set<string> }

const answers = new Map<string, Answer>()
const asking = new Set<string>()
const queued = new Map<string, Batch>()
const listeners = new Set<() => void>()

/** What is kept and waiting here, for the memory probe (#2792) */
export const knownFileCounts = () => ({ answers: answers.size, asking: asking.size, queued: queued.size, listeners: listeners.size })

const folderKey = (projectId: string, sessionId: string | null) => `${projectId}\u0000${sessionId ?? ''}`
const answerKey = (projectId: string, sessionId: string | null, path: string) => `${folderKey(projectId, sessionId)}\u0000${path}`

function watchAnswers(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function answer(batch: Batch, paths: readonly string[], found: (i: number) => boolean): void {
  const at = Date.now()
  paths.forEach((path, i) => {
    const key = answerKey(batch.projectId, batch.sessionId, path)
    // Taken out first, so the newest answer goes last and the first in the map is always the oldest
    answers.delete(key)
    answers.set(key, { found: found(i), at })
  })
  for (const key of answers.keys()) {
    if (answers.size <= MAX_ANSWERS) break
    answers.delete(key)
  }
}

async function askBatch(batch: Batch): Promise<void> {
  const paths = [...batch.paths]
  for (let from = 0; from < paths.length; from += FS_EXISTS_MAX_PATHS) {
    const chunk = paths.slice(from, from + FS_EXISTS_MAX_PATHS)
    try {
      const { exists } = await batch.fs.exists(batch.projectId, chunk, batch.sessionId ?? undefined)
      answer(batch, chunk, (i) => exists[i] === true)
    } catch {
      /*
       * A host without the check ("Unknown method"), a link that dropped, a session refused: every path links, as before
       * the check. A wrong one still says "not found" in the viewer, and plain code would hide the right ones.
       */
      answer(batch, chunk, () => true)
    } finally {
      for (const path of chunk) asking.delete(answerKey(batch.projectId, batch.sessionId, path))
    }
  }
  for (const listener of listeners) listener()
}

/** Every path queued by one commit's effects goes out together, a call per folder */
function askQueued(): void {
  const batches = [...queued.values()]
  queued.clear()
  for (const batch of batches) void askBatch(batch)
}

function askSoon(fs: Files, projectId: string, sessionId: string | null, path: string): void {
  const key = answerKey(projectId, sessionId, path)
  if (asking.has(key)) return
  // Only a file that is there stands for a minute: one named before the agent writes it is asked again by the next row
  const held = answers.get(key)
  if (held?.found && Date.now() - held.at < KEPT_MS) return
  asking.add(key)
  if (queued.size === 0) queueMicrotask(askQueued)
  const folder = folderKey(projectId, sessionId)
  const batch = queued.get(folder) ?? { fs, projectId, sessionId, paths: new Set<string>() }
  batch.paths.add(path)
  queued.set(folder, batch)
}

/**
 * Whether `path` is a file of the project (`sessionId`: in that session's folder): undefined until the host answers.
 * `fs` null (no platform yet) asks nothing.
 */
export function useKnownFile(
  fs: Files | null,
  projectId: string | null,
  sessionId: string | null,
  path: string,
): boolean | undefined {
  const key = projectId === null ? null : answerKey(projectId, sessionId, path)
  const snapshot = () => (key === null ? undefined : answers.get(key)?.found)
  const found = useSyncExternalStore(watchAnswers, snapshot, snapshot)
  useEffect(() => {
    if (fs && projectId !== null) askSoon(fs, projectId, sessionId, path)
  }, [fs, projectId, sessionId, path])
  return found
}

/** An answer as the host would give it, for a render test with no host (renderToStaticMarkup runs no effect) */
export function knownFileForTest(projectId: string, sessionId: string | null, path: string, found: boolean): void {
  answers.set(answerKey(projectId, sessionId, path), { found, at: Date.now() })
}
