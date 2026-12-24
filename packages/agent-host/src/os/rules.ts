import { posix, win32 } from 'node:path'
import type { PlatformPath } from 'node:path'
import { windowsShortens } from '@cc/protocol'

export type OsFamily = 'windows' | 'posix'

export function pathRules(family: OsFamily): PlatformPath {
  return family === 'windows' ? win32 : posix
}

const isDots = (name: string) => name === '.' || name === '..'

export function startFolderRefusal(cwd: string, family: OsFamily, realpath: (path: string) => string): string | null {
  if (family !== 'windows') return null
  let real = cwd
  try {
    real = realpath(cwd)
  } catch {}
  const names = [cwd, real].flatMap((path) => path.slice(win32.parse(path).root.length).split(/[\\/]/))
  const shortened = names.find((name) => !isDots(name) && windowsShortens(name))
  if (shortened === undefined) return null
  return `Windows ignores the dot or space at the end of "${shortened}" and could start this in another folder. Rename the folder in Git Bash or WSL, then add the project again.`
}

export type OsTraits = {
  readonly foldsPathCase: boolean
  readonly hasProcessGroups: boolean
  readonly locksRunningPrograms: boolean
  readonly locksWatchedFolders: boolean
  readonly cpKeepsLinks: boolean
  readonly clonesFiles: boolean
  readonly measuresWithDu: boolean
  readonly hasPs: boolean
  readonly modesGuardFiles: boolean
  readonly hasWindowsFileNames: boolean
}

const TRAITS: Record<OsFamily, OsTraits> = {
  windows: {
    foldsPathCase: true,
    hasProcessGroups: false,
    locksRunningPrograms: true,
    locksWatchedFolders: true,
    cpKeepsLinks: false,
    clonesFiles: false,
    measuresWithDu: false,
    hasPs: false,
    modesGuardFiles: false,
    hasWindowsFileNames: true,
  },
  posix: {
    foldsPathCase: false,
    hasProcessGroups: true,
    locksRunningPrograms: false,
    locksWatchedFolders: false,
    cpKeepsLinks: true,
    clonesFiles: false,
    measuresWithDu: true,
    hasPs: true,
    modesGuardFiles: true,
    hasWindowsFileNames: false,
  },
}

export function traitsOf(family: OsFamily): OsTraits {
  return TRAITS[family]
}

const NTFS_KEEPS_CASE: ReadonlyArray<readonly [number, number]> = [
  [0xb5, 0xb5],
  [0x131, 0x131],
  [0x17f, 0x17f],
  [0x19b, 0x19b],
  [0x1c5, 0x1c5],
  [0x1c8, 0x1c8],
  [0x1cb, 0x1cb],
  [0x1f2, 0x1f2],
  [0x23f, 0x240],
  [0x252, 0x252],
  [0x25c, 0x25c],
  [0x261, 0x261],
  [0x264, 0x266],
  [0x26a, 0x26a],
  [0x26c, 0x26c],
  [0x282, 0x282],
  [0x287, 0x287],
  [0x29d, 0x29e],
  [0x345, 0x345],
  [0x3c2, 0x3c2],
  [0x3d0, 0x3d1],
  [0x3d5, 0x3d6],
  [0x3f0, 0x3f1],
  [0x3f3, 0x3f3],
  [0x3f5, 0x3f5],
  [0x525, 0x52f],
  [0x10d0, 0x10ff],
  [0x13f8, 0x13fd],
  [0x1c80, 0x1c8a],
  [0x1d8e, 0x1d8e],
  [0x1e9b, 0x1e9b],
  [0x1fbe, 0x1fbe],
  [0x2c5f, 0x2c5f],
  [0x2cec, 0x2cf3],
  [0x2d27, 0x2d2d],
  [0xa661, 0xa661],
  [0xa699, 0xa69b],
  [0xa791, 0xa7f6],
  [0xab53, 0xab53],
  [0xab70, 0xabbf],
]

const keepsCase = (code: number) => NTFS_KEEPS_CASE.some(([lo, hi]) => code >= lo && code <= hi)

export function foldCase(name: string, family: OsFamily): string {
  if (!traitsOf(family).foldsPathCase) return name
  let out = ''
  for (const c of name) {
    const code = c.codePointAt(0) ?? 0
    const upper = code > 0xffff || keepsCase(code) ? c : c.toUpperCase()
    out += upper.length === c.length ? upper : c
  }
  return out
}

