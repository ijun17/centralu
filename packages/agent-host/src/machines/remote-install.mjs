import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, win32 } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const WORD = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/

class Refusal extends Error {
  constructor(code, detail = '') {
    super(`${code} ${detail}`.trim())
    this.code = code
    this.detail = detail
  }
}

export function remoteLayout(dataDir) {
  const root = join(dataDir, 'remote')
  return {
    root,
    current: join(root, 'current'),
    previous: join(root, 'previous'),
    versions: join(root, 'versions'),
    node: join(root, 'node'),
    bin: join(root, 'bin'),
    lock: join(root, 'install.lock'),
  }
}

export function readPointer(file) {
  try {
    const m = /^\s*(\S+)[ \t]+(\S+)\s*$/.exec(readFileSync(file, 'utf8'))
    return m && WORD.test(m[1]) && WORD.test(m[2]) ? { version: m[1], node: m[2] } : null
  } catch {
    return null
  }
}

export function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`
  writeFileSync(tmp, text)
  renameSync(tmp, file)
}

export function switchTo(l, next) {
  const cur = readPointer(l.current)
  if (cur && cur.version === next.version && cur.node === next.node) return { current: next, previous: readPointer(l.previous) }
  if (cur) writeAtomic(l.previous, `${cur.version} ${cur.node}\n`)
  writeAtomic(l.current, `${next.version} ${next.node}\n`)
  return { current: next, previous: cur ?? readPointer(l.previous) }
}

const LOCK_YOUNG_MS = 60_000

export function lock(l) {
  const token = `${process.pid}-${randomBytes(8).toString('hex')}`
  for (let i = 0; i < 3; i++) {
    try {
      mkdirSync(l.lock)
      writeFileSync(join(l.lock, 'pid'), String(process.pid))
      writeFileSync(join(l.lock, 'token'), token)
      return () => {
        if (readFileSafe(join(l.lock, 'token')) === token) rmSync(l.lock, { recursive: true, force: true })
      }
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
    }
    const held = readFileSafe(join(l.lock, 'pid'))
    if (!lockIsStale(l.lock, held)) throw new Refusal('busy', held.trim())
    const aside = `${l.lock}.${token}.stale`
    try {
      renameSync(l.lock, aside)
    } catch {
      continue
    }
    const moved = readFileSafe(join(aside, 'pid'))
    if (moved !== held) {
      try {
        renameSync(aside, l.lock)
      } catch {}
      throw new Refusal('busy', moved.trim())
    }
    rmSync(aside, { recursive: true, force: true })
  }
  throw new Refusal('busy')
}

function lockIsStale(dir, pidText) {
  const pid = Number(pidText.trim())
  if (pidText.trim() && pid > 0) return !alive(pid)
  try {
    return Date.now() - statSync(dir).mtimeMs > LOCK_YOUNG_MS
  } catch {
    return true
  }
}

function readFileSafe(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}

export function tarProgram(platform = process.platform, env = process.env) {
  if (platform !== 'win32') return 'tar'
  const root = /^[A-Za-z]:[\\/]/.test(env.SystemRoot ?? '') ? env.SystemRoot : 'C:\\Windows'
  return win32.join(root, 'System32', 'tar.exe')
}

export async function fetchChecked(pkg) {
  let res
  try {
    res = await fetch(pkg.tarball, { signal: AbortSignal.timeout(300_000) })
  } catch (err) {
    throw new Refusal('download', `${pkg.name}: ${err.cause?.message ?? err.message}`)
  }
  if (!res.ok) throw new Refusal('download', `${pkg.name}: HTTP ${res.status}`)
  const bytes = Buffer.from(await res.arrayBuffer())
  const have = `sha512-${createHash('sha512').update(bytes).digest('base64')}`
  if (have !== pkg.integrity) throw new Refusal('integrity', pkg.name)
  return bytes
}

function hostParts(platform, packages) {
  const hostOnly = `@centralu/host-${platform}`
  if (packages.some((pkg) => pkg.name === hostOnly)) return { pkg: hostOnly, host: join('host', 'main.mjs'), drop: [] }
  const pkg = `@centralu/${platform}`
  if (platform === 'win32-x64') return { pkg, host: join('Centralu', 'resources', 'host', 'main.mjs'), drop: [join('Centralu', 'centralu.exe')] }
  return { pkg, host: join('host', 'main.mjs'), drop: ['Centralu.AppImage'] }
}

function sameInstall(dir, p) {
  try {
    const was = JSON.parse(readFileSync(join(dir, 'install.json'), 'utf8'))
    return was.version === p.version && p.packages.every((pkg) => was.packages?.some((w) => w.name === pkg.name && w.integrity === pkg.integrity))
  } catch {
    return false
  }
}

export function placeVersion(l, partial, dir) {
  const aside = existsSync(dir) ? join(l.root, `.replaced-${basename(dir)}-${process.pid}-${randomBytes(4).toString('hex')}`) : null
  if (aside) renameSync(dir, aside)
  try {
    renameSync(partial, dir)
  } catch (err) {
    if (aside) renameSync(aside, dir)
    throw err
  }
  if (aside) {
    try {
      rmSync(aside, { recursive: true, force: true })
    } catch {}
  }
}

export async function install(p, { dataDir = process.env.CC_DATA_DIR || join(homedir(), '.centralu'), platform = process.platform } = {}) {
  if (!WORD.test(p.version) || !WORD.test(p.node)) throw new Refusal('params', 'version')
  const l = remoteLayout(dataDir)
  mkdirSync(l.root, { recursive: true })
  const unlock = lock(l)
  try {
    const dir = join(l.versions, p.version)
    const parts = hostParts(p.platform, p.packages)
    if (!sameInstall(dir, p)) {
      const partial = join(l.root, `.partial-${p.version}-${process.pid}`)
      rmSync(partial, { recursive: true, force: true })
      try {
        for (const pkg of p.packages) {
          const bytes = await fetchChecked(pkg)
          const dest = join(partial, 'node_modules', ...pkg.name.split('/'))
          mkdirSync(dest, { recursive: true })
          const r = spawnSync(tarProgram(), ['-xzf', '-', '--strip-components', '1'], { cwd: dest, input: bytes, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
          if (r.status !== 0) throw new Refusal('unpack', `${pkg.name}: ${(r.stderr || r.error?.message || '').trim().split('\n').at(-1)}`)
        }
        const pkgDir = join(partial, 'node_modules', ...parts.pkg.split('/'))
        if (!existsSync(join(pkgDir, parts.host))) throw new Refusal('no_host', p.platform)
        for (const d of parts.drop) rmSync(join(pkgDir, d), { force: true })
        writeFileSync(
          join(partial, 'install.json'),
          JSON.stringify({ version: p.version, node: p.node, platform: p.platform, packages: p.packages.map(({ name, integrity }) => ({ name, integrity })), installedAt: new Date().toISOString(), by: p.hub ?? null }, null, 2) + '\n',
        )
        mkdirSync(l.versions, { recursive: true })
        placeVersion(l, partial, dir)
      } finally {
        rmSync(partial, { recursive: true, force: true })
      }
    }
    if (p.activate === false) {
      return { installed: { version: p.version, node: p.node }, current: readPointer(l.current), previous: readPointer(l.previous), removed: [], left: [] }
    }
    const launcher = await ensureManagedLauncher(l, dir, p.version, platform)
    return { ...switchTo(l, { version: p.version, node: p.node }), removed: [], left: [], launcher }
  } finally {
    unlock()
  }
}

function launcherPath(l, platform) {
  return join(l.bin, platform === 'win32' ? 'centralu.cmd' : 'centralu')
}

async function ensureManagedLauncher(l, dir, version, platform) {
  const launcher = launcherPath(l, platform)
  if (!existsSync(launcher)) {
    const serve = await import(pathToFileURL(join(dir, 'node_modules', 'centralu', 'bin', 'serve.mjs')).href)
    if (typeof serve.managedLauncherScript !== 'function') throw new Refusal('no_launcher', version)
    mkdirSync(l.bin, { recursive: true })
    writeAtomic(launcher, serve.managedLauncherScript(platform))
    if (platform !== 'win32') chmodSync(launcher, 0o755)
  }
  return launcher
}

function atLeast(a, b) {
  const n = (v) => String(v).replace(/^v/, '').split(/[-+]/)[0].split('.').map((x) => Number(x) || 0)
  const [x, y] = [n(a), n(b)]
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  return true
}

const DEV_BASE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*$/
const PLACEHOLDER = /^0\.0\.0-dev(?:\.|$)/

function devBase(repo, shim) {
  const r = spawnSync('git', ['-C', repo, 'describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*'], { cwd: repo, encoding: 'utf8', windowsHide: true })
  const tag = r.status === 0 ? String(r.stdout).trim().replace(/^v/, '') : ''
  if (tag) return tag
  const own = String(shim.version ?? '')
  return PLACEHOLDER.test(own) ? '' : own
}

function git(repo, args) {
  const r = spawnSync('git', ['-C', repo, ...args], { cwd: repo, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
  if (r.error) throw new Refusal('dev_git', r.error.message)
  if (r.status !== 0) throw new Refusal('dev_git', (r.stderr || '').trim().split('\n').at(-1) || `exit ${r.status}`)
  return r.stdout
}

function lastSaid(...texts) {
  for (const t of texts) {
    const line = String(t ?? '').trim().split(/\r?\n/).filter((l) => l.trim()).at(-1)
    if (line) return line.trim()
  }
  return ''
}

export function devBuild(p, { dataDir = process.env.CC_DATA_DIR || join(homedir(), '.centralu'), platform = process.platform, arch = process.arch } = {}) {
  if (typeof p.repo !== 'string' || !isAbsolute(p.repo)) throw new Refusal('dev_repo', String(p.repo ?? ''))
  if (typeof p.commit !== 'string' || !/^[0-9a-f]{40}$/.test(p.commit)) throw new Refusal('params', 'commit')
  const l = remoteLayout(dataDir)
  mkdirSync(l.root, { recursive: true })
  const unlock = lock(l)
  try {
    const current = readPointer(l.current)
    if (!current) throw new Refusal('dev_unmanaged')
    const repo = p.repo
    const bundler = join(repo, 'packages', 'agent-host', 'scripts', 'bundle.mjs')
    if (!existsSync(bundler)) throw new Refusal('dev_repo', repo)
    const head = git(repo, ['rev-parse', 'HEAD']).trim()
    if (head !== p.commit) throw new Refusal('dev_commit', `${head} ${p.commit}`)
    const changes = git(repo, ['status', '--porcelain']).split('\n').filter((line) => line.trim()).length
    if (changes > 0 && !p.allowDirty) throw new Refusal('dev_dirty', String(changes))
    const shim = JSON.parse(readFileSync(join(repo, 'packaging', 'npm', 'centralu', 'package.json'), 'utf8'))
    const base = devBase(repo, shim)
    if (!DEV_BASE.test(base) || base.includes('.local.') || PLACEHOLDER.test(base)) throw new Refusal('dev_base', base)
    const protocol = Number(/export const PROTOCOL_VERSION = (\d+)/.exec(readFileSync(join(repo, 'packages', 'protocol', 'src', 'envelope.ts'), 'utf8'))?.[1])
    if (protocol !== p.protocol) throw new Refusal('dev_protocol', `${protocol} ${p.protocol}`)
    const floor = /(\d+\.\d+\.\d+)/.exec(String(shim.engines?.node ?? ''))?.[1]
    if (floor && !atLeast(process.versions.node, floor)) throw new Refusal('dev_node', `${process.versions.node} ${floor}`)
    try {
      createRequire(join(repo, 'packages', 'agent-host', 'package.json')).resolve('esbuild')
    } catch {
      throw new Refusal('dev_deps', repo)
    }
    const local = new RegExp(`^${base.replace(/[.+-]/g, '\\$&')}\\.local\\.([1-9]\\d*)$`)
    let names = []
    try {
      names = readdirSync(l.versions)
    } catch {}
    const taken = [...names, current.version, readPointer(l.previous)?.version ?? ''].map((n) => Number(local.exec(n)?.[1] ?? 0))
    const version = `${base}.local.${Math.max(0, ...taken) + 1}`
    if (!WORD.test(version)) throw new Refusal('dev_base', version)
    const target = `${platform}-${arch}`
    const partial = join(l.root, `.partial-${version}-${process.pid}`)
    rmSync(partial, { recursive: true, force: true })
    try {
      const hostPkg = join(partial, 'node_modules', '@centralu', `host-${target}`)
      const r = spawnSync(process.execPath, [bundler], {
        cwd: repo,
        env: { ...process.env, CC_BUNDLE_OUT: join(hostPkg, 'host') },
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: 64 * 1024 * 1024,
        timeout: 20 * 60_000,
      })
      writeFileSync(join(l.root, 'dev-build.log'), `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? `\n${r.error.message}\n` : ''}`)
      if (r.status !== 0 || !existsSync(join(hostPkg, 'host', 'main.mjs'))) throw new Refusal('dev_build', lastSaid(r.stderr, r.error?.message, r.stdout) || `exit ${r.status}`)
      writeFileSync(join(hostPkg, 'package.json'), JSON.stringify({ name: `@centralu/host-${target}`, version, files: ['host'] }, null, 2) + '\n')
      const shimDir = join(partial, 'node_modules', 'centralu')
      cpSync(join(repo, 'packaging', 'npm', 'centralu', 'bin'), join(shimDir, 'bin'), { recursive: true })
      const { optionalDependencies: _platforms, ...stamped } = shim
      writeFileSync(join(shimDir, 'package.json'), JSON.stringify({ ...stamped, version }, null, 2) + '\n')
      const source = { kind: 'dev', commit: p.commit, dirty: changes > 0 }
      writeFileSync(
        join(partial, 'install.json'),
        JSON.stringify({ version, node: current.node, platform: target, packages: [], installedAt: new Date().toISOString(), by: p.hub ?? null, source }, null, 2) + '\n',
      )
      mkdirSync(l.versions, { recursive: true })
      placeVersion(l, partial, join(l.versions, version))
      return { installed: { version, node: current.node, source }, current, previous: readPointer(l.previous), removed: [], left: [] }
    } finally {
      rmSync(partial, { recursive: true, force: true })
    }
  } finally {
    unlock()
  }
}

async function main() {
  try {
    const p = JSON.parse(Buffer.from(process.argv[2] ?? '', 'base64').toString('utf8'))
    const r = p.action === 'dev' ? devBuild(p) : await install(p)
    process.stdout.write(`CENTRALU-INSTALL done ${JSON.stringify(r)}\n`)
  } catch (err) {
    const code = err instanceof Refusal ? err.code : 'error'
    const detail = err instanceof Refusal ? err.detail : err.message
    process.stdout.write(`CENTRALU-INSTALL fail ${code} ${String(detail).replace(/\s+/g, ' ')}\n`)
    process.exitCode = 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main()
