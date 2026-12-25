import { gitIn } from './git-exec.js'
import { git, gitIgnoredPaths, type GitAt } from './git.js'
import { realOs } from '../os/real.js'

async function firstUnknownFile(root: string, known: ReadonlySet<string>, folder = ''): Promise<string | null> {
  for (const entry of await realOs().files.promises.readdir(realOs().paths.path.join(root, folder), { withFileTypes: true })) {
    const name = folder + entry.name
    if (name === '.git' || known.has(entry.isDirectory() ? `${name}/` : name)) continue
    const unknown = entry.isDirectory() ? await firstUnknownFile(root, known, `${name}/`) : name
    if (unknown) return unknown
  }
  return null
}

const isThere = (path: string): Promise<boolean> =>
  realOs().files.promises.access(path).then(
    () => true,
    () => false,
  )

export async function gitWorkOutOfStatus(at: GitAt, base: string): Promise<string | null> {
  const { cwd } = gitIn(at)
  const tracked = (await git(at, ['ls-files', '-v', '-z'])).split('\0')
  const unwatched: string[] = []
  for (const line of tracked) {
    if (/^[a-zS] /.test(line) && (await isThere(realOs().paths.path.join(cwd, line.slice(2))))) unwatched.push(line.slice(2))
  }
  if (unwatched.length) return `holds files git was told not to compare (${unwatched.join(', ')})`
  const ignored = await gitIgnoredPaths(at)
  const unknown = await firstUnknownFile(cwd, new Set([...tracked.map((line) => line.slice(2)), ...ignored, ...ignored.map((p) => p.replace(/\/$/, ''))]))
  if (unknown) return `holds a file git says nothing about (${unknown})`
  const heads = (await git(at, ['log', '--walk-reflogs', '--format=%H', 'HEAD'])).split('\n').filter(Boolean)
  return heads.length > 0 && heads.every((sha) => sha === base) ? null : 'may hold commits of its own'
}
