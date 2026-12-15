import type { Os, OsStats } from './port.js'
import { systemTool } from './rules.js'
import { errnoCode } from './errors.js'

type HostPath = string

export type TrashOs = Pick<Os, 'files' | 'paths' | 'processes' | 'env' | 'clock'>

export class TrashRefused extends Error {}

function refuse(why: string): never {
  throw new TrashRefused(why)
}

export type TrashKind = 'recycle-bin' | 'mac' | 'freedesktop'

export const trashKindOf = (platform: NodeJS.Platform): TrashKind => (platform === 'win32' ? 'recycle-bin' : platform === 'darwin' ? 'mac' : 'freedesktop')

export async function trashFolder(os: TrashOs, kind: TrashKind, path: HostPath): Promise<void> {
  const full = os.paths.path.resolve(path)
  if (!os.files.lstatSync(full, { throwIfNoEntry: false })) refuse(`${full} is not there`)
  if (kind === 'recycle-bin') return recycle(os, full)
  if (kind === 'mac') return trashOnMac(os, full)
  return freedesktopTrash(os, full)
}

const WINDOWS_EPOCH_100NS = 116444736000000000n
const NAME_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'

async function recycle(os: TrashOs, full: HostPath): Promise<void> {
  const { path } = os.paths
  const root = path.parse(full).root
  if (!/^[A-Za-z]:\\$/.test(root)) refuse(`${full} is not on a drive with a Recycle Bin`)
  const sid = await accountSid(os)
  const bin = path.join(root, '$Recycle.Bin', sid)
  const binStat = os.files.lstatSync(bin, { throwIfNoEntry: false })
  if (!binStat) refuse(`${root} has no Recycle Bin for this account (${bin})`)
  if (binStat.isSymbolicLink() || !binStat.isDirectory()) refuse(`${bin} is not a Recycle Bin folder`)
  const id = freeName(os, bin)
  const moved = path.join(bin, `$R${id}`)
  const info = path.join(bin, `$I${id}`)
  const size = sizeOf(os, full)
  await os.files.promises.rename(full, moved)
  try {
    os.files.writeFileSync(info, recycleRecord(full, size, os.clock.now()), { flag: 'wx' })
  } catch (e) {
    await os.files.promises.rename(moved, full).catch((back: unknown) => refuse(`${full} was moved to ${moved}, its Recycle Bin record could not be written (${String(e)}), and it could not be moved back (${String(back)})`))
    refuse(`its Recycle Bin record could not be written (${String(e)})`)
  }
}

export function recycleRecord(full: HostPath, size: number, nowMs: number): Buffer {
  const name = Buffer.from(`${full}\0`, 'utf16le')
  const head = Buffer.alloc(28)
  head.writeBigInt64LE(2n, 0)
  head.writeBigInt64LE(BigInt(size), 8)
  head.writeBigInt64LE(BigInt(Math.trunc(nowMs)) * 10000n + WINDOWS_EPOCH_100NS, 16)
  head.writeInt32LE(full.length + 1, 24)
  return Buffer.concat([head, name])
}

async function accountSid(os: TrashOs): Promise<string> {
  const run = await os.processes.run(systemTool(['whoami.exe'], os.env.all()), ['/user', '/fo', 'csv', '/nh'], { timeoutMs: 10_000 }).catch(() => null)
  const sid = run && run.code === 0 ? /S-1-\d+(?:-\d+)+/.exec(run.stdout.toString('utf8'))?.[0] : undefined
  return sid ?? refuse('the Windows account it runs as could not be read')
}

function freeName(os: TrashOs, bin: HostPath): string {
  for (let tries = 0; tries < 32; tries++) {
    const id = Array.from({ length: 6 }, () => NAME_CHARS[Math.floor(Math.random() * NAME_CHARS.length)]).join('')
    const taken = [`$R${id}`, `$I${id}`].some((n) => os.files.lstatSync(os.paths.path.join(bin, n), { throwIfNoEntry: false }))
    if (!taken) return id
  }
  return refuse(`no free name in ${bin}`)
}

function sizeOf(os: TrashOs, at: HostPath): number {
  const s = os.files.lstatSync(at)
  if (!s.isDirectory()) return s.size
  return os.files.readdirSync(at).reduce((sum, name) => sum + sizeOf(os, os.paths.path.join(at, name)), 0)
}

