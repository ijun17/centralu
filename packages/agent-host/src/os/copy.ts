import { errnoCode } from './errors.js'
import type { CopyTreeOptions, LinkKind, OsDirent, OsError, OsStats } from './port.js'
import type { PlatformPath } from 'node:path'
import { retarget, type OsFamily } from './rules.js'

export type CopyStep =
  | { op: 'lstat'; path: string }
  | { op: 'stat'; path: string }
  | { op: 'list'; path: string }
  | { op: 'leadsToFolder'; path: string }
  | { op: 'real'; path: string }
  | { op: 'readlink'; path: string }
  | { op: 'mkdir'; path: string; parents: boolean }
  | { op: 'copyFile'; from: string; to: string }
  | { op: 'symlink'; target: string; path: string; kind: LinkKind | undefined }
  | { op: 'unlink'; path: string }
  | { op: 'chmod'; path: string; mode: number }
  | { op: 'utimes'; path: string; atimeMs: number; mtimeMs: number }

export type CopyAnswer =
  | { op: 'lstat'; stat: OsStats | undefined }
  | { op: 'stat'; stat: OsStats | undefined }
  | { op: 'list'; entries: readonly OsDirent[] }
  | { op: 'leadsToFolder'; yes: boolean }
  | { op: 'real'; path: string | null }
  | { op: 'readlink'; text: string }
  | { op: 'done' }

type Steps<T> = Generator<CopyStep, T, CopyAnswer>

const unexpected = (step: CopyStep['op'], answer: CopyAnswer): Error =>
  new Error(`copy: ${answer.op} given for ${step}`)

function* lstat(path: string): Steps<OsStats | undefined> {
  const a = yield { op: 'lstat', path }
  if (a.op !== 'lstat') throw unexpected('lstat', a)
  return a.stat
}
function* stat(path: string): Steps<OsStats | undefined> {
  const a = yield { op: 'stat', path }
  if (a.op !== 'stat') throw unexpected('stat', a)
  return a.stat
}
function* list(path: string): Steps<readonly OsDirent[]> {
  const a = yield { op: 'list', path }
  if (a.op !== 'list') throw unexpected('list', a)
  return a.entries
}
function* leadsToFolder(path: string): Steps<boolean> {
  const a = yield { op: 'leadsToFolder', path }
  if (a.op !== 'leadsToFolder') throw unexpected('leadsToFolder', a)
  return a.yes
}
function* real(path: string): Steps<string | null> {
  const a = yield { op: 'real', path }
  if (a.op !== 'real') throw unexpected('real', a)
  return a.path
}
function* readlink(path: string): Steps<string> {
  const a = yield { op: 'readlink', path }
  if (a.op !== 'readlink') throw unexpected('readlink', a)
  return a.text
}

function cpError(code: string, message: string, path: string): OsError {
  return Object.assign(new Error(message), { code, syscall: 'cp', path })
}

const sameEntry = (a: OsStats, b: OsStats) => !!a.ino && !!a.dev && a.ino === b.ino && a.dev === b.dev

type Kind = 'file' | 'dir' | 'link' | 'other'
const kindOf = (e: { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }): Kind =>
  e.isSymbolicLink() ? 'link' : e.isDirectory() ? 'dir' : e.isFile() ? 'file' : 'other'

export function copiedLinkKind(target: string, toFolder: boolean, family: OsFamily): LinkKind | undefined {
  if (family !== 'windows') return undefined
  if (!toFolder) return 'file'
  return /^(\\\\\?\\)?[A-Za-z]:[\\/]/.test(target) ? 'junction' : 'dir'
}

