import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { removeDataQuietly, removeDataSync } from '../../dev-services/data-folder.js'
import { realOs } from '../../os/real.js'
import { folderFingerprint, walkCode } from '../found/fingerprint.js'
import { APP_FOLDER_DEPTH } from '../found/folder-walk.js'
import { HOUR_MS } from '../../kernel/time-constants.js'

export const VERSIONS_KEPT = 5
export const VERSIONS_REL = 'app-versions'
const SNAPSHOT_MAX_BYTES = 64 * 1024 * 1024

export type Snapshot = {
  id: string
  at: number
  stamp: string
  files: number
  bytes: number
  reason: string
  depth?: number
}

const STALE_TMP_MS = HOUR_MS

const LEGACY_DEPTH = 8

export class AppVersions {
  constructor(
    private root: string,
    private remove: (path: string) => void = removeDataSync,
  ) {}

  list(appId: string): Snapshot[] {
    const dir = join(this.root, appId)
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return []
    }
    const out: Snapshot[] = []
    for (const name of names) {
      if (name.startsWith('.')) continue
      try {
        const meta = JSON.parse(readFileSync(join(dir, name, 'meta.json'), 'utf8')) as Partial<Snapshot> | null
        if (meta && typeof meta === 'object' && typeof meta.id === 'string' && typeof meta.at === 'number') out.push(meta as Snapshot)
      } catch {}
    }
    return out.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1))
  }

  capture(appId: string, dir: string, reason: string, stamp = folderFingerprint(dir)): Snapshot | null {
    const kept = this.list(appId)
    if (kept.some((s) => s.stamp === stamp)) return null
    const appRoot = join(this.root, appId)
    mkdirSync(appRoot, { recursive: true })
    const tmp = join(appRoot, `.tmp-${randomUUID()}`)
    const files = join(tmp, 'files')
    mkdirSync(files, { recursive: true })
    let count = 0
    let bytes = 0
    try {
      walkCode(dir, {
        unreadable: () => {},
        more: () => {},
        dir: (r) => mkdirSync(join(files, r), { recursive: true }),
        file: (r) => {
          const from = join(dir, r)
          const st = statSync(from)
          bytes += st.size
          if (bytes > SNAPSHOT_MAX_BYTES) throw new Error(`the add-on folder is larger than ${SNAPSHOT_MAX_BYTES} bytes`)
          copyFileSync(from, join(files, r))
          utimesSync(join(files, r), st.atime, st.mtime)
          count++
        },
      })
      const actual = folderFingerprint(files)
      if (kept.some((s) => s.stamp === actual)) {
        removeDataQuietly(tmp, '[apps]', this.remove)
        return null
      }
      const at = Date.now()
      const id = `${at}-${actual.slice(0, 16)}`
      const snap: Snapshot = { id, at, stamp: actual, files: count, bytes, reason, depth: APP_FOLDER_DEPTH }
      writeFileSync(join(tmp, 'meta.json'), JSON.stringify(snap, null, 2))
      realOs().files.renameSync(tmp, join(appRoot, id))
      this.prune(appId)
      return snap
    } catch (e) {
      removeDataQuietly(tmp, '[apps]', this.remove)
      throw e
    }
  }

  restore(appId: string, id: string, dir: string, opts: { keepOthers?: boolean } = {}): Snapshot {
    const snap = this.list(appId).find((s) => s.id === id)
    if (!snap) throw new Error('That version is no longer kept')
    const files = join(this.root, appId, id, 'files')
    const want = new Set<string>()
    const wantDirs = new Set<string>()
    walkCode(files, { unreadable: () => {}, more: () => {}, dir: (r) => void wantDirs.add(r), file: (r) => void want.add(r) })
    const extraDirs: string[] = []
    if (!opts.keepOthers) walkCode(
      dir,
      {
        unreadable: () => {},
        more: () => {},
        dir: (r) => void (wantDirs.has(r) || extraDirs.push(r)),
        file: (r) => void (want.has(r) || unlinkSync(join(dir, r))),
      },
      snap.depth ?? LEGACY_DEPTH,
    )
    for (const r of extraDirs.sort((a, b) => b.length - a.length)) {
      try {
        rmdirSync(join(dir, r))
      } catch {}
    }
    for (const r of wantDirs) mkdirSync(join(dir, r), { recursive: true })
    for (const r of want) {
      const from = join(files, r)
      const to = join(dir, r)
      mkdirSync(dirname(to), { recursive: true })
      if (existsSync(to) && statSync(to).isDirectory()) this.remove(to)
      copyFileSync(from, to)
      const st = statSync(from)
      utimesSync(to, st.atime, st.mtime)
    }
    return snap
  }

  private prune(appId: string): void {
    const appRoot = join(this.root, appId)
    for (const old of this.list(appId).slice(VERSIONS_KEPT)) removeDataQuietly(join(appRoot, old.id), '[apps]', this.remove)
    let names: string[] = []
    try {
      names = readdirSync(appRoot)
    } catch {
      return
    }
    for (const name of names) {
      const path = join(appRoot, name)
      try {
        if (name.startsWith('.tmp-')) {
          if (Date.now() - statSync(path).mtimeMs > STALE_TMP_MS) removeDataQuietly(path, '[apps]', this.remove)
        } else if (!name.startsWith('.') && !existsSync(join(path, 'meta.json'))) {
          removeDataQuietly(path, '[apps]', this.remove)
        }
      } catch {}
    }
  }
}
