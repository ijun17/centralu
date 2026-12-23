import { join } from 'node:path'
import { removeDataQuietly } from '../../dev-services/data-folder.js'
import { errnoCode } from '../../os/errors.js'
import { folderFingerprint } from '../found/fingerprint.js'
import { MiniappVersions, VERSIONS_REL, type Snapshot } from './versions.js'
import { rpcError } from '../../kernel/rpc-error.js'

export type HandoverOptions = {
  remove?: (path: string) => void
}

export const STAGING_REL = 'app-staging'

const why = (e: unknown): string => errnoCode(e) ?? (e instanceof Error ? e.message : 'unknown error')

export function discard(dir: string, remove?: (path: string) => void): void {
  removeDataQuietly(dir, '[apps]', remove)
}

export class MiniappHandover {
  private versions: MiniappVersions

  constructor(dataRoot: string, opts: HandoverOptions = {}) {
    this.versions = new MiniappVersions(join(dataRoot, VERSIONS_REL), opts.remove)
    discard(join(dataRoot, STAGING_REL), opts.remove)
  }

  snapshot(key: string, dir: string, reason: string, stamp?: string): Snapshot | null {
    try {
      return this.versions.capture(key, dir, reason, stamp)
    } catch (e) {
      console.error(`[mini apps] could not keep a version of ${key}: ${(e as Error).message}`)
      return null
    }
  }

  versionsOf(key: string, dir: string): (Snapshot & { current: boolean })[] {
    const now = folderFingerprint(dir)
    return this.versions.list(key).map((s) => ({ ...s, current: s.stamp === now }))
  }

  restore(key: string, id: string, dir: string): Snapshot {
    try {
      this.versions.capture(key, dir, 'before restore')
    } catch (e) {
      throw rpcError(`Could not keep a copy of the current files first (${why(e)}), so nothing was restored`)
    }
    try {
      return this.versions.restore(key, id, dir)
    } catch (e) {
      throw rpcError(why(e))
    }
  }
}
