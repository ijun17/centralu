import { lstatSync } from 'node:fs'
import { resolve } from 'node:path'
import { wireJoin, wireParent } from '@cc/protocol'
import { traitsFor } from '../os.js'
import type { OsWatcher } from '../os/port.js'
import { realOs } from '../os/real.js'
import { safeJoin } from './fs.js'
import { assertExistingPathSync, isMissingPathError } from './path-guard.js'

export const MAX_WATCHED_DIRS = 256

type ProjectWatch = { dirs: Map<string, OsWatcher | null>; tree: { root: string; watcher: OsWatcher } | null }

export type WatchHolder = string | number

const LOCAL_HOLDER = 'local'

export class DirWatchers {
  private byProject = new Map<string, ProjectWatch>()
  private wants = new Map<string, { root: string; by: Map<WatchHolder, readonly string[]> }>()
  private pending = new Map<string, Set<string>>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private closed = false
  private readonly released = new Map<string, number>()

  constructor(
    private onChange: (projectId: string, dirs: string[]) => void,
    private flushMs = 300,
    private oneTree = traitsFor().locksWatchedFolders,
  ) {}

  setWatched(projectId: string, root: string, rels: readonly string[], holder: WatchHolder = LOCAL_HOLDER): number {
    if (this.closed) return 0
    const entry = this.wants.get(projectId) ?? { root, by: new Map<WatchHolder, readonly string[]>() }
    entry.root = root
    if (rels.length > 0) entry.by.set(holder, [...rels])
    else entry.by.delete(holder)
    if (entry.by.size > 0) this.wants.set(projectId, entry)
    else this.wants.delete(projectId)
    return this.apply(projectId, root, [...entry.by.values()].flat())
  }

  forgetHolder(holder: WatchHolder): void {
    for (const [projectId, entry] of [...this.wants]) {
      if (!entry.by.delete(holder)) continue
      if (entry.by.size === 0) this.wants.delete(projectId)
      this.apply(projectId, entry.root, [...entry.by.values()].flat())
    }
  }

  private apply(projectId: string, root: string, rels: readonly string[]): number {
    if (this.released.has(projectId)) return 0
    const want = new Set([...new Set(rels)].slice(0, MAX_WATCHED_DIRS))
    const cur = this.byProject.get(projectId) ?? { dirs: new Map<string, OsWatcher | null>(), tree: null }
    this.byProject.set(projectId, cur)

    for (const [rel, w] of cur.dirs) {
      if (!want.has(rel)) {
        w?.close()
        cur.dirs.delete(rel)
      }
    }

    for (const rel of want) {
      if (cur.dirs.has(rel)) continue
      let abs = ''
      try {
        abs = safeJoin(root, rel)
        const info = assertExistingPathSync(root, rel)
        if (!info.isDirectory()) continue
      } catch (error) {
        if (isMissingPathError(error) && !isSymlink(abs)) this.schedule(projectId, rel)
        continue
      }
      if (this.oneTree) {
        cur.dirs.set(rel, null)
        continue
      }
      let w: OsWatcher
      try {
        w = realOs().files.watch(abs, {}, () => this.schedule(projectId, rel))
      } catch {
        this.schedule(projectId, rel)
        continue
      }
      w.on('error', () => {
        w.close()
        cur.dirs.delete(rel)
        this.schedule(projectId, rel)
      })
      cur.dirs.set(rel, w)
    }
    if (this.oneTree) this.watchTree(projectId, cur, root)
    return cur.dirs.size
  }

  private watchTree(projectId: string, cur: ProjectWatch, root: string): void {
    const abs = resolve(root)
    if (cur.tree && (cur.dirs.size === 0 || cur.tree.root !== abs)) {
      cur.tree.watcher.close()
      cur.tree = null
    }
    if (cur.tree || cur.dirs.size === 0) return
    const lost = () => {
      cur.tree?.watcher.close()
      cur.tree = null
      for (const rel of cur.dirs.keys()) this.schedule(projectId, rel)
      cur.dirs.clear()
    }
    let watcher: OsWatcher
    try {
      watcher = realOs().files.watch(abs, { recursive: true }, (event, name) => this.treeEvent(projectId, cur, event, name))
    } catch {
      return lost()
    }
    watcher.on('error', lost)
    cur.tree = { root: abs, watcher }
  }

  private treeEvent(projectId: string, cur: ProjectWatch, event: string, name: string | null): void {
    if (cur.dirs.size === 0) return
    if (!name) {
      for (const rel of cur.dirs.keys()) this.schedule(projectId, rel)
      return
    }
    const rel = wireJoin(...name.split(/[\\/]+/))
    const parent = wireParent(rel)
    if (cur.dirs.has(parent)) this.schedule(projectId, parent)
    if (cur.dirs.has(rel)) this.schedule(projectId, rel)
    if (event !== 'rename') return
    for (const dir of cur.dirs.keys()) if (dir.startsWith(`${rel}/`)) this.schedule(projectId, dir)
  }

  private schedule(projectId: string, rel: string): void {
    if (this.closed) return
    const set = this.pending.get(projectId) ?? new Set<string>()
    set.add(rel)
    this.pending.set(projectId, set)
    if (this.timers.has(projectId)) return
    const t = setTimeout(() => {
      this.timers.delete(projectId)
      const dirs = [...(this.pending.get(projectId) ?? [])]
      this.pending.delete(projectId)
      if (dirs.length && !this.closed) this.onChange(projectId, dirs)
    }, this.flushMs)
    t.unref?.()
    this.timers.set(projectId, t)
  }

  async without<T>(projectId: string, during: () => Promise<T>): Promise<T> {
    const cur = this.byProject.get(projectId)
    if (cur) closeAll(cur)
    this.byProject.delete(projectId)
    this.released.set(projectId, (this.released.get(projectId) ?? 0) + 1)
    try {
      return await during()
    } finally {
      const left = (this.released.get(projectId) ?? 1) - 1
      if (left > 0) this.released.set(projectId, left)
      else this.released.delete(projectId)
      const entry = this.wants.get(projectId)
      const rels = entry && !this.closed && left === 0 ? [...entry.by.values()].flat() : []
      if (entry && rels.length) this.apply(projectId, entry.root, rels)
      for (const rel of new Set(rels)) this.schedule(projectId, rel)
    }
  }

  drop(projectId: string): void {
    const cur = this.byProject.get(projectId)
    if (cur) closeAll(cur)
    this.byProject.delete(projectId)
    this.wants.delete(projectId)
    const t = this.timers.get(projectId)
    if (t) clearTimeout(t)
    this.timers.delete(projectId)
    this.pending.delete(projectId)
  }

  watchedCount(projectId: string): number {
    return this.byProject.get(projectId)?.dirs.size ?? 0
  }

  close(): void {
    this.closed = true
    for (const cur of this.byProject.values()) closeAll(cur)
    this.byProject.clear()
    this.wants.clear()
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
    this.pending.clear()
  }
}

function closeAll(cur: ProjectWatch): void {
  for (const w of cur.dirs.values()) w?.close()
  cur.tree?.watcher.close()
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}
