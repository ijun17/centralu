import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeRegistry, linuxRemote, pinnedRuntime, sha256, sha512, tarGz, type FakePackage, type FakeRegistry } from './fake-registry.test-helpers.js'
import { installCommand, installRemote, installScript, nodeCommand, parsePreflight, preflight, preflightCommand, readStep, remoteRuntime, STEP, type PreflightFacts, type RemoteRuntime } from './install.js'
import { VERSION_WORD } from './registry.js'
import { powershell } from '../os.js'
import { connectionCommand, SshTunnel, WINDOWS_INLINE_MAX, type RemoteCommand, type RemoteSpec } from './tunnel.js'
// @ts-expect-error — plain .mjs shipped inside the npm shim, no types on purpose
import { findHostEntry } from '../../../../packaging/npm/centralu/bin/platform.mjs'
// @ts-expect-error — plain .mjs shipped inside the npm shim, no types on purpose
import { POINTER_WORD } from '../../../../packaging/npm/centralu/bin/serve-install.mjs'
import { SLOW } from '../../../../tooling/test-timing.js'
import { removeTree } from '../temp-dir.test-helpers.js'

/**
 * The installer of plan §10.2 (#82, phase 3 step 3). The scripts run for real: a fake `ssh` hands
 * the remote command to this machine's `sh`, under a fake HOME, with `uname` and `getconf` saying
 * "Linux x86_64, glibc 2.39"; Node archives and npm packages come from a fake registry on loopback
 * (fake-registry.test-helpers.ts). The "pinned Node" in the archive is a script that runs this Node.
 */

const SERVE_MJS = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../packaging/npm/centralu/bin/serve.mjs')
const NODE_V = '24.21.0'

/*
 * A version word is written into commands and pointer lines by three programs that cannot import each other: the hub,
 * the launcher there, and the script the hub sends (which runs alone). One rule, held in each
 */
describe('the word a version is written as', () => {
  it('is the same rule in the hub, the launcher and the script the hub sends', () => {
    const sent = /^const WORD = (\/.+\/)$/m.exec(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'remote-install.mjs'), 'utf8'))?.[1]
    expect(sent).toBe(String(VERSION_WORD))
    expect(String(POINTER_WORD)).toBe(String(VERSION_WORD))
  })
})

const linux: PreflightFacts = { os: 'Linux', arch: 'x86_64', glibc: '2.39', musl: false, freeKb: 50_000_000, tar: true, gzip: true, fetch: 'curl', sha: 'sha256sum' }
const windows: PreflightFacts = { os: 'Windows', arch: 'AMD64', glibc: null, musl: false, freeKb: 50_000_000, tar: true, gzip: true, fetch: 'curl', sha: 'Get-FileHash' }

describe('preflight (plan S7)', () => {
  const runtime = remoteRuntime()
  const refuse = (f: Partial<PreflightFacts>, base = linux) => {
    const r = preflight({ ...base, ...f }, runtime)
    return r.ok ? null : r.reason
  }

  it('names the published platform for a machine it can install on', () => {
    expect(preflight(linux, runtime)).toEqual({ ok: true, platform: 'linux-x64' })
    expect(preflight({ ...linux, arch: 'aarch64', glibc: '2.34' }, runtime)).toEqual({ ok: true, platform: 'linux-arm64' })
    expect(preflight(windows, runtime)).toEqual({ ok: true, platform: 'win32-x64' })
  })

  it('refuses, in one sentence each, what the published host cannot run on or the install cannot do', () => {
    expect(refuse({ glibc: '2.31' })).toMatch(/needs glibc 2\.34 or later .* this machine has glibc 2\.31/)
    expect(refuse({ glibc: '1.99' })).toMatch(/needs glibc 2\.34/)
    expect(refuse({ glibc: null })).toMatch(/needs glibc 2\.34 .* none that it reports/)
    expect(refuse({ musl: true, glibc: null })).toMatch(/musl/)
    expect(refuse({ arch: 'riscv64' })).toMatch(/no build for Linux on riscv64/)
    expect(refuse({ arch: 'ARM64' }, windows)).toMatch(/no build for Windows on ARM64/)
    expect(refuse({ os: 'Darwin', arch: 'arm64' })).toMatch(/for Linux and Windows; on Darwin/)
    expect(refuse({ tar: false })).toMatch(/tar is missing/)
    expect(refuse({ tar: false }, windows)).toMatch(/tar\.exe is missing/)
    expect(refuse({ gzip: false })).toMatch(/gzip is missing/)
    expect(refuse({ fetch: null })).toMatch(/Neither curl nor wget/)
    expect(refuse({ sha: null })).toMatch(/SHA-256 tool/)
    expect(refuse({ freeKb: 100 * 1024 })).toMatch(/about 600 MB free there; 100 MB is/)
    expect(refuse({ freeKb: 100 * 1024 }, windows)).toMatch(/about 300 MB free/)
  })
})