export function pathRulesFrom(family: OsFamily, cwd: () => string): PlatformPath {
  const p = pathRules(family)
  const resolve = (...segments: string[]) => p.resolve(cwd(), ...segments)
  const rules: PlatformPath = {
    ...p,
    resolve,
    relative: (from, to) => p.relative(resolve(from), resolve(to)),
    toNamespacedPath: (path) =>
      family === 'windows' && path !== '' ? p.toNamespacedPath(resolve(path)) : path,
  }
  return Object.assign(rules, { [family === 'windows' ? 'win32' : 'posix']: rules })
}

function withoutVerbatimPrefix(full: string): string {
  const prefix = /^\\\\\?\\/.exec(full)
  if (!prefix) return full
  const unc = /^\\\\\?\\UNC\\/i.exec(full)
  if (unc) return /\\[^\\]/.test(full.slice(unc[0].length)) ? win32.resolve(`\\\\${full.slice(unc[0].length)}`) : full
  const plain = full.slice(prefix[0].length)
  return /^[A-Za-z]:(\\|$)/.test(plain) ? win32.resolve(plain.length === 2 ? `${plain}\\` : plain) : full
}

export function pathKey(path: string, family: OsFamily, cwd?: string): string {
  const p = pathRules(family)
  let full = cwd === undefined ? p.resolve(path) : p.resolve(cwd, path)
  if (family === 'windows') full = withoutVerbatimPrefix(full)
  const root = p.parse(full).root
  while (full.length > root.length && (full.endsWith(p.sep) || full.endsWith('/'))) full = full.slice(0, -1)
  return foldCase(full, family)
}

export function samePath(a: string, b: string, family: OsFamily, cwd?: string): boolean {
  return pathKey(a, family, cwd) === pathKey(b, family, cwd)
}

export function isInside(root: string, candidate: string, family: OsFamily, cwd?: string): boolean {
  const sep = pathRules(family).sep
  const r = pathKey(root, family, cwd)
  const c = pathKey(candidate, family, cwd)
  return c === r || c.startsWith(r.endsWith(sep) ? r : r + sep)
}