export function* copySteps(
  from: string,
  to: string,
  o: CopyTreeOptions,
  family: OsFamily,
  P: PlatformPath,
): Steps<void> {
  const src = yield* lstat(from)
  if (!src)
    throw Object.assign(new Error(`ENOENT: no such file or directory, lstat '${from}'`), {
      code: 'ENOENT',
      syscall: 'lstat',
      path: from,
    })
  const dest = yield* lstat(to)
  const srcKind = kindOf(src)
  if (dest && sameEntry(dest, src))
    throw cpError(
      'ERR_FS_CP_EINVAL',
      `Invalid src or dest: cp returned EINVAL (src and dest cannot be the same) ${to}`,
      to,
    )
  if (srcKind === 'dir' && dest && !dest.isDirectory())
    throw cpError(
      'ERR_FS_CP_DIR_TO_NON_DIR',
      `Cannot overwrite non-directory ${to} with directory ${from}`,
      to,
    )
  if (srcKind !== 'dir' && dest?.isDirectory())
    throw cpError(
      'ERR_FS_CP_NON_DIR_TO_DIR',
      `Cannot overwrite directory ${to} with non-directory ${from}`,
      to,
    )
  if (srcKind === 'dir') {
    for (
      let above = P.dirname(P.resolve(to)), last = '';
      above !== last;
      last = above, above = P.dirname(above)
    ) {
      const parent = yield* stat(above)
      if (parent && sameEntry(parent, src)) {
        throw cpError(
          'ERR_FS_CP_EINVAL',
          `Invalid src or dest: cp returned EINVAL (cannot copy ${from} to a subdirectory of self ${to}) ${to}`,
          to,
        )
      }
    }
  }
  yield { op: 'mkdir', path: P.dirname(P.resolve(to)), parents: true }

  let realFrom: string | null | undefined

  type Task =
    | { kind: Kind; from: string; to: string; stat: OsStats | undefined }
    | { kind: 'mode'; to: string; mode: number }
  const tasks: Task[] = [{ kind: srcKind, from, to, stat: src }]
  for (let t = tasks.pop(); t; t = tasks.pop()) {
    if (t.kind === 'mode') {
      yield { op: 'chmod', path: t.to, mode: t.mode }
      continue
    }
    if (t.kind === 'other')
      throw cpError('ERR_FS_CP_UNKNOWN', `Cannot copy an unknown file type: ${t.from}`, t.from)
    const there = yield* lstat(t.to)
    const stat = t.kind === 'link' ? undefined : (t.stat ?? (yield* lstat(t.from)))
    if (t.kind !== 'link' && !stat) continue
    if (!stat || stat.isSymbolicLink()) {
      const written = yield* readlink(t.from)
      let target =
        o.verbatimSymlinks || P.isAbsolute(written) ? written : P.resolve(P.dirname(t.from), written)
      if (o.links && P.isAbsolute(target)) {
        let moved = retarget(target, o.links, family)
        if (moved === null) {
          if (realFrom === undefined) realFrom = yield* real(o.links.from)
          const leads = realFrom === null ? null : yield* real(t.from)
          if (realFrom !== null && leads !== null)
            moved = retarget(leads, { from: realFrom, to: o.links.to }, family)
        }
        if (moved !== null) target = moved
      }
      const kind =
        family === 'windows' ? copiedLinkKind(target, yield* leadsToFolder(t.from), family) : undefined
      if (there?.isSymbolicLink()) yield { op: 'unlink', path: t.to }
      yield { op: 'symlink', target, path: t.to, kind }
      continue
    }
    if (t.kind === 'dir') {
      if (!o.recursive)
        throw cpError('ERR_FS_EISDIR', `Recursive option is required to copy a directory: ${t.from}`, t.from)
      if (there && !there.isDirectory())
        throw cpError(
          'ERR_FS_CP_DIR_TO_NON_DIR',
          `Cannot overwrite non-directory ${t.to} with directory ${t.from}`,
          t.to,
        )
      if (!there) {
        yield { op: 'mkdir', path: t.to, parents: false }
        tasks.push({ kind: 'mode', to: t.to, mode: stat.mode })
      }
      const entries = yield* list(t.from)
      for (let i = entries.length - 1; i >= 0; i--) {
        const e = entries[i]
        if (e)
          tasks.push({
            kind: kindOf(e),
            from: P.join(t.from, e.name),
            to: P.join(t.to, e.name),
            stat: undefined,
          })
      }
      continue
    }
    if (there?.isDirectory())
      throw cpError(
        'ERR_FS_CP_NON_DIR_TO_DIR',
        `Cannot overwrite directory ${t.to} with non-directory ${t.from}`,
        t.to,
      )
    if (there) {
      if (o.force === false) {
        if (o.errorOnExist)
          throw cpError(
            'ERR_FS_CP_EEXIST',
            `Target already exists: cp returned EEXIST (${t.to} already exists)`,
            t.to,
          )
        continue
      }
      yield { op: 'unlink', path: t.to }
    }
    yield { op: 'copyFile', from: t.from, to: t.to }
    if (o.preserveTimestamps) yield { op: 'utimes', path: t.to, atimeMs: stat.atimeMs, mtimeMs: stat.mtimeMs }
    yield { op: 'chmod', path: t.to, mode: stat.mode }
  }
}

export type CopyFilesSync = {
  lstatSync(path: string, options: { throwIfNoEntry: false }): OsStats | undefined
  statSync(path: string, options: { throwIfNoEntry: false }): OsStats | undefined
  readdirSync(path: string, options: { withFileTypes: true }): OsDirent[]
  realpathNativeSync(path: string): string
  readlinkSync(path: string): string
  mkdirSync(path: string, options?: { recursive?: boolean }): void
  copyFileSync(from: string, to: string): void
  symlinkSync(target: string, path: string, kind?: LinkKind): void
  unlinkSync(path: string): void
  chmodSync(path: string, mode: number): void
  utimesSync(path: string, atime: number | Date, mtime: number | Date): void
}

export type CopyFilesAsync = {
  lstat(path: string): Promise<OsStats>
  stat(path: string): Promise<OsStats>
  readdir(path: string, options: { withFileTypes: true }): Promise<OsDirent[]>
  realpath(path: string): Promise<string>
  readlink(path: string): Promise<string>
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>
  copyFile(from: string, to: string): Promise<void>
  symlink(target: string, path: string, kind?: LinkKind): Promise<void>
  unlink(path: string): Promise<void>
  chmod(path: string, mode: number): Promise<void>
  utimes(path: string, atime: number | Date, mtime: number | Date): Promise<void>
}

