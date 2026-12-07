import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SYSTEM_END_FILE, parseSystemEnd, systemEndText, type SystemEnd } from './system-end.js'
import { realOs } from '../os/real.js'
import { writeFileWhole } from '../os/write-file-whole.js'

/**
 * The person's stop, kept in the data folder. A linked hub that finds no host running here starts one (`centralu serve
 * --detach`) unless this mark says the person stopped it: with `centralu serve --stop` (the launcher marks it, `markStopped` in
 * packaging/npm/centralu/bin/serve-files.mjs, the same file) or by quitting Centralu here (`markQuit`, when the keeper stops it
 * for good). `serve --connection` reports it while no host runs. Every host that starts in the folder removes it
 * (`clearStoppedMark`): a start, by whoever, is the person's again
 */
const STOPPED_MARK_FILE = 'stopped.json'

/** Removes the mark, once this host holds the folder's lock. Never fatal: a mark left behind only waits for a Start */
export function clearStoppedMark(dataDir: string): void {
  try {
    realOs().files.rmSync(join(dataDir, STOPPED_MARK_FILE), { force: true })
  } catch {
    // a folder this host could lock but not write in says so elsewhere
  }
}

/**
 * The keeper stops this host for good (Quit completely, the last window closed with background mode off). Restart completely
 * comes the same way; the host it starts next removes the mark
 */
export function markQuit(dataDir: string, now: number = Date.now()): void {
  try {
    writeFileSync(join(dataDir, STOPPED_MARK_FILE), `${JSON.stringify({ v: 1, by: 'quit', at: now })}\n`)
  } catch {
    // nothing to remember it in; the host stops all the same
  }
}

/** Writes that the system is ending (`system-end.json`, system-end.ts, #1397), or removes it for `null`. Never fatal */
export function writeSystemEnd(dataDir: string): (end: SystemEnd | null) => void {
  return (end) => {
    try {
      if (end) writeFileSync(join(dataDir, SYSTEM_END_FILE), systemEndText(end))
      else realOs().files.rmSync(join(dataDir, SYSTEM_END_FILE), { force: true })
    } catch {
      // nothing to remember it in
    }
  }
}

/** The last host's notice, removed as it is read: once this host holds the folder's lock, a notice found later is this host's own */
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
  } catch {
    // one left behind is read again by the next start, which removes it then
  }
  return parseSystemEnd(text)
}

/** The first part of an update-resume list's name (update-resume.ts) */
export const UPDATE_RESUME_PREFIX = 'update-resume.'

/** The data folder, as the hosts reach the lists in it: their names, each one's text (null once gone), a new one, a removal */
export type UpdateResumeFolder = {
  names(): string[]
  read(name: string): string | null
  /** Writes a new list under a name no other list has */
  add(text: string): void
  /** Writes a list again under its own name in one step: a host killed meanwhile leaves the old text or the new, never neither. Throws when it could not, the old text left */
  replace(name: string, text: string): void
  remove(name: string): void
}

/**
 * The data folder's lists of the turns an update cut (update-resume.ts): each written by a host an update stops, read by the
 * next to start, beside the person's stop mark. Each is written under a new name (`wx`); a host killed while it wrote leaves
 * text that is not JSON, which the next start removes. One is written again without an entry dealt with (`replace`) whole
 * (`writeFileWhole`): a temporary file renamed over it, retried while a scanner holds the file; one that still fails leaves the
 * old list. The temporary name (`<list>.<pid>-<hex>.tmp`) is no list's, so `names` never reads one a killed host left. Not
 * synced before the rename: a power cut can leave the list empty, which reads as torn and goes, so its turns end as a quit's do
 * (never continued twice)
 */
export function updateResumeFolder(dataDir: string): UpdateResumeFolder {
  // `update-resume.<uuid>.json`, the names `add` gives (UPDATE_RESUME_PREFIX)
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
