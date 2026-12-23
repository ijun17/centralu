import { readdirSync, type Dirent } from 'node:fs'
import { join } from 'node:path'

export const MINIAPP_FOLDER_DEPTH = 16

export function hiddenName(name: string): boolean {
  return name.startsWith('.') || name === '__MACOSX'
}

export function outsideMiniappCode(name: string): boolean {
  return hiddenName(name) || name === 'node_modules'
}

export const STOP = 'stop'
type Next = void | typeof STOP

export type MiniappFolderVisit = {
  file(rel: string): Next
  dir?(rel: string): Next
  skipped?(rel: string, isDir: boolean): Next
  link?(rel: string): Next
  other?(rel: string): Next
  tooDeep?(rel: string): Next
  unreadable?(rel: string, err: unknown): Next
}

export function walkMiniappFolder(root: string, v: MiniappFolderVisit, maxDepth = MINIAPP_FOLDER_DEPTH, skip: (name: string) => boolean = outsideMiniappCode): void {
  let stopped = false
  const walk = (rel: string, depth: number): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(rel ? join(root, rel) : root, { withFileTypes: true })
    } catch (err) {
      if (v.unreadable?.(rel, err) === STOP) stopped = true
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const e of entries) {
      if (stopped) return
      const r = rel ? `${rel}/${e.name}` : e.name
      let next: Next
      if (skip(e.name)) next = v.skipped?.(r, e.isDirectory())
      else if (e.isSymbolicLink()) next = v.link?.(r)
      else if (e.isDirectory()) {
        if (depth + 1 > maxDepth) next = v.tooDeep?.(r)
        else {
          next = v.dir?.(r)
          if (next !== STOP) walk(r, depth + 1)
        }
      } else if (e.isFile()) next = v.file(r)
      else next = v.other?.(r)
      if (next === STOP) stopped = true
    }
  }
  walk('', 0)
}