export function expandHome(path: string, home: string, family: OsFamily): string | null {
  if (path === '~') return home
  return (family === 'windows' ? /^~[\\/]/ : /^~\//).test(path) ? pathRules(family).join(home, path.slice(2)) : null
}

export function tildePath(path: string, home: string, family: OsFamily): string {
  const p = pathRules(family)
  return home !== '' && p.isAbsolute(path) && isInside(home, path, family) ? p.join('~', p.relative(home, path)) : path
}

export function retarget(
  target: string,
  links: { from: string; to: string },
  family: OsFamily,
): string | null {
  if (!isInside(links.from, target, family)) return null
  const p = pathRules(family)
  const plain = (path: string) => (family === 'windows' ? withoutVerbatimPrefix(p.resolve(path)) : path)
  const rest = p.relative(plain(links.from), plain(target))
  return rest === '' ? p.resolve(links.to) : p.join(links.to, rest)
}

type Env = Readonly<Record<string, string | undefined>>

export function envValue(env: Env, name: string, family: OsFamily): string | undefined {
  if (env[name] !== undefined || family !== 'windows') return env[name]
  const folded = foldCase(name, family)
  const key = Object.keys(env).find((k) => foldCase(k, family) === folded)
  return key === undefined ? undefined : env[key]
}

const WINDOWS_SIGNAL_NAMES: readonly string[] = [
  'SIGHUP',
  'SIGINT',
  'SIGQUIT',
  'SIGILL',
  'SIGABRT',
  'SIGFPE',
  'SIGKILL',
  'SIGSEGV',
  'SIGTERM',
  'SIGBREAK',
  'SIGWINCH',
]
const WINDOWS_ENDING = new Set<string>(['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGQUIT'])
const LINUX_SIGNALS = new Set<string>([
  'SIGHUP',
  'SIGINT',
  'SIGQUIT',
  'SIGILL',
  'SIGTRAP',
  'SIGABRT',
  'SIGIOT',
  'SIGBUS',
  'SIGFPE',
  'SIGKILL',
  'SIGUSR1',
  'SIGSEGV',
  'SIGUSR2',
  'SIGPIPE',
  'SIGALRM',
  'SIGTERM',
  'SIGCHLD',
  'SIGSTKFLT',
  'SIGCONT',
  'SIGSTOP',
  'SIGTSTP',
  'SIGTTIN',
  'SIGTTOU',
  'SIGURG',
  'SIGXCPU',
  'SIGXFSZ',
  'SIGVTALRM',
  'SIGPROF',
  'SIGWINCH',
  'SIGIO',
  'SIGPOLL',
  'SIGPWR',
  'SIGSYS',
])
export const IGNORED_BY_DEFAULT: ReadonlySet<string> = new Set(['SIGCHLD', 'SIGCONT', 'SIGURG', 'SIGWINCH'])

export function signalRefusal(signal: string, family: OsFamily): 'ERR_UNKNOWN_SIGNAL' | 'ENOSYS' | null {
  if (family === 'windows') {
    if (!WINDOWS_SIGNAL_NAMES.includes(signal)) return 'ERR_UNKNOWN_SIGNAL'
    return WINDOWS_ENDING.has(signal) ? null : 'ENOSYS'
  }
  return LINUX_SIGNALS.has(signal) ? null : 'ERR_UNKNOWN_SIGNAL'
}

export function signalError(signal: string, code: 'ERR_UNKNOWN_SIGNAL' | 'ENOSYS'): Error & { code: string } {
  if (code === 'ERR_UNKNOWN_SIGNAL')
    return Object.assign(new TypeError(`Unknown signal: ${signal}`), { code })
  return Object.assign(new Error('kill ENOSYS'), { code, errno: -4054, syscall: 'kill' })
}

export type TimePrecision = 'microsecond' | 'nanosecond'

export function timePrecision(family: OsFamily, uv: string = process.versions.uv): TimePrecision {
  if (family === 'windows') return 'microsecond'
  const [major = 0, minor = 0] = uv.split('.').map(Number)
  return major > 1 || (major === 1 && minor >= 52) ? 'nanosecond' : 'microsecond'
}

export function rmSyncImplementation(nodeVersion: string = process.versions.node): 'js' | 'native' {
  return Number(nodeVersion.split('.')[0]) >= 23 ? 'native' : 'js'
}

export function storedTimeNs(
  time: number | Date,
  family: OsFamily,
  precision: TimePrecision = timePrecision(family),
): bigint {
  const seconds = time instanceof Date ? time.getTime() / 1000 : time
  if (family === 'windows') return BigInt(Math.trunc(seconds * 1e6)) * 1000n
  const whole = Math.trunc(seconds)
  let ns = Math.trunc((seconds - whole) * 1e9)
  if (precision === 'microsecond') ns -= ns % 1000
  return BigInt(whole) * 1_000_000_000n + BigInt(ns)
}

export type ListedEntry = { readonly name: string; isDirectory(): boolean; isSymbolicLink(): boolean }

export function listRecursive<E extends ListedEntry>(
  root: string,
  list: (dir: string) => E[],
  join: (...parts: string[]) => string,
): Array<Listed<E>> {
  const walk = recursiveListing<E>(root, join)
  for (let step = walk.next(); ;) {
    if (step.done) return step.value
    step = walk.next(list(step.value))
  }
}

export type Listed<E> = { rel: string; dir: string; entry: E }

export function* recursiveListing<E extends ListedEntry>(
  root: string,
  join: (...parts: string[]) => string,
): Generator<string, Array<Listed<E>>, E[]> {
  const out: Array<Listed<E>> = []
  const queue: Array<{ dir: string; rel: string }> = [{ dir: root, rel: '' }]
  for (let next = queue.shift(); next; next = queue.shift()) {
    const entries: E[] = yield next.dir
    for (const entry of entries) {
      const rel = next.rel === '' ? entry.name : join(next.rel, entry.name)
      out.push({ rel, dir: next.dir, entry })
      if (entry.isDirectory() && !entry.isSymbolicLink()) queue.push({ dir: join(next.dir, entry.name), rel })
    }
  }
  return out
}

const DEFAULT_SYSTEM_ROOT = 'C:\\Windows'

function driveAbsolute(p: string | undefined): p is string {
  return typeof p === 'string' && /^[A-Za-z]:[\\/]/.test(p)
}

export function systemTool(segments: readonly string[], env: Env): string {
  const root = envValue(env, 'SystemRoot', 'windows')
  return win32.join(driveAbsolute(root) ? root : DEFAULT_SYSTEM_ROOT, 'System32', ...segments)
}

export function commandInterpreter(env: Env): string {
  const comSpec = envValue(env, 'ComSpec', 'windows')
  return driveAbsolute(comSpec) ? comSpec : systemTool(['cmd.exe'], env)
}

export function notOnPath(name: string, env: Env, family: OsFamily): string {
  return family === 'windows' ? systemTool(['centralu-not-on-path', `${name}.exe`], env) : posix.join('/centralu-not-on-path', name)
}

export function programFor(
  name: string,
  family: OsFamily,
  find: (name: string, pathExt?: string) => string | null,
  launch: (path: string) => ToolLaunch,
  env: Env,
): { path: string; found: boolean } {
  if (family !== 'windows') return { path: name, found: false }
  let found = find(name)
  if (found && /\.(cmd|bat)$/i.test(found)) {
    const batch = found
    const started = launch(batch)
    found =
      started.args.length === 0 && /\.(exe|com)$/i.test(started.command)
        ? started.command
        : find(name, '.COM;.EXE')
    if (!found) return { path: win32.join(win32.dirname(batch), `${name}.exe`), found: false }
  }
  return found ? { path: found, found: true } : { path: notOnPath(name, env, family), found: false }
}

export const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD'

export function programCandidates(path: string, family: OsFamily): string[] {
  if (family !== 'windows') return [path]
  const withExt = /\.[^\\/.]+$/.test(win32.basename(path))
  return [...(withExt ? [path] : []), `${path}.com`, `${path}.exe`]
}

export function findOnPath(
  name: string,
  env: Env,
  family: OsFamily,
  exists: (path: string) => boolean,
  { windowsDrives = null }: { windowsDrives?: string | null } = {},
): string | null {
  if (family === 'windows') {
    const exts = /\.[^\\/.]+$/.test(name)
      ? ['']
      : (envValue(env, 'PATHEXT', family) || DEFAULT_PATHEXT)
          .split(';')
          .filter(Boolean)
          .map((e) => e.toLowerCase())
    for (const entry of (envValue(env, 'PATH', family) ?? '').split(';')) {
      const dir = entry.replaceAll('"', '')
      if (!dir || !win32.isAbsolute(dir)) continue
      for (const ext of exts) {
        const candidate = win32.join(dir, name + ext)
        if (exists(candidate)) return candidate
      }
    }
    return null
  }
  const skipped = name.toLowerCase().endsWith('.exe') ? null : windowsDrives
  const onDrive = (dir: string) => skipped !== null && dir.startsWith(skipped) && /^[a-z]\//i.test(dir.slice(skipped.length))
  for (const dir of (env.PATH ?? '').split(posix.delimiter)) {
    if (!dir || onDrive(posix.join(dir, '/'))) continue
    const candidate = posix.join(dir, name)
    if (exists(candidate)) return candidate
  }
  return null
}

export function wslDrives(osRelease: string | null, wslConf: string | null): string | null {
  if (!osRelease || !/microsoft/i.test(osRelease)) return null
  const sections = (wslConf ?? '').matchAll(/^\s*\[automount\]\s*(?:#.*)?$([\s\S]*?)(?=^\s*\[|(?![\s\S]))/gim)
  const roots = [...sections].flatMap(([, body]) => [...(body ?? '').matchAll(/^\s*root\s*=\s*(?:"([^"]*)"|'([^']*)'|([^#\s]+))/gim)])
  const last = roots.at(-1)
  const root = last && (last[1] ?? last[2] ?? last[3])
  return posix.join(root && posix.isAbsolute(root) ? root : '/mnt/', '/')
}

export type ToolLaunch = { command: string; args: string[] }

export type LaunchDeps = {
  family: OsFamily
  read: (path: string) => string
  exists: (path: string) => boolean
  node: string
  runJs?: (script: string) => string | null
}

const MAX_SHIM_DEPTH = 3

export function launchFor(path: string, deps: LaunchDeps, depth = 0): ToolLaunch {
  const plain = { command: path, args: [] }
  if (deps.family !== 'windows' || !/\.(cmd|bat)$/i.test(path)) return plain
  let text: string
  try {
    text = deps.read(path)
  } catch {
    return plain
  }
  const dir = win32.dirname(path)
  const relative = shimTarget(text)
  const target = relative ? win32.resolve(dir, relative) : nodeShimEntry(text, dir, deps)
  if (!target || !deps.exists(target)) return plain
  if (/\.(c|m)?js$/i.test(target)) return { command: deps.node, args: [target] }
  if (/\.exe$/i.test(target)) return { command: target, args: [] }
  if (/\.(cmd|bat)$/i.test(target) && depth + 1 < MAX_SHIM_DEPTH) {
    const inner = launchFor(target, deps, depth + 1)
    if (inner.command !== target) return inner
  }
  return plain
}

export function shimTarget(text: string): string | null {
  for (const m of text.matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+)"/gi)) {
    const rel = (m[1] ?? '').trim()
    if (!rel || /(^|\\)node\.exe$/i.test(rel)) continue
    return rel
  }
  return null
}

export function nodeShimEntry(
  text: string,
  dir: string,
  deps: Pick<LaunchDeps, 'exists' | 'runJs'>,
): string | null {
  const started = /^\s*"%NODE_EXE%"\s+"%(\w+)%"\s+%\*\s*$/m.exec(text)?.[1]
  if (!started) return null
  const set = (name: string) =>
    new RegExp(`^\\s*SET\\s+"${name}=%~dp0\\\\?([^"%]+)"`, 'im').exec(text)?.[1]?.trim() ?? null
  const relative = set(started)
  if (!relative) return null
  const base = win32.resolve(dir, relative)
  const prefixJs = set('NPM_PREFIX_JS')
  if (!prefixJs || !deps.runJs) return base
  const prefix = deps.runJs(win32.resolve(dir, prefixJs))?.trim().split(/\r?\n/).pop()?.trim()
  if (!prefix || !win32.isAbsolute(prefix)) return base
  const global = win32.join(prefix, 'node_modules', 'npm', 'bin', win32.basename(base))
  return deps.exists(global) ? global : base
}

export function resolveCommand(command: string, env: Env, deps: LaunchDeps, cwd?: string): ToolLaunch {
  if (deps.family !== 'windows') return { command, args: [] }
  if (/[\\/]/.test(command)) {
    const path = cwd === undefined ? command : win32.resolve(cwd, command)
    return launchFor(withPathExt(path, env, deps) ?? path, deps)
  }
  const found = findOnPath(command, env, 'windows', deps.exists)
  return found ? launchFor(found, deps) : { command, args: [] }
}

function withPathExt(path: string, env: Env, deps: Pick<LaunchDeps, 'exists'>): string | null {
  if (/\.[^\\/.]+$/.test(win32.basename(path))) return null
  const pathExt = envValue(env, 'PATHEXT', 'windows') || DEFAULT_PATHEXT
  for (const ext of pathExt.split(';').filter(Boolean)) {
    const candidate = path + ext.toLowerCase()
    if (deps.exists(candidate)) return candidate
  }
  return null
}

export function fileUrlToPath(url: string | URL, family: OsFamily): string {
  const u = typeof url === 'string' ? new URL(url) : url
  if (u.protocol !== 'file:')
    throw Object.assign(new TypeError('The URL must be of scheme file'), { code: 'ERR_INVALID_URL_SCHEME' })
  const host = u.hostname === 'localhost' ? '' : u.hostname
  if (/%2f/i.test(u.pathname) || (family === 'windows' && /%5c/i.test(u.pathname))) {
    throw Object.assign(new TypeError('File URL path must not include encoded \\ or / characters'), {
      code: 'ERR_INVALID_FILE_URL_PATH',
    })
  }
  const pathname = decodeURIComponent(u.pathname)
  if (family !== 'windows') {
    if (host !== '')
      throw Object.assign(new TypeError(`File URL host must be "localhost" or empty on ${family}`), {
        code: 'ERR_INVALID_FILE_URL_HOST',
      })
    return pathname
  }
  const backslashed = pathname.replaceAll('/', '\\')
  if (host !== '') return `\\\\${u.hostname}${backslashed}`
  const letter = (backslashed.codePointAt(1) ?? 0) | 0x20
  if (!(letter >= 0x61 && letter <= 0x7a) || backslashed[2] !== ':') {
    throw Object.assign(new TypeError('File URL path must be absolute'), {
      code: 'ERR_INVALID_FILE_URL_PATH',
    })
  }
  return backslashed.slice(1)
}

export function pathToFileUrl(path: string, family: OsFamily): URL {
  const p = pathRules(family)
  if (family === 'windows' && path.startsWith('\\\\?\\UNC\\'))
    return pathToFileUrl(`\\\\${path.slice('\\\\?\\UNC\\'.length)}`, family)
  if (family === 'windows' && path.startsWith('\\\\')) {
    const [host = '', ...rest] = path.slice(2).split(/[\\/]/)
    const url = new URL('file://')
    url.hostname = host
    url.pathname = rest.map(encodePathSegment).join(URL_SEP)
    return url
  }
  let resolved = p.resolve(path)
  if ((path.endsWith(p.sep) || path.endsWith('/')) && !resolved.endsWith(p.sep)) resolved += p.sep
  const segments = (family === 'windows' ? resolved.replaceAll(win32.sep, URL_SEP) : resolved).split(URL_SEP)
  const encoded = segments.map(encodePathSegment).join(URL_SEP)
  return new URL(`file://${family === 'windows' ? '/' : ''}${encoded}`)
}

const URL_SEP = posix.sep

function encodePathSegment(segment: string): string {
  return segment.replace(
    /[%\\\n\r\t#?]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
  )
}
