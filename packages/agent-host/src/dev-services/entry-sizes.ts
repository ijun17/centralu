import { lstat, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { execText, type ExecFailure } from '../os/exec.js'

const SIZE_BUDGET_MS = 5000

export async function duSizes(cwd: string, paths: string[]): Promise<Map<string, number>> {
  const sizes = new Map<string, number>()
  try {
    const out = await execText('du', ['-sk', '--', ...paths], { cwd, timeoutMs: SIZE_BUDGET_MS, maxBuffer: 1 << 20 }).then(
      (r) => r.stdout,
      (e: ExecFailure) => e.stdout ?? '',
    )
    if (out.length === 0) throw new Error('du answered nothing')
    for (const line of out.split('\n')) {
      const [kb, ...rest] = line.split('\t')
      const p = rest.join('\t').trim()
      if (p && kb) sizes.set(p.replace(/\/$/, ''), Number(kb) * 1024)
    }
  } catch {}
  return sizes
}

export async function walkedSizes(cwd: string, paths: string[]): Promise<Map<string, number>> {
  const deadline = Date.now() + SIZE_BUDGET_MS
  const sizes = new Map<string, number>()
  for (const path of paths) {
    const key = path.replace(/\/$/, '')
    const bytes = await treeBytes(resolve(cwd, key), deadline)
    if (bytes !== null) sizes.set(key, bytes)
  }
  return sizes
}

const SIZE_BATCH = 256
const MAX_SIZED_ENTRIES = 1_000_000

export async function treeBytes(path: string, deadline: number, maxEntries: number = MAX_SIZED_ENTRIES): Promise<number | null> {
  const top = await lstat(path).catch(() => null)
  if (!top) return null
  if (top.isFile()) return top.size
  if (!top.isDirectory()) return 0
  let total = 0
  let seen = 0
  const folders = [path]
  while (folders.length > 0) {
    if (Date.now() > deadline) return null
    const folder = folders.pop()
    if (folder === undefined) break
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
    seen += entries.length
    if (seen > maxEntries) return null
    const files: string[] = []
    for (const entry of entries) {
      if (entry.isDirectory()) folders.push(join(folder, entry.name))
      else if (entry.isFile()) files.push(join(folder, entry.name))
    }
    for (let i = 0; i < files.length; i += SIZE_BATCH) {
      if (Date.now() > deadline) return null
      const each = await Promise.all(files.slice(i, i + SIZE_BATCH).map((file) => lstat(file).then((s) => (s.isFile() ? s.size : 0), () => 0)))
      for (const bytes of each) total += bytes
    }
  }
  return total
}
