import { errnoCode } from '../os/errors.js'
import { lstatSync, readdirSync, readlinkSync, type Dirent } from 'node:fs'
import { lstat, readdir, readlink } from 'node:fs/promises'
import { win32 } from 'node:path'
import { windowsShortens } from '@cc/protocol'

export type LinkWalk = { ok: true } | { ok: false; reason: 'elsewhere' | 'unchecked'; why: string }

export const DRIVE_PATH = /^[A-Za-z]:[\\/]/

const MAX_LINK_HOPS = 64

export function localLinkTarget(target: string): boolean {
  if (DRIVE_PATH.test(target)) return !target.slice(2).includes(':')
  return target !== '' && !/^[\\/]/.test(target) && !target.includes(':')
}

export function shareRoot(path: string): string | undefined {
  const m = SHARE.exec(path)
  return m ? `\\\\${m[1]}\\${m[2]}\\` : undefined
}

const SHARE = /^[\\/]{2}([^\\/?.][^\\/]*)[\\/]([^\\/]+)(?:[\\/]|$)/

function onShare(path: string, home: string | undefined): boolean {
  if (home === undefined) return false
  const root = shareRoot(path)
  return root !== undefined && root.toLowerCase() === home.toLowerCase() && !path.slice(2).includes(':')
}

type Ask = { list: string } | { readlink: string } | { identity: string }
type Failed = { failed: string | undefined }
type Identity = { dev: bigint; ino: bigint }
type Answer = Dirent[] | string | Identity | Failed

const isIdentity = (a: Answer): a is Identity => typeof a === 'object' && !Array.isArray(a) && 'ino' in a
const isFailed = (a: Answer): a is Failed => typeof a === 'object' && !Array.isArray(a) && 'failed' in a

const MAX_SHORT_NAME_SCAN = 10_000

function* shortNameEntry(folder: string, part: string, listed: Dirent[]): Generator<Ask, Dirent | null, Answer> {
  const self = yield { identity: win32.join(folder, part) }
  if (!isIdentity(self)) return null
  const { dev, ino } = self
  const first = part.charAt(0).toLowerCase()
  const likely = (e: Dirent) => (e.name.replace(/^[. ]+/, '')[0]?.toLowerCase() === first ? 0 : 1)
  const order = [...listed].sort((a, b) => likely(a) - likely(b)).slice(0, MAX_SHORT_NAME_SCAN)
  for (const e of order) {
    const other = yield { identity: win32.join(folder, e.name) }
    if (isIdentity(other) && other.ino === ino && other.dev === dev) return e
  }
  return null
}

function* walkSteps(abs: string, home: string | undefined): Generator<Ask, LinkWalk, Answer> {
  let path = abs
  for (let hops = 0; hops <= MAX_LINK_HOPS; hops++) {
    const { root } = win32.parse(path)
    if (!DRIVE_PATH.test(root) && !onShare(path, home)) return { ok: false, reason: 'elsewhere', why: path }
    const parts = path.slice(root.length).split(/[\\/]+/).filter(Boolean)
    let current = root
    let next: string | null = null
    for (const [i, part] of parts.entries()) {
      const listed = yield { list: current }
      if (!Array.isArray(listed)) {
        const code = isFailed(listed) ? listed.failed : undefined
        if (code === 'ENOENT' || code === 'ENOTDIR') return { ok: true }
        return { ok: false, reason: 'unchecked', why: `${current} cannot be listed (${code})` }
      }
      let entry = listed.find((e) => e.name === part) ?? listed.find((e) => e.name.toLowerCase() === part.toLowerCase())
      if (!entry && part.includes('~') && !part.includes(':') && !windowsShortens(part)) entry = (yield* shortNameEntry(current, part, listed)) ?? undefined
      if (!entry) {
        if (/[~:]/.test(part) || windowsShortens(part)) return { ok: false, reason: 'unchecked', why: `${win32.join(current, part)} is not a name in its folder` }
        return { ok: true }
      }
      const candidate = win32.join(current, entry.name)
      if (entry.isSymbolicLink()) {
        const target = yield { readlink: candidate }
        if (typeof target !== 'string') return { ok: false, reason: 'unchecked', why: `the target of ${candidate} cannot be read` }
        if (!localLinkTarget(target) && !onShare(target, home)) return { ok: false, reason: 'elsewhere', why: target }
        next = win32.resolve(current, target, ...parts.slice(i + 1))
        break
      }
      current = candidate
    }
    if (next === null) return { ok: true }
    path = next
  }
  return { ok: false, reason: 'unchecked', why: `more than ${MAX_LINK_HOPS} links lead from ${abs}` }
}

const failed = (e: unknown): Failed => ({ failed: errnoCode(e) })

export async function walkLinks(abs: string, home?: string): Promise<LinkWalk> {
  const steps = walkSteps(abs, home)
  let step = steps.next()
  while (!step.done) {
    const ask = step.value
    const answer: Answer = await ('list' in ask
      ? readdir(ask.list, { withFileTypes: true })
      : 'readlink' in ask
        ? readlink(ask.readlink)
        : lstat(ask.identity, { bigint: true }).then(({ dev, ino }) => ({ dev, ino }))
    ).catch(failed)
    step = steps.next(answer)
  }
  return step.value
}

export function walkLinksSync(abs: string, home?: string): LinkWalk {
  const steps = walkSteps(abs, home)
  let step = steps.next()
  while (!step.done) {
    const ask = step.value
    let answer: Answer
    try {
      if ('list' in ask) answer = readdirSync(ask.list, { withFileTypes: true })
      else if ('readlink' in ask) answer = readlinkSync(ask.readlink)
      else {
        const { dev, ino } = lstatSync(ask.identity, { bigint: true })
        answer = { dev, ino }
      }
    } catch (e) {
      answer = failed(e)
    }
    step = steps.next(answer)
  }
  return step.value
}
