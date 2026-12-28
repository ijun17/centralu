import { lstatSync, realpathSync, statSync, type BigIntStats, type Stats } from 'node:fs'
import { lstat, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, posix, resolve, sep, win32, type PlatformPath } from 'node:path'
import { isMissing } from '../os/errors.js'
import { isInside, pathKey, samePath, type OsFamily } from '../os/rules.js'
import { shareRoot, walkLinks, walkLinksSync, type LinkWalk } from './link-walk.js'

const nativePath: PlatformPath = sep === '\\' ? win32 : posix
const windows = sep === '\\'
const family: OsFamily = windows ? 'windows' : 'posix'

export class UnsafePathError extends Error {
  override readonly name = 'UnsafePathError'
  readonly code = 'internal'

  constructor(message: string) {
    super(message)
  }
}

export class MissingPathError extends Error {
  override readonly name = 'MissingPathError'
  readonly code = 'internal'

  constructor(readonly rel: string) {
    super(`${rel || '.'} is no longer there`)
  }
}

export function folderMissing(path: string): Promise<boolean> {
  return stat(path).then((s) => !s.isDirectory(), isMissing)
}

export type CreatePathState = { readonly exists: boolean }

type WalkMode = 'existing' | 'create-leaf'

type WalkResult<S = Stats> = { readonly stats: S; readonly exists: true } | { readonly exists: false }

export function isMissingPathError(error: unknown): error is MissingPathError {
  return error instanceof MissingPathError
}

export async function assertExistingPath(root: string, rel: string): Promise<BigIntStats> {
  const result = await walkPath(root, rel, 'existing')
  if (!result.exists) throw new MissingPathError(rel)
  return result.stats
}

export async function assertCreatePath(root: string, rel: string): Promise<CreatePathState> {
  const result = await walkPath(root, rel, 'create-leaf')
  return { exists: result.exists }
}

export function assertExistingPathSync(root: string, rel: string): Stats {
  const result = walkPathSync(root, rel, 'existing')
  if (!result.exists) throw new MissingPathError(rel)
  return result.stats
}

async function walkPath(root: string, rel: string, mode: WalkMode): Promise<WalkResult<BigIntStats>> {
  const rootReal = await realpath(root)
  let current = rootReal
  const parts = pathParts(root, rel)
  if (parts.length === 0) return { stats: await stat(rootReal, { bigint: true }), exists: true }

  for (const [index, part] of parts.entries()) {
    if (part === '..') {
      current = checkedParent(rootReal, current)
      continue
    }

    const candidate = join(current, part)
    assertInside(rootReal, candidate)
    let stats: BigIntStats
    try {
      const linkStats = await lstat(candidate, { bigint: true })
      if (linkStats.isSymbolicLink()) {
        if (windows) offMachine(await walkLinks(candidate, shareRoot(rootReal)))
        const target = await realpath(candidate).catch((error: unknown) => {
          if (isMissing(error)) throw new MissingPathError(rel)
          throw error
        })
        assertInside(rootReal, target)
        stats = await stat(target, { bigint: true })
        current = target
      } else {
        stats = linkStats
        current = windows ? realInside(rootReal, await realpath(candidate)) : candidate
      }
    } catch (error) {
      if (isMissing(error) && mode === 'create-leaf' && index === parts.length - 1) return { exists: false }
      if (isMissing(error)) throw new MissingPathError(rel)
      throw error
    }
    if (index < parts.length - 1 && !stats.isDirectory()) throw new UnsafePathError(`${rel || '.'} is not a folder`)
    if (index === parts.length - 1) return { stats, exists: true }
  }

  return { stats: await stat(current, { bigint: true }), exists: true }
}

