import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SYSTEM_END_FILE, parseSystemEnd, systemEndText, type SystemEnd } from './system-end.js'
import { realOs } from '../os/real.js'
import { writeFileWhole } from '../os/write-file-whole.js'

const STOPPED_MARK_FILE = 'stopped.json'

export function clearStoppedMark(dataDir: string): void {
  try {
    realOs().files.rmSync(join(dataDir, STOPPED_MARK_FILE), { force: true })
  } catch {}
}

export function markQuit(dataDir: string, now: number = Date.now()): void {
  try {
    writeFileSync(join(dataDir, STOPPED_MARK_FILE), `${JSON.stringify({ v: 1, by: 'quit', at: now })}\n`)
  } catch {}
}

export function writeSystemEnd(dataDir: string): (end: SystemEnd | null) => void {
  return (end) => {
    try {
      if (end) writeFileSync(join(dataDir, SYSTEM_END_FILE), systemEndText(end))
      else realOs().files.rmSync(join(dataDir, SYSTEM_END_FILE), { force: true })
    } catch {}
  }
}

export function takeSystemEnd(dataDir: string): SystemEnd | null {
  const path = join(dataDir, SYSTEM_END_FILE)
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return null
  }
  try {
    realOs().files.rmSync(path, { force: true })
  } catch {}
  return parseSystemEnd(text)
}

export const UPDATE_RESUME_PREFIX = 'update-resume.'

export type UpdateResumeFolder = {
  names(): string[]
  read(name: string): string | null
  add(text: string): void
  replace(name: string, text: string): void
  remove(name: string): void
}

export function updateResumeFolder(dataDir: string): UpdateResumeFolder {
  const NAME = /^update-resume\.[0-9a-f-]{36}\.json$/
  return {
    names: () => readdirSync(dataDir).filter((n) => NAME.test(n)),
    read: (name) => {
      try {
        return readFileSync(join(dataDir, name), 'utf8')
      } catch (err) {
        if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return null
        throw err
      }
    },
    add: (text) => writeFileSync(join(dataDir, `${UPDATE_RESUME_PREFIX}${randomUUID()}.json`), text, { flag: 'wx' }),
    replace: (name, text) => void writeFileWhole(realOs().files, join(dataDir, name), text),
    remove: (name) => realOs().files.rmSync(join(dataDir, name), { force: true }),
  }
}
