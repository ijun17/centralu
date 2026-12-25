import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isProjectId, isSessionId } from '@cc/protocol'
import { dataRoot } from '../../data-dir.js'
import { dataBytes, removeData, removeDataSync } from '../../dev-services/data-folder.js'
import { rpcError } from '../../kernel/rpc-error.js'
import { ASSISTANT_NOTE_SEAT } from '../session-facts.js'

const root = () => join(dataRoot(), 'handoff')

export function handoffNoteDir(seat: string): string {
  if (seat !== ASSISTANT_NOTE_SEAT && !isProjectId(seat)) {
    throw rpcError(`Not a project id: ${seat}`)
  }
  return join(root(), seat)
}

export function handoffNotePath(seat: string, sessionId: string): string {
  if (!isSessionId(sessionId)) {
    throw rpcError(`Not a session id: ${sessionId}`)
  }
  return join(handoffNoteDir(seat), `${sessionId}.md`)
}

export async function handoffNoteBytes(seat: string, sessionId: string): Promise<number> {
  return dataBytes(handoffNotePath(seat, sessionId))
}

export async function writeHandoffNote(seat: string, sessionId: string, text: string): Promise<string> {
  const path = handoffNotePath(seat, sessionId)
  await mkdir(handoffNoteDir(seat), { recursive: true })
  await removeData(path)
  await writeFile(path, text, 'utf8')
  return path
}

export function writeHandoffNoteSync(seat: string, sessionId: string, text: string): string {
  const path = handoffNotePath(seat, sessionId)
  mkdirSync(handoffNoteDir(seat), { recursive: true })
  removeDataSync(path)
  writeFileSync(path, text, 'utf8')
  return path
}

export async function sweepHandoffNotes(ownersNow: () => (sessionId: string) => boolean, seat?: string): Promise<void> {
  let dirs: string[]
  try {
    dirs = seat
      ? [seat]
      : (await readdir(root(), { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name)
  } catch {
    return
  }
  const notes: { path: string; owner: string }[] = []
  for (const pid of dirs) {
    let dir: string
    try {
      dir = handoffNoteDir(pid)
    } catch {
      continue
    }
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith('.md')) continue
      notes.push({ path: join(dir, e.name), owner: e.name.slice(0, -'.md'.length) })
    }
  }
  if (!notes.length) return
  const owned = ownersNow()
  for (const { path } of notes.filter(({ owner }) => !owned(owner))) await removeData(path).catch(() => {})
}