describe('the install scripts per shell (plan §10.2)', () => {
  const decode = (cmd: RemoteCommand) =>
    typeof cmd === 'string' ? Buffer.from(cmd.split('-EncodedCommand ')[1]!, 'base64').toString('utf16le') : Buffer.from(cmd.stdin, 'base64').toString('utf8')
  const params = { version: '0.1.0-beta.14', node: NODE_V, platform: 'win32-x64' as const, hub: 'h', packages: [{ name: 'centralu', tarball: 'https://registry.npmjs.org/centralu/-/centralu-0.1.0-beta.14.tgz', integrity: `sha512-${'A'.repeat(86)}==` }] }

  it('fits cmd.exe\'s command line on Windows, sending a long step\'s script on stdin (#482 follow-up)', () => {
    // Windows OpenSSH's default shell is cmd.exe, which takes 8,191 characters; the installer's step is
    // several times that as one -EncodedCommand ("The command line is too long.", measured 2026-10-11)
    const steps = (spec: RemoteSpec) => [
      preflightCommand(spec),
      nodeCommand(spec, { version: NODE_V, url: 'https://nodejs.org/dist/v24.21.0/node-v24.21.0-win-x64.zip', sha256: 'a'.repeat(64) }),
      installCommand(spec, installScript(), params),
    ]
    for (const spec of [{ shell: 'powershell' }, { shell: 'wsl', wslDistro: 'Ubuntu-24.04' }] as RemoteSpec[]) {
      for (const cmd of steps(spec)) {
        const line = typeof cmd === 'string' ? cmd : cmd.command
        expect(line.length).toBeLessThanOrEqual(WINDOWS_INLINE_MAX)
        expect(line).toMatch(/^powershell -NoProfile -NonInteractive -EncodedCommand [A-Za-z0-9+/=]+$/)
        // The script as base64, then the line that ends it (stdin-frame.test.ts)
        if (typeof cmd !== 'string') expect(cmd.stdin).toMatch(/^[A-Za-z0-9+/=]+\n\.\n$/)
      }
      // The installer step is the one that does not fit: it goes on stdin, whole
      const install = steps(spec)[2]!
      expect(typeof install).toBe('object')
      const script = Buffer.from((install as { stdin: string }).stdin, 'base64').toString('utf8')
      expect(script).toContain('.install-')
    }
    for (const cmd of steps({ shell: 'posix' })) expect(typeof cmd).toBe('string')
  })

  it('a Windows remote checks the Node zip with Get-FileHash and unpacks it with System32 tar.exe', () => {
    const ps = decode(nodeCommand({ shell: 'powershell' }, { version: NODE_V, url: 'https://nodejs.org/dist/v24.21.0/node-v24.21.0-win-x64.zip', sha256: 'a'.repeat(64) }))
    expect(ps).toContain("if ($h -ne '" + 'a'.repeat(64) + "') { throw \"node_hash $h\" }")
    expect(ps).toContain("& (Join-Path $env:SystemRoot 'System32\\tar.exe') -xf a.zip -C x")
    expect(ps.indexOf('node_hash')).toBeLessThan(ps.indexOf('tar.exe') + 100)
  })

  /*
   * #849, for real: System32's tar takes its arguments in the ANSI code page, so with the data folder under a profile
   * named outside it, the archive's path reached tar as "?????" and the step said "fail unpack node". The pinned Node is
   * this Node, zipped and served from loopback.
   */
  it.runIf(process.platform === 'win32')('on Windows, installs Node into a data folder named outside the ANSI code page', async () => {
    const { out, placed } = await windowsNodeStep('ทดสอบ-😀')
    expect(out).toBe('CENTRALU-INSTALL node ok')
    expect(placed).toBe(true)
  }, 120_000 * SLOW)

  /*
   * #368: on windows-2022 runners the step failed now and then with "Access to the path '…\.partial-node-…\keep' is
   * denied", at the rename that puts `keep` in place right after the node.exe in it, just unpacked, was run. Measured
   * on Windows 11: a process running that node.exe, or one holding it open while letting it be deleted, does not stop
   * the rename; one holding it without letting it be deleted does ("in use"). "Access denied" there is what a file
   * system filter answers while it looks at the file: an on-access scanner, on a new executable, which a real install
   * meets as well. Here a process holds the file, without letting it be deleted, for a second and a half from the
   * moment it is in `keep`; the step waits it out. The step is told to wait for that process before its rename
   * (CENTRALU_TEST_NODE_PLACE_GATE, a file the process creates once it holds the node.exe): on a fast runner the rename
   * otherwise came before the process had opened the file, and nothing was tested.
   */
  it.runIf(process.platform === 'win32')('on Windows, places Node even when something still holds the node.exe it just ran', async () => {
    const { out, placed, held } = await windowsNodeStep('held', { holdMs: 1_500 })
    expect(held, 'the stand-in for the scanner never got hold of keep\\node.exe').toBe(true)
    expect(out).toBe('CENTRALU-INSTALL node ok')
    expect(placed).toBe(true)
  }, 120_000 * SLOW)

  /**
   * The Node step's PowerShell script run for real against a zip of this Node served from loopback, the data folder
   * named `name`. `holdMs`: a PowerShell beside it opens `keep\node.exe` as soon as it is there, sharing read only,
   * and keeps it that long, as a scanner does; the step renames `keep` only once that PowerShell says it holds the file.
   */
  async function windowsNodeStep(name: string, o: { holdMs?: number } = {}): Promise<{ out: string; placed: boolean; held: boolean }> {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-node-step-')))
    const top = 'node-v24.21.0-win-x64'
    mkdirSync(join(base, 'zip', top), { recursive: true })
    copyFileSync(process.execPath, join(base, 'zip', top, 'node.exe'))
    const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
    execFileSync(tar, ['-a', '-cf', 'node.zip', top], { cwd: join(base, 'zip'), windowsHide: true })
    const zip = readFileSync(join(base, 'zip', 'node.zip'))
    const server = createServer((_req, res) => res.end(zip))
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/dist/v24.21.0/node-v24.21.0-win-x64.zip`
      const script = join(base, 'step.ps1')
      writeFileSync(script, `\ufeff${decode(nodeCommand({ shell: 'powershell' }, { version: NODE_V, url, sha256: sha256(zip) }))}`)
      const data = join(base, name)
      const gate = join(base, 'stand-in-holds-node.exe')
      const holder = o.holdMs === undefined ? null : holdNodeExe(base, join(data, 'remote'), gate, o.holdMs)
      if (holder) await holder.watching
      const env = { ...process.env, CC_DATA_DIR: data, ...(holder ? { CENTRALU_TEST_NODE_PLACE_GATE: gate } : {}) }
      const run = spawn(powershell(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { env, windowsHide: true })
      let out = ''
      run.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')))
      run.stderr.on('data', (d: Buffer) => (out += d.toString('utf8')))
      await new Promise((done) => run.once('close', done))
      const held = holder ? await holder.done : false
      return { out: out.trim(), placed: existsSync(join(data, 'remote', 'node', `v${NODE_V}`, 'node.exe')), held }
    } finally {
      server.close()
      await removeTree(base)
    }
  }

  /**
   * Opens `<remote>\.partial-node-*\keep\node.exe` the moment it appears, sharing read only, for `ms`. Once it holds the
   * file it creates `gate`, which the step waits for before its rename.
   */
  function holdNodeExe(base: string, remote: string, gate: string, ms: number) {
    const script = join(base, 'hold.ps1')
    writeFileSync(
      script,
      `\ufeff$ErrorActionPreference = 'Stop'
"watching"
$end = (Get-Date).AddSeconds(60)
while ((Get-Date) -lt $end) {
  $f = Get-ChildItem -LiteralPath $env:CC_HOLD_REMOTE -Filter '.partial-node-*' -Directory -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName 'keep\\node.exe' } | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
  if ($f) {
    try { $h = [IO.File]::Open($f, 'Open', 'Read', 'Read') } catch { Start-Sleep -Milliseconds 2; continue }
    New-Item -ItemType File -Path $env:CC_HOLD_GATE | Out-Null
    "held"
    Start-Sleep -Milliseconds ${ms}
    $h.Dispose()
    exit 0
  }
  Start-Sleep -Milliseconds 2
}
exit 1
`,
    )
    const p = spawn(powershell(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { env: { ...process.env, CC_HOLD_REMOTE: remote, CC_HOLD_GATE: gate }, windowsHide: true })
    let said = ''
    const watching = new Promise<void>((ok) => p.stdout.on('data', (d: Buffer) => ((said += d.toString('utf8')), said.includes('watching') && ok())))
    const done = new Promise<boolean>((ok) => p.once('close', () => ok(said.includes('held'))))
    return { watching, done }
  }

  it('refuses to put anything but plain words and a plain URL into a script', () => {
    expect(() => nodeCommand({ shell: 'posix' }, { version: NODE_V, url: 'https://x/"; rm -rf ~', sha256: 'a'.repeat(64) })).toThrow(/Not a Node archive/)
    expect(() => installCommand({ shell: 'posix' }, '', { ...params, version: '1.0.0; rm -rf ~' })).toThrow(/Not a version/)
  })
})

/** The installer's own module, as the remote runs it */
type Layout = { root: string; current: string; previous: string; versions: string; node: string; bin: string; lock: string }
type InstallModule = {
  remoteLayout(dataDir: string): Layout
  writeAtomic(file: string, text: string): void
  switchTo(l: unknown, next: { version: string; node: string }): unknown
  lock(l: Layout): () => void
  placeVersion(l: Layout, partial: string, dir: string): void
  tarProgram(platform: string, env: Record<string, string | undefined>): string
  install(p: unknown, o: { dataDir: string; platform: string }): Promise<unknown>
}

/** Windows looks a relative program path up in the working directory first: tar is named by a whole path (#428) */
describe('remote-install.mjs: the tar it runs', () => {
  it('is System32\'s on Windows, never under a SystemRoot that is not a whole path from a drive', async () => {
    const mod = (await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), 'remote-install.mjs')).href)) as InstallModule
    expect(mod.tarProgram('win32', { SystemRoot: 'D:\\Win' })).toBe('D:\\Win\\System32\\tar.exe')
    for (const SystemRoot of [undefined, '', 'Windows', 'C:Windows', '\\Windows']) {
      expect(mod.tarProgram('win32', { SystemRoot })).toBe('C:\\Windows\\System32\\tar.exe')
    }
    expect(mod.tarProgram('linux', {})).toBe('tar')
  })
})

/**
 * #849: Windows' tar (System32, bsdtar) takes its arguments in the ANSI code page, so a data folder under a profile whose
 * name is outside it (another script, an emoji) reached tar as "?????" and every unpack failed. Real tar, real folder.
 */
describe('remote-install.mjs: unpacking under a folder named outside the ANSI code page', () => {
  it('unpacks the package there', async () => {
    const mod = (await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), 'remote-install.mjs')).href)) as InstallModule
    const name = '@centralu/host-linux-x64'
    const reg = await fakeRegistry([{ name, version: '9.9.1', files: { 'package.json': '{}', 'host/main.mjs': 'export {}\n' } }])
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'cc-unpack-')))
    try {
      const tarball = `${reg.url}/${name}/-/host-linux-x64-9.9.1.tgz`
      const bytes = Buffer.from(await (await fetch(tarball)).arrayBuffer())
      const dataDir = join(base, 'ทดสอบ-😀')
      const p = { version: '9.9.1', node: NODE_V, platform: 'linux-x64', hub: 'test', packages: [{ name, tarball, integrity: sha512(bytes) }], activate: false }
      await mod.install(p, { dataDir, platform: process.platform })
      const host = join(mod.remoteLayout(dataDir).versions, '9.9.1', 'node_modules', '@centralu', 'host-linux-x64', 'host', 'main.mjs')
      expect(readFileSync(host, 'utf8')).toBe('export {}\n')
    } finally {
      await reg.close()
      rmSync(base, { recursive: true, force: true })
    }
  }, 30_000 * SLOW)
})

describe('remote-install.mjs: the pointer files (plan §10.1, S11)', () => {
  let dir: string
  let mod: InstallModule
  beforeAll(async () => {
    mod = (await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), 'remote-install.mjs')).href)) as InstallModule
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('replaces current by a rename, never by writing into the file the launcher reads', () => {
    dir = mkdtempSync(join(tmpdir(), 'cc-ptr-'))
    const file = join(dir, 'current')
    writeFileSync(file, '1.0.0 24.21.0\n')
    const ino = () => statSync(file, { bigint: true }).ino
    const before = ino()
    mod.writeAtomic(file, '1.0.1 24.21.0\n')
    // A new inode: the reader had the old file whole, or has the new one whole. Compared as
    // bigints: an NTFS file id is above 2^53, and as Numbers the old file's id and the next one
    // came out equal on Windows (#368, path-guard.ts)
    expect(ino()).not.toBe(before)
    expect(readFileSync(file, 'utf8')).toBe('1.0.1 24.21.0\n')
    expect(readdirSync(dir)).toEqual(['current'])
  })

  it('moves the old current to previous before current changes', () => {
    dir = mkdtempSync(join(tmpdir(), 'cc-ptr-'))
    const l = mod.remoteLayout(dir)
    mkdirSync(dirname(l.current), { recursive: true })
    mod.switchTo(l, { version: '1.0.0', node: NODE_V })
    expect(existsSync(l.previous)).toBe(false)
    mod.switchTo(l, { version: '1.0.1', node: NODE_V })
    expect(readFileSync(l.current, 'utf8')).toBe(`1.0.1 ${NODE_V}\n`)
    expect(readFileSync(l.previous, 'utf8')).toBe(`1.0.0 ${NODE_V}\n`)
    // The same version again moves nothing: previous stays the rollback target
    mod.switchTo(l, { version: '1.0.1', node: NODE_V })
    expect(readFileSync(l.previous, 'utf8')).toBe(`1.0.0 ${NODE_V}\n`)
  })
})

describe('remote-install.mjs: one installer at a time (install.lock)', () => {
  let dir: string
  let mod: InstallModule
  let l: Layout
  beforeAll(async () => {
    mod = (await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), 'remote-install.mjs')).href)) as InstallModule
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const fresh = () => {
    dir = mkdtempSync(join(tmpdir(), 'cc-lock-'))
    l = mod.remoteLayout(dir)
    mkdirSync(l.root, { recursive: true })
  }
  const busy = (fn: () => unknown) => {
    try {
      fn()
    } catch (e) {
      return (e as { code?: string }).code
    }
    return 'taken'
  }

  it('treats a lock folder with no pid in it yet as held, not as stale', () => {
    // Another installer between making the folder and writing its pid (how an older hub's installer
    // takes it): taking it over here would put two installers in one data folder
    fresh()
    mkdirSync(l.lock)
    expect(busy(() => mod.lock(l))).toBe('busy')
    expect(existsSync(l.lock)).toBe(true)
    // …until it is old enough that its installer died between the two
    const old = new Date(Date.now() - 120_000)
    utimesSync(l.lock, old, old)
    mod.lock(l)()
    expect(existsSync(l.lock)).toBe(false)
  })

  it('holds its pid, and refuses a second installer while held', () => {
    fresh()
    const unlock = mod.lock(l)
    expect(readFileSync(join(l.lock, 'pid'), 'utf8')).toBe(String(process.pid))
    expect(busy(() => mod.lock(l))).toBe('busy')
    unlock()
    expect(existsSync(l.lock)).toBe(false)
    expect(readdirSync(l.root)).toEqual([])
  })

  it('takes over a lock whose process is gone', () => {
    fresh()
    const gone = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout
    mkdirSync(l.lock)
    writeFileSync(join(l.lock, 'pid'), gone)
    const unlock = mod.lock(l)
    expect(readFileSync(join(l.lock, 'pid'), 'utf8')).toBe(String(process.pid))
    unlock()
    expect(readdirSync(l.root)).toEqual([])
  })

  it('unlocks only a lock that is still its own', () => {
    fresh()
    const unlock = mod.lock(l)
    // Taken over meanwhile (this run judged stale by another): the other installer's lock stays
    writeFileSync(join(l.lock, 'token'), 'someone else')
    unlock()
    expect(existsSync(l.lock)).toBe(true)
  })
})

describe('remote-install.mjs: replacing a version folder and naming pointers', () => {
  let dir: string
  let mod: InstallModule
  let l: Layout
  beforeAll(async () => {
    mod = (await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), 'remote-install.mjs')).href)) as InstallModule
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const fresh = () => {
    dir = mkdtempSync(join(tmpdir(), 'cc-place-'))
    l = mod.remoteLayout(dir)
    mkdirSync(join(l.versions, '1.0.0'), { recursive: true })
    writeFileSync(join(l.versions, '1.0.0', 'install.json'), '{"old":true}')
  }

  it('keeps the version current runs when the new folder cannot be put in its place', () => {
    fresh()
    expect(() => mod.placeVersion(l, join(l.root, '.partial-missing'), join(l.versions, '1.0.0'))).toThrow()
    expect(readFileSync(join(l.versions, '1.0.0', 'install.json'), 'utf8')).toBe('{"old":true}')
    expect(readdirSync(l.root).sort()).toEqual(['versions'])
  })

  it('replaces it whole when it can, and leaves nothing aside', () => {
    fresh()
    const partial = join(l.root, '.partial-1.0.0-1')
    mkdirSync(partial)
    writeFileSync(join(partial, 'install.json'), '{"new":true}')
    mod.placeVersion(l, partial, join(l.versions, '1.0.0'))
    expect(readFileSync(join(l.versions, '1.0.0', 'install.json'), 'utf8')).toBe('{"new":true}')
    expect(readdirSync(l.root).sort()).toEqual(['versions'])
  })

  // The switcher writes the pointers of a switch (serve-switch.mjs, plan §10.5a), in the layout this installer places
  it('refuses a previous that names a version that is not there, and writes neither pointer', async () => {
    const { setPointers } = (await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), '../../../../packaging/npm/centralu/bin/serve.mjs')).href)) as {
      setPointers(dataDir: string, current: { version: string; node: string }, previous: { version: string; node: string } | null, platform: string): void
    }
    fresh()
    mkdirSync(join(l.node, `v${NODE_V}`), { recursive: true })
    mkdirSync(l.bin, { recursive: true })
    writeFileSync(join(l.bin, 'centralu'), '#!/bin/sh\n')
    writeFileSync(l.current, `0.9.0 ${NODE_V}\n`)
    const current = { version: '1.0.0', node: NODE_V }
    expect(() => setPointers(dir, current, { version: '0.5.0', node: NODE_V }, 'linux')).toThrow(`Centralu 0.5.0 on Node ${NODE_V} is not there`)
    expect(readFileSync(l.current, 'utf8')).toBe(`0.9.0 ${NODE_V}\n`)
    expect(existsSync(l.previous)).toBe(false)
    // With a previous that is there, both are written
    setPointers(dir, current, null, 'linux')
    expect(readFileSync(l.current, 'utf8')).toBe(`1.0.0 ${NODE_V}\n`)
  })
})

// A Linux remote, played by this machine's sh, uname and tar. Windows has none of them to be that remote; its counterpart,
// a Windows remote played by a real PowerShell, is install-windows.test.ts.
describe.skipIf(process.platform === 'win32')('installRemote over a fake ssh into a real sh (plan §10.2)', () => {
  let root: string
  let home: string
  let reg: FakeRegistry
  let runtime: RemoteRuntime
  let machine: ReturnType<typeof linuxRemote>

  const pkgs = (version: string): FakePackage[] => [
    {
      name: 'centralu',
      version,
      files: {
        'package.json': JSON.stringify({ name: 'centralu', version }),
        'bin/centralu.mjs': `console.log(JSON.stringify({ ran: '${version}', argv: process.argv.slice(2), managed: process.env.CENTRALU_MANAGED ?? null }))\n`,
        'bin/serve.mjs': `export { managedLauncherScript } from ${JSON.stringify(pathToFileURL(SERVE_MJS).href)}\n`,
      },
    },
    {
      name: '@centralu/linux-x64',
      version,
      files: { 'package.json': JSON.stringify({ name: '@centralu/linux-x64', version }), 'host/main.mjs': 'export {}\n', 'Centralu.AppImage': 'the window, which a remote never runs' },
    },
  ]

  const hostOnly = (version: string): FakePackage => ({
    name: '@centralu/host-linux-x64',
    version,
    files: { 'package.json': JSON.stringify({ name: '@centralu/host-linux-x64', version }), 'host/main.mjs': 'export {}\n' },
  })

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'cc-install-'))
    home = join(root, 'home')
    mkdirSync(home, { recursive: true })
    // What a Node archive carries beyond what the install keeps
    machine = linuxRemote(root, NODE_V, { 'include/node/node.h': '/* 67 MB in the real one */', 'lib/node_modules/npm/package.json': '{}' })
    // 9.9.1 to 9.9.3 as published before the host-only packages; 9.9.4 and 9.9.5 with one, as a
    // release publishes it now: beside the platform package, which npm installs keep using
    reg = await fakeRegistry([...pkgs('9.9.1'), ...pkgs('9.9.2'), ...pkgs('9.9.3'), ...pkgs('9.9.4'), hostOnly('9.9.4'), ...pkgs('9.9.5'), hostOnly('9.9.5')])
    reg.addNodeArchive(machine.archive)
    runtime = machine.runtime
  })
  afterAll(async () => {
    await reg.close()
    rmSync(root, { recursive: true, force: true })
  })
  afterEach(() => rmSync(join(home, '.centralu'), { recursive: true, force: true }))

  const env = (over: Record<string, string> = {}) => machine.env(over)
  const install = (version: string, o: { runtime?: RemoteRuntime; env?: Record<string, string> } = {}) => {
    const t = new SshTunnel({ target: 'box', ssh: machine.ssh, env: env(o.env) })
    return installRemote({ exec: (c) => t.exec(c), spec: { shell: 'posix' }, target: 'box', version, runtime: o.runtime ?? runtime, script: installScript(), registry: { registry: reg.url }, nodeDist: `${reg.url}/dist` })
  }
  const remote = (...p: string[]) => join(home, '.centralu', 'remote', ...p)

  it('installs Node pruned and both packages beside it, writes the launcher and current, and the lookup runs it', async () => {
    const r = await install('9.9.1')
    expect(r).toEqual({ current: { version: '9.9.1', node: NODE_V }, previous: null, removed: [], left: [] })
    // Node: the binary and its licence, nothing of npm or the headers (plan S6)
    expect(readdirSync(remote('node', `v${NODE_V}`)).sort()).toEqual(['LICENSE', 'bin'])
    expect(existsSync(remote('versions', '9.9.1', 'node_modules', '@centralu', 'linux-x64', 'host', 'main.mjs'))).toBe(true)
    expect(existsSync(remote('versions', '9.9.1', 'node_modules', '@centralu', 'linux-x64', 'Centralu.AppImage'))).toBe(false)
    expect(JSON.parse(readFileSync(remote('versions', '9.9.1', 'install.json'), 'utf8'))).toMatchObject({ version: '9.9.1', node: NODE_V, platform: 'linux-x64' })
    expect(readFileSync(remote('current'), 'utf8')).toBe(`9.9.1 ${NODE_V}\n`)
    // Nothing half-done is left behind
    expect(readdirSync(remote()).filter((n) => n.startsWith('.'))).toEqual([])
    // The hub's lookup now finds the managed launcher, which runs current's centralu.mjs on its Node
    const out = execFileSync('/bin/sh', ['-c', connectionCommand({ shell: 'posix' })], { env: env(), encoding: 'utf8' })
    expect(JSON.parse(out)).toEqual({ ran: '9.9.1', argv: ['serve', '--connection'], managed: '1' })
  }, 60_000 * SLOW)

  it('a version published before the host-only packages comes from its platform package, after asking for the host-only one', async () => {
    const hits = reg.hits.length
    await install('9.9.1')
    const asked = reg.hits.slice(hits)
    expect(asked).toContain('/@centralu/host-linux-x64/9.9.1')
    expect(asked).toContain('/@centralu/linux-x64/-/linux-x64-9.9.1.tgz')
    expect(JSON.parse(readFileSync(remote('versions', '9.9.1', 'install.json'), 'utf8')).packages.map((p: { name: string }) => p.name)).toEqual(['centralu', '@centralu/linux-x64'])
  }, 60_000 * SLOW)

  it('a version with a host-only package installs that one and never downloads the platform package (owner decision 2)', async () => {
    const hits = reg.hits.length
    const r = await install('9.9.4')
    expect(r.current).toEqual({ version: '9.9.4', node: NODE_V })
    const asked = reg.hits.slice(hits)
    expect(asked).toContain('/@centralu/host-linux-x64/-/host-linux-x64-9.9.4.tgz')
    expect(asked.filter((h) => h.startsWith('/@centralu/linux-x64/'))).toEqual([])
    const v = (...p: string[]) => remote('versions', '9.9.4', ...p)
    expect(existsSync(v('node_modules', '@centralu', 'host-linux-x64', 'host', 'main.mjs'))).toBe(true)
    expect(existsSync(v('node_modules', '@centralu', 'linux-x64'))).toBe(false)
    expect(JSON.parse(readFileSync(v('install.json'), 'utf8')).packages.map((p: { name: string }) => p.name)).toEqual(['centralu', '@centralu/host-linux-x64'])
    // The shim's own lookup, resolving from where the installed centralu.mjs sits, finds that host
    const req = createRequire(v('node_modules', 'centralu', 'bin', 'centralu.mjs'))
    const found = findHostEntry('linux', 'x64', {
      resolveRoot: (name: string) => {
        try {
          return dirname(req.resolve(`${name}/package.json`))
        } catch {
          return null
        }
      },
      exists: existsSync,
    })
    expect(found).toEqual({ entry: realpathSync(v('node_modules', '@centralu', 'host-linux-x64', 'host', 'main.mjs')) })
  }, 60_000 * SLOW)

  it('falls back only when the host-only package is not published: a bad signature on it refuses', async () => {
    const hits = reg.hits.length
    reg.forgeSignature('@centralu/host-linux-x64@9.9.5')
    await expect(install('9.9.5')).rejects.toThrow(/signature on @centralu\/host-linux-x64@9\.9\.5 does not check out/)
    const asked = reg.hits.slice(hits)
    expect(asked.filter((h) => h.startsWith('/@centralu/linux-x64/'))).toEqual([])
    expect(asked.filter((h) => h.startsWith('/dist/') || h.endsWith('.tgz'))).toEqual([])
    expect(existsSync(remote('current'))).toBe(false)
  }, 60_000 * SLOW)

  // Pruning is the switch's (serve --switch, plan §10.5a): an install that activates keeps every version it finds
  it('moves the old current to previous at each install and removes nothing: a third version keeps the first', async () => {
    await install('9.9.1')
    const launcher = readFileSync(remote('bin', 'centralu'))
    const second = await install('9.9.2')
    expect(second.previous).toEqual({ version: '9.9.1', node: NODE_V })
    expect(readFileSync(remote('previous'), 'utf8')).toBe(`9.9.1 ${NODE_V}\n`)
    const third = await install('9.9.3')
    expect(third).toMatchObject({ current: { version: '9.9.3' }, previous: { version: '9.9.2' }, removed: [] })
    expect(readdirSync(remote('versions')).sort()).toEqual(['9.9.1', '9.9.2', '9.9.3'])
    // The launcher was written once and never again (S8)
    expect(readFileSync(remote('bin', 'centralu'))).toEqual(launcher)
  }, 90_000 * SLOW)

  it('refuses a Node archive whose SHA-256 is not the pinned one, and leaves nothing', async () => {
    const wrong = pinnedRuntime('linux-x64', NODE_V, machine.archive.file, 'f'.repeat(64))
    await expect(install('9.9.1', { runtime: wrong })).rejects.toThrow(/does not match the SHA-256 this Centralu release pinned/)
    expect(existsSync(remote('node'))).toBe(false)
    expect(existsSync(remote('current'))).toBe(false)
    expect(readdirSync(remote()).filter((n) => n.startsWith('.'))).toEqual([])
  }, 60_000 * SLOW)

  it('refuses a package whose bytes are not what the signed metadata names, and keeps what runs', async () => {
    await install('9.9.1')
    reg.swapTarball('@centralu/linux-x64@9.9.2', tarGz('package', { 'host/main.mjs': 'someone else’s host' }))
    try {
      await expect(install('9.9.2')).rejects.toThrow(/@centralu\/linux-x64 downloaded on box does not match the integrity the npm registry signed/)
    } finally {
      reg.swapTarball('@centralu/linux-x64@9.9.2', tarGz('package', pkgs('9.9.2')[1]!.files))
    }
    expect(existsSync(remote('versions', '9.9.2'))).toBe(false)
    expect(readFileSync(remote('current'), 'utf8')).toBe(`9.9.1 ${NODE_V}\n`)
    expect(existsSync(remote('previous'))).toBe(false)
    expect(readdirSync(remote()).filter((n) => n.startsWith('.'))).toEqual([])
  }, 60_000 * SLOW)

  it('refuses before downloading anything: an old glibc there, or registry metadata whose signature fails', async () => {
    const hits = reg.hits.length
    await expect(install('9.9.1', { env: { FAKE_GLIBC: '2.31' } })).rejects.toThrow(/Cannot install on box: Centralu needs glibc 2\.34 or later/)
    expect(reg.hits.length).toBe(hits)
    reg.forgeSignature('centralu@9.9.3')
    await expect(install('9.9.3')).rejects.toThrow(/signature on centralu@9\.9\.3 does not check out/)
    expect(reg.hits.slice(hits).filter((h) => h.startsWith('/dist/') || h.endsWith('.tgz'))).toEqual([])
    expect(existsSync(remote('node'))).toBe(false)
  }, 60_000 * SLOW)
})

describe('an install step that did not answer as asked', () => {
  it('is a fact with what the machine said as its cause (design §10)', () => {
    const fact = (f: () => unknown) => {
      try {
        f()
      } catch (e) {
        return e
      }
      return null
    }
    expect(fact(() => readStep({ code: 3, stdout: '', stderr: 'tar: unexpected EOF\n' }, 'ok', 'box'))).toMatchObject({
      message: 'Installing on box stopped without saying why: tar: unexpected EOF', code: 'refused', data: { reason: 'install_stopped', cause: 'tar: unexpected EOF', exit: 3 },
    })
    expect(fact(() => readStep({ code: 0, stdout: `${STEP} placed 1.0.0\n`, stderr: '' }, 'ok', 'box'))).toMatchObject({ data: { reason: 'install_unexpected', answer: 'placed 1.0.0' } })
    // What the machine answered is given whole, however long (owner 12-05 Q5: no cap nobody stated)
    const long = `placed ${'1.0.0 '.repeat(60).trim()}`
    expect(fact(() => readStep({ code: 0, stdout: `${STEP} ${long}\n`, stderr: '' }, 'ok', 'box'))).toMatchObject({ message: `Installing on box answered something unexpected: ${long}`, data: { answer: long } })
    expect(fact(() => parsePreflight('nothing here'))).toMatchObject({ data: { reason: 'install_no_check' } })
  })
})
