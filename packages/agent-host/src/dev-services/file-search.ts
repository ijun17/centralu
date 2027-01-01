import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { wireJoin } from '@cc/protocol'
import type { GitIn } from './git-exec.js'

const MAX_FILES = 20_000
const TTL_MS = 15_000
const WALK_DEPTH = 6

type Index = { files: string[]; at: number; byGit: boolean }
const cache = new Map<string, Index>()

export function invalidateFileIndex(root?: string): void {
  if (root) cache.delete(root)
  else cache.clear()
}

export function heldFileIndexes(): number {
  return cache.size
}

async function gitFiles(g: GitIn): Promise<string[] | null> {
  try {
    const stdout = await g.run(['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
    const files = stdout.split('\0').filter(Boolean)
    return files.length > 0 ? files.slice(0, MAX_FILES) : null
  } catch {
    return null
  }
}

const SKIP = new Set(['.git', 'node_modules', 'dist', 'build', 'target', '.next', '.venv', '__pycache__'])

async function walk(root: string): Promise<string[]> {
  const out: string[] = []
  const queue: { dir: string; rel: string; depth: number }[] = [{ dir: root, rel: '', depth: 0 }]
  while (queue.length > 0 && out.length < MAX_FILES) {
    const next = queue.shift()
    if (!next) break
    const { dir, rel, depth } = next
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (e.name.startsWith('.') && e.name !== '.env') continue
      if (e.isDirectory()) {
        if (SKIP.has(e.name) || depth >= WALK_DEPTH) continue
        queue.push({ dir: join(dir, e.name), rel: wireJoin(rel, e.name), depth: depth + 1 })
      } else {
        out.push(wireJoin(rel, e.name))
        if (out.length >= MAX_FILES) break
      }
    }
  }
  return out
}

async function indexOf(root: string, git: GitIn | null): Promise<string[]> {
  const now = Date.now()
  const hit = cache.get(root)
  if (hit && hit.byGit === !!git && now - hit.at < TTL_MS) return hit.files
  for (const [r, index] of cache) if (now - index.at >= TTL_MS) cache.delete(r)
  const files = (git && (await gitFiles(git))) ?? (await walk(root))
  cache.set(root, { files, at: Date.now(), byGit: !!git })
  return files
}

export type FileHit = { path: string; name: string }

const comparable = (text: string): string => text.normalize('NFC')

export function score(path: string, query: string): number | null {
  if (!query) return 0
  const lowerPath = path.toLowerCase()
  const q = query.toLowerCase()
  const name = path.slice(path.lastIndexOf('/') + 1)
  const lowerName = name.toLowerCase()

  const inName = lowerName.indexOf(q)
  if (inName >= 0) return 1000 - inName * 10 - depthPenalty(path)

  const inPath = lowerPath.indexOf(q)
  if (inPath >= 0) return 600 - Math.min(inPath, 40) - depthPenalty(path)

  const sub = subsequenceScore(lowerName, q)
  if (sub !== null) return 400 + sub - depthPenalty(path)

  const subPath = subsequenceScore(lowerPath, q)
  if (subPath !== null) return 100 + subPath - depthPenalty(path)

  return null
}

function depthPenalty(path: string): number {
  let slashes = 0
  for (const c of path) if (c === '/') slashes++
  return Math.min(slashes * 2, 30)
}

function subsequenceScore(haystack: string, needle: string): number | null {
  let hi = 0
  let streak = 0
  let best = 0
  for (const ch of needle) {
    const found = haystack.indexOf(ch, hi)
    if (found === -1) return null
    streak = found === hi ? streak + 1 : 1
    best += streak
    hi = found + 1
  }
  return Math.min(best * 4, 150)
}

const TAIL_HITS = 8

export async function filesEndingWith(root: string, git: GitIn | null, refs: readonly string[]): Promise<string[][]> {
  const files = (await indexOf(root, git)).map((path) => ({ path, compared: `/${comparable(path)}` }))
  return refs.map((ref) => {
    const tail = `/${comparable(ref)}`
    const hits: string[] = []
    for (const { path, compared } of files) {
      if (!compared.endsWith(tail)) continue
      hits.push(path)
      if (hits.length === TAIL_HITS) break
    }
    return hits
  })
}

export async function searchFiles(root: string, git: GitIn | null, query: string, limit = 20): Promise<FileHit[]> {
  const files = await indexOf(root, git)
  const q = comparable(query.trim())

  const scored: { path: string; s: number }[] = []
  for (const path of files) {
    const s = score(comparable(path), q)
    if (s !== null) scored.push({ path, s })
  }
  scored.sort((a, b) => (b.s === a.s ? a.path.length - b.path.length : b.s - a.s))
  return scored.slice(0, limit).map(({ path }) => ({ path, name: path.slice(path.lastIndexOf('/') + 1) }))
}