const DONE: CopyAnswer = { op: 'done' }
const isMissing = (e: unknown) => errnoCode(e) === 'ENOENT'

function answerSync(f: CopyFilesSync, s: CopyStep): CopyAnswer {
  switch (s.op) {
    case 'lstat':
      return { op: 'lstat', stat: f.lstatSync(s.path, { throwIfNoEntry: false }) }
    case 'stat':
      return { op: 'stat', stat: f.statSync(s.path, { throwIfNoEntry: false }) }
    case 'list':
      return { op: 'list', entries: f.readdirSync(s.path, { withFileTypes: true }) }
    case 'leadsToFolder':
      try {
        return {
          op: 'leadsToFolder',
          yes: f.statSync(s.path, { throwIfNoEntry: false })?.isDirectory() ?? false,
        }
      } catch {
        return { op: 'leadsToFolder', yes: false }
      }
    case 'real':
      try {
        return { op: 'real', path: f.realpathNativeSync(s.path) }
      } catch {
        return { op: 'real', path: null }
      }
    case 'readlink':
      return { op: 'readlink', text: f.readlinkSync(s.path) }
    case 'mkdir':
      f.mkdirSync(s.path, { recursive: s.parents })
      return DONE
    case 'copyFile':
      f.copyFileSync(s.from, s.to)
      return DONE
    case 'symlink':
      f.symlinkSync(s.target, s.path, s.kind)
      return DONE
    case 'unlink':
      f.unlinkSync(s.path)
      return DONE
    case 'chmod':
      f.chmodSync(s.path, s.mode)
      return DONE
    case 'utimes':
      f.utimesSync(s.path, s.atimeMs / 1000, s.mtimeMs / 1000)
      return DONE
  }
}

async function answerAsync(f: CopyFilesAsync, s: CopyStep): Promise<CopyAnswer> {
  switch (s.op) {
    case 'lstat':
      try {
        return { op: 'lstat', stat: await f.lstat(s.path) }
      } catch (e) {
        if (isMissing(e)) return { op: 'lstat', stat: undefined }
        throw e
      }
    case 'stat':
      try {
        return { op: 'stat', stat: await f.stat(s.path) }
      } catch (e) {
        if (isMissing(e)) return { op: 'stat', stat: undefined }
        throw e
      }
    case 'list':
      return { op: 'list', entries: await f.readdir(s.path, { withFileTypes: true }) }
    case 'leadsToFolder':
      return {
        op: 'leadsToFolder',
        yes: await f.stat(s.path).then(
          (st) => st.isDirectory(),
          () => false,
        ),
      }
    case 'real':
      return { op: 'real', path: await f.realpath(s.path).catch(() => null) }
    case 'readlink':
      return { op: 'readlink', text: await f.readlink(s.path) }
    case 'mkdir':
      await f.mkdir(s.path, { recursive: s.parents })
      return DONE
    case 'copyFile':
      await f.copyFile(s.from, s.to)
      return DONE
    case 'symlink':
      await f.symlink(s.target, s.path, s.kind)
      return DONE
    case 'unlink':
      await f.unlink(s.path)
      return DONE
    case 'chmod':
      await f.chmod(s.path, s.mode)
      return DONE
    case 'utimes':
      await f.utimes(s.path, s.atimeMs / 1000, s.mtimeMs / 1000)
      return DONE
  }
}

export function copyTreeSync(
  f: CopyFilesSync,
  from: string,
  to: string,
  o: CopyTreeOptions | undefined,
  family: OsFamily,
  P: PlatformPath,
): void {
  const steps = copySteps(from, to, o ?? {}, family, P)
  for (let s = steps.next(); !s.done;) s = steps.next(answerSync(f, s.value))
}

function answeredWithin(answer: Promise<CopyAnswer>, ms: number | undefined, step: CopyStep): Promise<CopyAnswer> {
  if (ms === undefined || step.op === 'copyFile') return answer
  let timer: NodeJS.Timeout
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const { path } = step
      reject(Object.assign(new Error(`ETIMEDOUT: ${step.op} '${path}' did not answer within ${ms} ms; a link into a share or drive that is not answering?`), { code: 'ETIMEDOUT', syscall: step.op, path }))
    }, ms)
    timer.unref()
  })
  return Promise.race([answer, late]).finally(() => clearTimeout(timer))
}

export async function copyTreeAsync(
  f: CopyFilesAsync,
  from: string,
  to: string,
  o: CopyTreeOptions | undefined,
  family: OsFamily,
  P: PlatformPath,
): Promise<void> {
  const steps = copySteps(from, to, o ?? {}, family, P)
  for (let s = steps.next(); !s.done;) s = steps.next(await answeredWithin(answerAsync(f, s.value), o?.stepMs, s.value))
}
