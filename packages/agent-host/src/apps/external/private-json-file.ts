import { chmodSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { errnoCode } from '../../os/errors.js'
import { realOs } from '../../os/real.js'
import { writeFileWhole } from '../../os/write-file-whole.js'

export class PrivateJsonFile<T> {
  private standIn = false
  private lastTrouble: FileTrouble | null = null

  constructor(
    readonly path: string,
    private readonly opts: {
      label: string
      empty: () => T
      valid: (doc: unknown) => doc is T
      lost: string
      indent?: number
    },
  ) {
    sweepStaleTemps(path)
  }

  get unreadable(): boolean {
    return this.standIn
  }

  get trouble(): FileTrouble | null {
    return this.lastTrouble
  }

  read(): T {
    let text: string
    try {
      text = readFileSync(this.path, 'utf8')
    } catch (e) {
      if (errnoCode(e) === 'ENOENT') return this.settled(this.opts.empty())
      return this.stuck('could not be read', readFailure(e))
    }
    let doc: unknown
    try {
      doc = JSON.parse(text)
    } catch {
      return this.damaged(NOT_JSON)
    }
    if (!this.opts.valid(doc)) return this.damaged(WRONG_SHAPE)
    return this.settled(doc)
  }

  write(doc: T): void {
    if (this.standIn) {
      throw new Error(`${this.opts.label} could not be read, so it was not overwritten. Fix or remove ${this.path}`)
    }
    const text = JSON.stringify(doc, null, this.opts.indent)
    writeFileWhole(realOs().files, this.path, text, { mode: 0o600 })
    this.lastTrouble = null
    chmodSync(this.path, 0o600)
  }

  private settled(doc: T): T {
    this.standIn = false
    if (this.lastTrouble?.movedTo === null) this.lastTrouble = null
    return doc
  }

  private damaged(reason: string): T {
    const aside = `${this.path}.unreadable-${Date.now()}`
    try {
      realOs().files.renameSync(this.path, aside)
    } catch (e) {
      if (errnoCode(e) === 'ENOENT') return this.settled(this.opts.empty())
      return this.stuck('is unreadable and could not be moved aside', `${reason}, and it could not be moved aside (${errnoCode(e) ?? 'unknown error'})`)
    }
    console.error(`[apps] ${this.opts.label} is unreadable (${reason}); moved to ${basename(aside)}. ${this.opts.lost}`)
    this.standIn = false
    this.lastTrouble = { movedTo: basename(aside), at: Date.now(), reason }
    return this.opts.empty()
  }

  private stuck(what: string, reason: string): T {
    if (!this.standIn) console.error(`[apps] ${this.opts.label} ${what} (${reason}); it is left as it is and not written until it can be read. ${this.opts.lost}`)
    if (!this.standIn) this.lastTrouble = { movedTo: null, at: Date.now(), reason }
    else if (this.lastTrouble) this.lastTrouble = { ...this.lastTrouble, reason }
    this.standIn = true
    return this.opts.empty()
  }
}

export type FileTrouble = { movedTo: string | null; at: number; reason?: string }

const NOT_JSON = 'it is not valid JSON'
const WRONG_SHAPE = 'it is not the JSON object Centralu writes'

function readFailure(e: unknown): string {
  const code = errnoCode(e) ?? 'unknown error'
  const words: Record<string, string> = {
    EACCES: 'Centralu may not read it',
    EPERM: 'access to it was refused',
    EBUSY: 'another program holds it open',
    EISDIR: 'it is a folder',
    EMFILE: 'too many files are open',
    ENFILE: 'too many files are open',
    EIO: 'the disk could not read it',
  }
  return Object.hasOwn(words, code) ? `${words[code]} (${code})` : `reading it failed (${code})`
}

const STALE_TEMP_MS = 60_000

function sweepStaleTemps(path: string): void {
  const dir = dirname(path)
  const prefix = `${basename(path)}.`
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  const now = Date.now()
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith('.tmp')) continue
    const middle = name.slice(prefix.length, -'.tmp'.length)
    const pid = /^(\d+)-[0-9a-f]+$/.exec(middle)?.[1]
    if (pid === undefined && middle !== '') continue
    const file = join(dir, name)
    try {
      const old = now - statSync(file).mtimeMs > STALE_TEMP_MS
      if (old || (pid !== undefined && !alive(Number(pid)))) realOs().files.rmSync(file, { force: true })
    } catch {}
  }
}

function alive(pid: number): boolean {
  if (pid === process.pid) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return errnoCode(e) === 'EPERM'
  }
}