function walkPathSync(root: string, rel: string, mode: WalkMode): WalkResult {
  const rootReal = realpathSync.native(root)
  let current = rootReal
  const parts = pathParts(root, rel)
  if (parts.length === 0) return { stats: statSync(rootReal), exists: true }

  for (const [index, part] of parts.entries()) {
    if (part === '..') {
      current = checkedParent(rootReal, current)
      continue
    }

    const candidate = join(current, part)
    assertInside(rootReal, candidate)
    let stats: Stats
    try {
      const linkStats = lstatSync(candidate)
      if (linkStats.isSymbolicLink()) {
        if (windows) offMachine(walkLinksSync(candidate, shareRoot(rootReal)))
        const target = realpathSync.native(candidate)
        assertInside(rootReal, target)
        stats = statSync(target)
        current = target
      } else {
        stats = linkStats
        current = windows ? realInside(rootReal, realpathSync.native(candidate)) : candidate
      }
    } catch (error) {
      if (isMissing(error) && mode === 'create-leaf' && index === parts.length - 1) return { exists: false }
      if (isMissing(error)) throw new MissingPathError(rel)
      throw error
    }
    if (index < parts.length - 1 && !stats.isDirectory()) throw new UnsafePathError(`${rel || '.'} is not a folder`)
    if (index === parts.length - 1) return { stats, exists: true }
  }

  return { stats: statSync(current), exists: true }
}

export function pathParts(root: string, rel: string, p: PlatformPath = nativePath): readonly string[] {
  const rootResolved = p.resolve(root)
  const full = p.resolve(rootResolved, rel || '.')
  const parts = partsBelow(rootResolved, full, p)
  if (!windows || parts[0] !== '..' || !p.isAbsolute(rel)) return parts
  const fromLongName = partsBelow(canonicalPath(rootResolved), full, p)
  return fromLongName[0] === '..' ? parts : fromLongName
}

function partsBelow(root: string, full: string, p: PlatformPath): readonly string[] {
  const path = p.relative(root, full)
  if (p.isAbsolute(path)) throw new UnsafePathError('Path is outside the project')
  const separator = p.sep === '\\' ? /[/\\]+/ : '/'
  return path.split(separator).filter((part) => part.length > 0 && part !== '.')
}

export function canonicalPath(path: string): string {
  const full = resolve(path)
  try {
    return realpathSync.native(full)
  } catch {
    const parent = dirname(full)
    return parent === full ? full : join(canonicalPath(parent), basename(full))
  }
}

export function canonicalPathLater(path: string): Promise<string> {
  const full = resolve(path)
  return realpath(full).catch(async () => (dirname(full) === full ? full : join(await canonicalPathLater(dirname(full)), basename(full))))
}

export function canonicalKey(path: string): string {
  return pathKey(canonicalPath(path), family)
}

function checkedParent(rootReal: string, current: string): string {
  const parent = dirname(current)
  assertInside(rootReal, parent)
  return parent
}

export function assertInside(rootReal: string, real: string): void {
  if (!insideOnDisk(rootReal, real)) throw new UnsafePathError('Path is outside the project')
}

export function insideOnDisk(rootReal: string, real: string): boolean {
  if (!isInside(rootReal, real, family)) return false
  let above = real
  while (!samePath(above, rootReal, family)) above = dirname(above)
  return above === rootReal || sameFolder(above, rootReal)
}

function sameFolder(a: string, b: string): boolean {
  const [one, other] = [a, b].map((path) => statSync(path, { bigint: true, throwIfNoEntry: false }))
  return one !== undefined && other !== undefined && one.dev === other.dev && one.ino === other.ino
}

export function insideOneOf(roots: readonly string[], path: string): boolean {
  const real = canonicalPath(path)
  const above = new Set<string>()
  for (let folder = real, last = ''; folder !== last; last = folder, folder = dirname(folder)) {
    const id = folderId(folder)
    if (id !== null) above.add(id)
  }
  return roots.some((root) => {
    const rootReal = canonicalPath(root)
    return isInside(rootReal, real, family) || above.has(folderId(rootReal) ?? '')
  })
}

function folderId(path: string): string | null {
  try {
    const { dev, ino } = statSync(path, { bigint: true })
    return ino === 0n ? null : `${dev}:${ino}`
  } catch {
    return null
  }
}

function realInside(rootReal: string, real: string): string {
  assertInside(rootReal, real)
  return real
}

function offMachine(walk: LinkWalk): void {
  if (walk.ok) return
  throw new UnsafePathError(walk.reason === 'elsewhere' ? `Path leads off this machine (${walk.why})` : `Path cannot be checked: ${walk.why}`)
}
