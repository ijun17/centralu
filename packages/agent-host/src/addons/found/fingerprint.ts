import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { APP_FOLDER_DEPTH, STOP, walkAppFolder } from './folder-walk.js'

const CONTENT_MAX_BYTES = 1024 * 1024
const MAX_FILES = 2_000

export type CodeVisit = {
  unreadable(rel: string): void
  dir(rel: string): void
  file(rel: string): void
  more(): void
}

export function walkCode(dir: string, v: CodeVisit, maxDepth = APP_FOLDER_DEPTH): void {
  let files = 0
  walkAppFolder(
    dir,
    {
      unreadable: (rel) => v.unreadable(rel),
      dir: (rel) => {
        v.dir(rel)
      },
      file: (rel) => {
        if (++files > MAX_FILES) {
          v.more()
          return STOP
        }
        v.file(rel)
      },
    },
    maxDepth,
  )
}

export function folderFingerprint(dir: string): string {
  const h = createHash('sha256')
  walkCode(dir, {
    unreadable: (rel) => void h.update(`!${rel}\n`),
    dir: (r) => void h.update(`d ${r}\n`),
    more: () => void h.update('…more files\n'),
    file: (r) => {
      try {
        const path = join(dir, r)
        const st = statSync(path)
        if (st.size <= CONTENT_MAX_BYTES) h.update(`f ${r} `).update(readFileSync(path)).update('\n')
        else h.update(`F ${r} ${st.size} ${st.mtimeMs}\n`)
      } catch {
        h.update(`? ${r}\n`)
      }
    },
  })
  return h.digest('hex')
}
