import { FS_EXISTS_MAX_PATHS } from '@cc/protocol/client'
import type { HostCalls } from '@cc/platform/ports'
import { useEffect, useSyncExternalStore } from 'react'

const KEPT_MS = 60_000
const MAX_ANSWERS = 4_000

type Answer = { found: boolean; at: number }
type Files = Pick<HostCalls['fs'], 'exists'>
type Batch = { fs: Files; projectId: string; sessionId: string | null; paths: Set<string> }

const answers = new Map<string, Answer>()
const asking = new Set<string>()
const queued = new Map<string, Batch>()
const listeners = new Set<() => void>()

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
      const { exists } = await batch.fs.exists({ projectId: batch.projectId, paths: chunk, sessionId: batch.sessionId ?? undefined })
      answer(batch, chunk, (i) => exists[i] === true)
    } catch {
      answer(batch, chunk, () => true)
    } finally {
      for (const path of chunk) asking.delete(answerKey(batch.projectId, batch.sessionId, path))
    }
  }
  for (const listener of listeners) listener()
}

function askQueued(): void {
  const batches = [...queued.values()]
  queued.clear()
  for (const batch of batches) void askBatch(batch)
}

function askSoon(fs: Files, projectId: string, sessionId: string | null, path: string): void {
  const key = answerKey(projectId, sessionId, path)
  if (asking.has(key)) return
  const held = answers.get(key)
  if (held?.found && Date.now() - held.at < KEPT_MS) return
  asking.add(key)
  if (queued.size === 0) queueMicrotask(askQueued)
  const folder = folderKey(projectId, sessionId)
  const batch = queued.get(folder) ?? { fs, projectId, sessionId, paths: new Set<string>() }
  batch.paths.add(path)
  queued.set(folder, batch)
}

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

export function knownFileForTest(projectId: string, sessionId: string | null, path: string, found: boolean): void {
  answers.set(answerKey(projectId, sessionId, path), { found, at: Date.now() })
}
