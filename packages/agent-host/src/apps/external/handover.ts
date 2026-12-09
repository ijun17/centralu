import { join } from 'node:path'
import { removeDataQuietly } from '../../dev-services/data-folder.js'
import { errnoCode } from '../../os/errors.js'
import { folderFingerprint } from './fingerprint.js'
import { AppVersions, VERSIONS_REL, type Snapshot } from './versions.js'
import { rpcError } from '../../kernel/rpc-error.js'

/** The host side of handover (M4 E-1): the versions of an app outside git */

export type HandoverOptions = {
  /** Removes a folder (tests inject one that fails); the default retries a busy file */
  remove?: (path: string) => void
}

/** The staging area an earlier build's import used, inside the data folder; what is left there is removed at start */
export const STAGING_REL = 'app-staging'

/** Why a step failed, for text a person reads: the OS's code for a file error (its message names the path), else the message of an error this code threw itself */
const why = (e: unknown): string => errnoCode(e) ?? (e instanceof Error ? e.message : 'unknown error')

/** Removes the staging area an earlier build's import left, retrying a busy file and, if it still will not go, only logging it */
export function discard(dir: string, remove?: (path: string) => void): void {
  removeDataQuietly(dir, '[apps]', remove)
}

export class AppHandover {
  /**
   * Versions of an app outside git (E-1): a user-folder app, and a root app whose project is not a repository (#1141).
   * Kept per app key (`<project id | _user>/<app id>`), so a user-folder app's stay where they always were
   */
  private versions: AppVersions

  constructor(dataRoot: string, opts: HandoverOptions = {}) {
    this.versions = new AppVersions(join(dataRoot, VERSIONS_REL), opts.remove)
    discard(join(dataRoot, STAGING_REL), opts.remove)
  }

  /**
   * Captures an app's current code as a version, under its app key (`appKeyOf`) — does nothing if a version with the
   * same fingerprint already exists. **Never throws on failure**: failing to capture a version must never stop the app
   * from starting. The reason is written to the host's log.
   */
  snapshot(key: string, dir: string, reason: string, stamp?: string): Snapshot | null {
    try {
      return this.versions.capture(key, dir, reason, stamp)
    } catch (e) {
      console.error(`[apps] could not keep a version of ${key}: ${(e as Error).message}`)
      return null
    }
  }

  /** An app's versions by app key, most recent first — the version matching the folder's current fingerprint has `current` set */
  versionsOf(key: string, dir: string): (Snapshot & { current: boolean })[] {
    const now = folderFingerprint(dir)
    return this.versions.list(key).map((s) => ({ ...s, current: s.stamp === now }))
  }

  /**
   * Writes one version back into the app folder — before writing it back, captures the current
   * folder as a version too (so a restore can itself be undone). Restarting the app is the caller's
   * job (the runtime): that is where the rules for in-progress calls and reflecting changes live.
   */
  restore(key: string, id: string, dir: string, opts: { root?: boolean } = {}): Snapshot {
    if (opts.root) {
      /*
       * A root app's folder is the person's whole project (#1141): the copy of the current files is the only way back
       * from a restore, so a restore without it is refused rather than run. And nothing the version lacks is deleted
       */
      try {
        this.versions.capture(key, dir, 'before restore')
      } catch (e) {
        throw rpcError(`Could not keep a copy of the current files first (${why(e)}), so nothing was restored`)
      }
    } else this.snapshot(key, dir, 'before restore')
    try {
      return this.versions.restore(key, id, dir, { keepOthers: opts.root === true })
    } catch (e) {
      throw rpcError(why(e))
    }
  }
}
