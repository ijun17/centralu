import { execFile, execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import type { RemoteRuntime } from '../machines/machines.test-helpers.js'

export type FakeFile = string | { text: string; mode: number }
export type FakePackage = { name: string; version: string; files: Record<string, FakeFile>; protocolVersion?: number }

function tarFolder(top: string, files: Record<string, FakeFile>): string {
  const dir = mkdtempSync(join(tmpdir(), 'cc-fake-tar-'))
  for (const [path, f] of Object.entries(files)) {
    const file = join(dir, top, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, typeof f === 'string' ? f : f.text)
    if (typeof f !== 'string') chmodSync(file, f.mode)
  }
  return dir
}

const TAR_ARGS = (top: string) => ['-czf', 'out.tgz', top]

export function tarGz(top: string, files: Record<string, FakeFile>): Buffer {
  const dir = tarFolder(top, files)
  try {
    execFileSync('tar', TAR_ARGS(top), { cwd: dir })
    return readFileSync(join(dir, 'out.tgz'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function tarGzAsync(top: string, files: Record<string, FakeFile>): Promise<Buffer> {
  const dir = tarFolder(top, files)
  try {
    await promisify(execFile)('tar', TAR_ARGS(top), { cwd: dir })
    return readFileSync(join(dir, 'out.tgz'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export const sha512 = (b: Buffer) => `sha512-${createHash('sha512').update(b).digest('base64')}`
export const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex')

export function linuxRemote(
  root: string,
  nodeVersion: string,
  archiveFiles: Record<string, FakeFile> = {},
): {
  ssh: string
  env: (over?: Record<string, string>, before?: string[]) => Record<string, string>
  archive: NodeArchive
  runtime: RemoteRuntime
} {
  const bin = join(root, 'bin')
  mkdirSync(bin, { recursive: true })
  const script = (path: string, text: string) => {
    writeFileSync(path, text)
    chmodSync(path, 0o755)
  }
  script(join(bin, 'uname'), '#!/bin/sh\ncase "$1" in -s) echo Linux ;; -m) echo x86_64 ;; *) /usr/bin/uname "$@" ;; esac\n')
  script(join(bin, 'getconf'), '#!/bin/sh\necho "glibc ${FAKE_GLIBC:-2.39}"\n')
  const ssh = join(root, 'ssh')
  script(ssh, `#!${process.execPath}\nconst r = require('node:child_process').spawnSync('/bin/sh', ['-c', process.argv.at(-1)], { stdio: 'inherit', cwd: process.env.HOME })\nprocess.exit(r.status ?? 1)\n`)
  const file = `node-v${nodeVersion}-linux-x64.tar.gz`
  const bytes = tarGz(`node-v${nodeVersion}-linux-x64`, { 'bin/node': { text: `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, mode: 0o755 }, LICENSE: 'MIT', ...archiveFiles })
  return {
    ssh,
    env: (over = {}, before = []) => ({ HOME: join(root, 'home'), PATH: [bin, ...before, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'), ...over }),
    archive: { version: nodeVersion, file, bytes },
    runtime: pinnedRuntime('linux-x64', nodeVersion, file, sha256(bytes)),
  }
}

export type NodeArchive = { version: string; file: string; bytes: Buffer }

export function pinnedRuntime(platform: string, version: string, file: string, sha: string): RemoteRuntime {
  return { node: { version, archives: { [platform]: { file, sha256: sha } } } }
}

export type FakeRegistry = {
  url: string
  hits: string[]
  swapTarball(id: string, bytes: Buffer): void
  forgeSignature(id: string): void
  addNodeArchive(archive: NodeArchive): void
  close(): Promise<void>
}

export async function fakeRegistry(packages: FakePackage[]): Promise<FakeRegistry> {
  const signer = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const forger = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const keyid = 'SHA256:fake-registry-key'
  const tarballs = new Map<string, Buffer>()
  const served = new Map<string, Buffer>()
  const forged = new Set<string>()
  const files = new Map<string, Buffer>()
  for (const p of packages) {
    const t = await tarGzAsync('package', p.files)
    tarballs.set(`${p.name}@${p.version}`, t)
    served.set(`${p.name}@${p.version}`, t)
  }
  const hits: string[] = []
  let base = ''
  const tarPath = (name: string, version: string) => `/${name}/-/${name.replace(/^@[^/]+\//, '')}-${version}.tgz`
  const server: Server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
    hits.push(path)
    const json = (o: unknown) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(o))
    }
    if (path === '/-/npm/v1/keys') {
      return json({ keys: [{ expires: null, keyid, keytype: 'ecdsa-sha2-nistp256', scheme: 'ecdsa-sha2-nistp256', key: signer.publicKey.export({ format: 'der', type: 'spki' }).toString('base64') }] })
    }
    if (files.has(path)) return res.end(files.get(path))
    for (const p of packages) {
      if (path === `/${p.name}/${p.version}`) {
        const id = `${p.name}@${p.version}`
        const integrity = sha512(tarballs.get(id)!)
        const sig = sign('sha256', Buffer.from(`${p.name}@${p.version}:${integrity}`), forged.has(id) ? forger.privateKey : signer.privateKey).toString('base64')
        return json({ name: p.name, version: p.version, ...(p.protocolVersion !== undefined ? { protocolVersion: p.protocolVersion } : {}), dist: { tarball: `${base}${tarPath(p.name, p.version)}`, integrity, signatures: [{ keyid, sig }] } })
      }
      if (path === tarPath(p.name, p.version)) return res.end(served.get(`${p.name}@${p.version}`))
    }
    res.statusCode = 404
    res.end('not found')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return {
    url: base,
    hits,
    swapTarball: (id, bytes) => void served.set(id, bytes),
    forgeSignature: (id) => void forged.add(id),
    addNodeArchive: ({ version, file, bytes }) => void files.set(`/dist/v${version}/${file}`, bytes),
    close: () => new Promise((r) => server.close(() => r())),
  }
}

export const fakeServe = (version: string, o: { fromPackage?: boolean; installInfo?: string; realServe?: string } = {}) => `import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
${o.installInfo ? `import { installInfo } from ${JSON.stringify(o.installInfo)}` : ''}
${o.realServe ? `import * as real from ${JSON.stringify(o.realServe)}` : 'const real = null'}
const V = ${o.fromPackage ? "JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version" : JSON.stringify(version)}
const d = process.env.CC_DATA_DIR || process.env.HOME + '/.centralu'
const a = process.argv.slice(2).join(' ')
const fileEnv = (() => {
  try {
    return JSON.parse(readFileSync(d + '/fake-env.json', 'utf8'))
  } catch {
    return {}
  }
})()
const F = (k) => process.env[k] ?? fileEnv[k]
const home = process.env.HOME || process.env.USERPROFILE
let gate = null
const hold = async (what) => {
  const once = d + '/held-' + what.replace(/[^\\w]/g, '_')
  if (F('FAKE_HOLD') !== what || existsSync(once)) return
  writeFileSync(once, '')
  writeFileSync(d + '/holding', what)
  while (!existsSync(d + '/release')) await new Promise((r) => setTimeout(r, 50))
  const said = readFileSync(d + '/release', 'utf8')
  rmSync(d + '/release', { force: true })
  rmSync(d + '/holding', { force: true })
  if (said === 'quit') process.exit(3)
}
const log = (s) => appendFileSync(d + '/events', s + '\\n')
const lockPid = () => {
  try {
    const pid = JSON.parse(readFileSync(d + '/host.lock', 'utf8')).pid
    // With the real launcher the lock is read as it reads it, by the pid and the time it started: a freed pid names the next process (#2082)
    if (real) return real.lockHolderIsAlive(d) ? pid : null
    process.kill(pid, 0)
    return pid
  } catch {
    return null
  }
}
if (real && a.startsWith('serve --switch')) {
  const [, mode, arg, seen] = process.argv.slice(2)
  // FAKE_WMI_BLOCKED: nothing can be started outside the session, so the switch runs in it
  const start = F('FAKE_WMI_BLOCKED') ? async () => ({ ok: false, blocked: true, message: 'WMI is blocked here' }) : undefined
  if (mode === '--switch') process.exitCode = await real.runSwitch({ env: process.env, home, raw: arg, cliPath: fileURLToPath(import.meta.url), start })
  else if (mode === '--switch-run') process.exitCode = await real.runSwitchRun({ env: process.env, home, raw: arg, dataDir: seen ?? null })
  else process.exitCode = await real.runSwitchStatus({ env: process.env, home, seen: seen ?? null })
} else if (a === 'serve --stop') {
  await hold('stop')
  const was = existsSync(d + '/running')
  log('stop ' + (was ? readFileSync(d + '/running', 'utf8') : lockPid() ? 'hung' : '-') + (process.env.CENTRALU_STOP_FOR === 'update' ? ' (for update)' : ''))
  rmSync(d + '/running', { force: true })
  if (real && lockPid()) await real.runStop({ env: process.env, home, entry: d + '/no-host.mjs' })
  else console.log(JSON.stringify({ v: 1, stop: F('FAKE_STOP_FAILS') === '1' || (F('FAKE_STOP_FAILS') === '-' && !was) ? { ok: false, wasRunning: true, message: 'the host on 127.0.0.1:4141 is still running' } : { ok: true, wasRunning: was } }))
  await hold('stopped')
} else if ((a === 'serve --detach' || a.startsWith('serve --detach --from ')) && real && F('FAKE_NO_GATE') !== V && (gate = await real.beforeHostStart({ dataDir: d, env: process.env, version: V })) && !gate.go) {
  if (gate.rerun) process.exitCode = await real.rerunAs(d, gate.rerun, process.argv.slice(2), process.env)
  else console.log(JSON.stringify({ v: 1, detach: { ok: false, how: 'setsid', reason: 'switching', by: gate.by, startedAt: gate.startedAt, message: 'switching' } }))
} else if ((a === 'serve --detach' || a.startsWith('serve --detach --from ')) && existsSync(d + '/running')) {
  const now = readFileSync(d + '/running', 'utf8')
  console.log(JSON.stringify({ v: 1, port: 4141, token: 't', version: now, protocolVersion: 1, dataDir: d, hostRunning: true, detach: { ok: true, how: 'setsid', already: true } }))
} else if (a === 'serve --detach' || a.startsWith('serve --detach --from ')) {
  await hold('start ' + V)
  log('start ' + V)
  // FAKE_MIGRATES=<version>: that version migrates the store so only it reads it; any other then refuses it
  if (F('FAKE_MIGRATES') === V) writeFileSync(d + '/store.db', 'needs ' + V)
  const store = existsSync(d + '/store.db') ? readFileSync(d + '/store.db', 'utf8') : ''
  if (lockPid()) {
    appendFileSync(d + '/host.log', 'host ' + V + ': the data folder is in use by another Centralu host (pid ' + lockPid() + ')\\n')
    console.log(JSON.stringify({ v: 1, detach: { ok: false, reason: 'exited', message: 'the host exited before it answered' } }))
  } else if (real && F('FAKE_HANGS') === V) {
    // It listens on a port of its own and writes it to <data>/hung.port, so a test tells it is gone by that: a pid names nothing once the process
    // is, since Windows hands it to the next process that starts (see hungListening)
    const hung = await real.startDetached({ how: process.platform === 'win32' ? 'wmi' : 'setsid', execPath: process.execPath, args: ['-e', "require('net').createServer().listen(0,'127.0.0.1',function(){require('fs').writeFileSync(process.argv[1],String(this.address().port))});setInterval(function(){},1e6)", d + '/hung.port'], env: process.env, cwd: d })
    if (!hung.ok) throw new Error(hung.message)
    // The answer below says the host never answered: it is said once the process has listened, so what a test finds is what it left
    for (let i = 0; i < 400 && !(existsSync(d + '/hung.port') && readFileSync(d + '/hung.port', 'utf8') !== ''); i++) await new Promise((r) => setTimeout(r, 50))
    writeFileSync(d + '/host.lock', JSON.stringify({ pid: hung.pid, started: real.processStartTime(hung.pid), at: Date.now(), by: 'serve' }))
    writeFileSync(d + '/hung', String(hung.pid))
    const free = createServer()
    await new Promise((r) => free.listen(0, '127.0.0.1', r))
    real.ensureServeState(d)
    real.recordServePort(d, free.address().port)
    await new Promise((r) => free.close(r))
    console.log(JSON.stringify({ v: 1, detach: { ok: false, reason: 'timeout', message: 'the host did not answer within 30 s' } }))
  } else if (real && F('FAKE_COPIES') === V) {
    const since = Date.now()
    const copy = "const fs=require('fs');const [d,V,ms]=process.argv.slice(1);setTimeout(function(){const l=JSON.parse(fs.readFileSync(d+'/host.lock','utf8'));delete l.store;fs.writeFileSync(d+'/host.lock.new',JSON.stringify(l));fs.renameSync(d+'/host.lock.new',d+'/host.lock');fs.writeFileSync(d+'/running',V)},Number(ms));setInterval(function(){},1e6)"
    const copying = await real.startDetached({ how: process.platform === 'win32' ? 'wmi' : 'setsid', execPath: process.execPath, args: ['-e', copy, d, V, String(F('FAKE_COPY_MS') || 35000)], env: process.env, cwd: d })
    if (!copying.ok) throw new Error(copying.message)
    writeFileSync(d + '/host.lock', JSON.stringify({ pid: copying.pid, started: real.processStartTime(copying.pid), at: Date.now(), by: 'serve', store: { doing: 'copy', step: 76, bytes: 1, since } }))
    writeFileSync(d + '/hung', String(copying.pid))
    console.log(JSON.stringify({ v: 1, detach: { ok: false, how: 'setsid', reason: 'starting', doing: 'copy', step: 76, since, message: 'the host is copying its data before step 76' } }))
  } else if (store.startsWith('needs ') && store.slice(6) !== V) {
    appendFileSync(d + '/host.log', 'host ' + V + ': StoreTooNewError: this store needs Centralu ' + store.slice(6) + '\\n')
    console.log(JSON.stringify({ v: 1, detach: { ok: false, reason: 'exited', message: 'the host exited before it answered' } }))
  } else if (F('FAKE_BROKEN') === V) {
    appendFileSync(d + '/host.log', 'host ' + V + ': the store was written by a newer Centralu\\n')
    console.log(JSON.stringify({ v: 1, detach: { ok: false, reason: 'exited', message: 'the host exited before it answered' } }))
  } else {
    writeFileSync(d + '/running', V)
    console.log(JSON.stringify({ v: 1, port: 4141, token: 't', version: V, protocolVersion: 1, dataDir: d, hostRunning: true, detach: { ok: true, how: 'setsid' } }))
  }
} else if (a === 'serve --connection') {
  // Each ask, by the version asked through: how long a switch waited for an answer, in asks a second apart
  appendFileSync(d + '/connections', V + '\\n')
  if (existsSync(d + '/running')) await hold('connection ' + V)
  const said = existsSync(d + '/running') ? readFileSync(d + '/running', 'utf8') : null
  const running = said !== null && said !== F('FAKE_SILENT') ? said : null
  ${o.installInfo ? 'const install = installInfo(d, process.env)' : 'const install = undefined'}
  console.log(JSON.stringify({ v: 1, port: 4141, token: 't', version: running ?? V, protocolVersion: Number(F('FAKE_PROTOCOL') || 1), dataDir: d, hostRunning: running !== null, ...(install ? { install } : {}) }))
} else if (a === 'serve --autostart off' || a === 'serve --autostart remove') {
  log(a.slice('serve --'.length))
  if (F('FAKE_NO_AUTOSTART')) {
    console.error('unknown option for serve: --autostart')
    process.exitCode = 2
  } else if (F('FAKE_AUTOSTART_FAILS')) {
    console.log(JSON.stringify({ v: 1, autostart: { ok: false, on: true, how: 'systemd', linger: null, message: 'Failed to connect to bus' } }))
  } else {
    rmSync(d + '/autostart', { force: true })
    console.log(JSON.stringify({ v: 1, autostart: { ok: true, on: false, how: 'systemd', linger: null } }))
  }
} else console.log('unexpected ' + a)
`

export function hungListening(dataDir: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port: Number(readFileSync(join(dataDir, 'hung.port'), 'utf8')), host: '127.0.0.1' })
    socket.once('connect', () => (socket.destroy(), resolve(true)))
    socket.once('error', () => resolve(false))
  })
}

const SERVE_FILES = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../packaging/npm/centralu/bin/serve-files.mjs')).href

export async function hungHolderAlive(dataDir: string): Promise<boolean> {
  const { lockHolderIsAlive } = (await import(SERVE_FILES)) as { lockHolderIsAlive: (dir: string) => boolean }
  return lockHolderIsAlive(dataDir)
}