const MAC_TRASH = `function run(argv) {
  ObjC.import('Foundation')
  const error = Ref()
  const ok = $.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(argv[0]), null, error)
  if (!ok) throw new Error(ObjC.unwrap(error[0].localizedDescription))
  return 'trashed'
}`

async function trashOnMac(os: TrashOs, full: HostPath): Promise<void> {
  const run = await os.processes.run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_TRASH, full], { timeoutMs: 60_000 })
  if (run.code !== 0 || run.stdout.toString('utf8').trim() !== 'trashed') refuse(run.stderr.toString('utf8').trim() || `the Trash did not take ${full}`)
}

async function freedesktopTrash(os: TrashOs, full: HostPath): Promise<void> {
  const { path } = os.paths
  const target = trashFor(os, full)
  for (const sub of ['files', 'info']) os.files.mkdirSync(path.join(target.dir, sub), { recursive: true, mode: 0o700 })
  const base = path.basename(full)
  const { name, info } = reserveInfo(os, target.dir, base, target.shownPath(full))
  try {
    await os.files.promises.rename(full, path.join(target.dir, 'files', name))
  } catch (e) {
    os.files.rmSync(info, { force: true })
    refuse(`it could not be moved to ${target.dir} (${String(e)})`)
  }
}

type TrashDir = { dir: HostPath; shownPath: (full: HostPath) => string }

function trashFor(os: TrashOs, full: HostPath): TrashDir {
  const { path } = os.paths
  const home = os.env.home
  const dataHome = os.env.get('XDG_DATA_HOME') || path.join(home, '.local', 'share')
  const dev = os.files.statSync(path.dirname(full)).dev
  if (deviceOf(os, dataHome) === dev) return { dir: path.join(dataHome, 'Trash'), shownPath: (p) => p }
  const top = topOf(os, full, dev)
  const uid = os.files.statSync(home).uid
  const shared = path.join(top, '.Trash')
  const sharedStat = os.files.lstatSync(shared, { throwIfNoEntry: false })
  const sticky = !!sharedStat && sharedStat.isDirectory() && !sharedStat.isSymbolicLink() && (sharedStat.mode & 0o1000) !== 0
  const dir = sticky ? path.join(shared, String(uid)) : path.join(top, `.Trash-${uid}`)
  const own = os.files.lstatSync(dir, { throwIfNoEntry: false })
  if (own && (own.isSymbolicLink() || !own.isDirectory())) refuse(`${dir} is not a trash folder`)
  return { dir, shownPath: (p) => path.relative(top, p) }
}

function deviceOf(os: TrashOs, at: HostPath): bigint {
  let here = at
  for (;;) {
    const s: OsStats | undefined = os.files.statSync(here, { throwIfNoEntry: false })
    if (s) return s.dev
    const up = os.paths.path.dirname(here)
    if (up === here) return -1n
    here = up
  }
}

function topOf(os: TrashOs, full: HostPath, dev: bigint): HostPath {
  let top = os.paths.path.dirname(full)
  for (;;) {
    const up = os.paths.path.dirname(top)
    if (up === top || os.files.statSync(up).dev !== dev) return top
    top = up
  }
}

function reserveInfo(os: TrashOs, dir: HostPath, base: string, shown: string): { name: string; info: HostPath } {
  const { path } = os.paths
  for (let n = 1; n < 1000; n++) {
    const name = n === 1 ? base : `${base}.${n}`
    const info = path.join(dir, 'info', `${name}.trashinfo`)
    if (os.files.lstatSync(path.join(dir, 'files', name), { throwIfNoEntry: false })) continue
    try {
      os.files.writeFileSync(info, trashInfo(shown, os.clock.now()), { flag: 'wx', mode: 0o600 })
      return { name, info }
    } catch (e) {
      if (errnoCode(e) !== 'EEXIST') refuse(`its trash record could not be written in ${dir} (${String(e)})`)
    }
  }
  return refuse(`no free name in ${dir}`)
}

export function trashInfo(shown: string, nowMs: number): string {
  const d = new Date(nowMs)
  const two = (n: number) => String(n).padStart(2, '0')
  const date = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`
  const encoded = shown.split('/').map(encodeURIComponent).join('/')
  return `[Trash Info]\nPath=${encoded}\nDeletionDate=${date}\n`
}
