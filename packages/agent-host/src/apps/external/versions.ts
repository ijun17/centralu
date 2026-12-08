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
import { folderFingerprint, walkCode } from './fingerprint.js'
import { APP_FOLDER_DEPTH } from './folder-walk.js'
import { HOUR_MS } from '../../kernel/time-constants.js'

/**
 * Versioning for apps outside git (M4 E-1; what is kept, when, and a restore: docs/apps/handing-over.md "Versions (E-1)"): a
 * user-folder app has no repository to roll back in, so **every time the code changes and the app starts** this captures one
 * copy of the app folder and keeps the newest few. A project app is versioned by git, not here. It copies what the folder
 * fingerprint measures (`walkCode`: names starting with a dot and `node_modules` are not the app's code), so a snapshot's
 * fingerprint equals its code's (the list's `codeStamp`) and "this is the current version" is a fingerprint comparison; large
 * files' timestamps are restored too (they are measured by size and timestamp). It captures **right before the app starts**,
 * when an imported app comes in, and right before a restore. A version with the same fingerprint already there is not captured
 * again, so an app that starts again with the same code (woken from idle, restarted) does not grow the list. It lives at `<data
 * folder>/app-versions/_user/<app id>/<timestamp>-<first 16 chars of the fingerprint>/` (`files/` and `meta.json` beneath),
 * outside the app folder: the app's own code cannot alter its versions, and they survive its deletion.
 */

export const VERSIONS_KEPT = 5
export const VERSIONS_REL = 'app-versions'
/** The size cap for one version — over this, it does not capture and records that instead (for an app that keeps large data in its own folder) */
const SNAPSHOT_MAX_BYTES = 64 * 1024 * 1024

export type Snapshot = {
  id: string
  at: number
  /** The full folder fingerprint of this version */
  stamp: string
  files: number
  bytes: number
  /** Why it was captured — started · imported · before restore */
  reason: string
  /**
   * How deep the capture walked (`APP_FOLDER_DEPTH`). Absent on a version an older build captured, which walked 8
   * folders deep (`LEGACY_DEPTH`): a restore leaves alone what lies deeper than its version looked, since the version
   * never held it — deleting it there would lose files no version has, if the capture before the restore failed.
   */
  depth?: number
}

/** How long a `.tmp-*` capture folder may sit untouched before `prune` sweeps it */
const STALE_TMP_MS = HOUR_MS

/** How deep a version captured before the depth was recorded walked (the fingerprint's old cap) */
const LEGACY_DEPTH = 8

export class AppVersions {
  /** `remove` is for tests; the default retries a busy file (Windows) */
  constructor(
    private root: string,
    private remove: (path: string) => void = removeDataSync,
  ) {}

  /** An app's versions, most recent first */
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
        // A record without the id and time the list sorts by is not a version this build can show or restore (#384)
        if (meta && typeof meta === 'object' && typeof meta.id === 'string' && typeof meta.at === 'number') out.push(meta as Snapshot)
      } catch {
        // A half-deleted version — do not list it
      }
    }
    return out.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1))
  }

  /**
   * Captures one copy of the current folder — if a version with the same fingerprint already
   * exists, does not capture and returns null. `stamp` is the fingerprint the caller just measured
   * (so it is not measured again). The fingerprint of the captured copy is measured again and
   * recorded as that version's fingerprint: even if a file changed mid-capture, the version's
   * fingerprint still matches the version's actual contents.
   */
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
          if (bytes > SNAPSHOT_MAX_BYTES) throw new Error(`the app folder is larger than ${SNAPSHOT_MAX_BYTES} bytes`)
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
      // The copy's own error is the one to report; a temp folder that will not go is only logged
      removeDataQuietly(tmp, '[apps]', this.remove)
      throw e
    }
  }

  /**
   * Writes one version back into the app folder. It changes only what the version covers (what the
   * fingerprint measures): code files not in the version are deleted, and the version's files are
   * written back including their timestamps. Names starting with a dot and `node_modules` are left
   * untouched — the version never had them, so this does not treat that as deleting them.
   *
   * `keepOthers` (a root app, #1141): the app's folder is the person's whole project, so nothing the version lacks is
   * deleted — only the version's own files are written back.
   */
  restore(appId: string, id: string, dir: string, opts: { keepOthers?: boolean } = {}): Snapshot {
    const snap = this.list(appId).find((s) => s.id === id)
    if (!snap) throw new Error('That version is no longer kept')
    const files = join(this.root, appId, id, 'files')
    const want = new Set<string>()
    const wantDirs = new Set<string>()
    walkCode(files, { unreadable: () => {}, more: () => {}, dir: (r) => void wantDirs.add(r), file: (r) => void want.add(r) })
    // Delete code files not in the version — the fingerprint of the restored folder must match the version's fingerprint. Only as deep as the version looked (`depth`)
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
      } catch {
        // Not empty — it holds something the version does not cover (a dot-name, node_modules). Leave it.
      }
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

  /**
   * Keeps only the most recent versions, and sweeps what a failed removal left: a version folder whose `meta.json` is
   * gone (half deleted, so `list` does not show it) and a `.tmp-*` capture folder nothing has touched for an hour (a
   * crash or a locked file; a fresh one may be another host's capture under way). Everything here is quiet: a folder
   * that will not go stays until the next capture prunes again, and must not fail the capture that just succeeded.
   */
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
      } catch {
        // Gone already, or unreadable: nothing to sweep
      }
    }
  }
}
