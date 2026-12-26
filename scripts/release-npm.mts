import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { APP_NAME } from '../packages/protocol/src/brand.js'
import { resolveAppVersion } from './app-version.mjs'
import { holdStamp } from './stamp-version.mjs'
import { verifyThenStamp } from './release-verify.mjs'
import { minosProblems, SUPPORTED_MACOS } from './macos-minos.mjs'
import { CONPTY_FILES as CONPTY_FILES_JS } from './conpty-files.mjs'
import { lockedConpty } from '../packages/agent-host/scripts/locked-conpty.mjs'
import { checkStaged, shellToCarry, stageBundle, stageContent, type CarriedShell } from './bundle-stage.mjs'
import { resolveSigningKey, trustedKeys, verifyContent, type SigningKey } from './content-manifest.mjs'
import { floorDiffers, hostPackageDir, hostPackageProblems, remotePlatforms, stageHostPackage } from './host-package.mjs'
import { missingIcoImages } from './icon-check.mjs'
import { keepBuild, takeBuild, KEPT_BUILD, type BuildOrigin } from './kept-build.mjs'
const CONPTY_FILES = CONPTY_FILES_JS as readonly string[]
import { publishStep, stillMissing, viewPublished, VISIBLE_DELAY_MS, VISIBLE_TRIES } from './release-registry.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ICON_ICO = join(ROOT, 'apps/desktop/src-tauri/icons/icon.ico')
const BUNDLES = 'apps/desktop/src-tauri/target/release/bundle'
const MAIN_PKG = join(ROOT, 'packaging/npm/centralu')

const publish = process.argv.includes('--publish')
const skipBuild = process.argv.includes('--skip-build')
const skipVerify = process.argv.includes('--skip-verify')
const platformOnly = process.argv.includes('--platform-only')
const shimOnly = process.argv.includes('--shim-only')
const buildOnly = process.argv.includes('--build-only')
const keptBuild = process.argv.find((a) => a.startsWith('--kept-build='))?.slice('--kept-build='.length)
if (platformOnly && shimOnly) fail('--platform-only and --shim-only are opposites — pass one or neither.')
if (buildOnly && (publish || shimOnly || skipBuild || keptBuild !== undefined)) fail('--build-only builds and keeps the app; it goes with none of --publish, --shim-only, --skip-build and --kept-build.')
const otp = process.argv.find((a) => a.startsWith('--otp='))?.slice('--otp='.length)
const alsoLatest = process.argv.includes('--also-latest')
const contentSigningPem = process.env.CONTENT_SIGNING_KEY
delete process.env.CONTENT_SIGNING_KEY
delete process.env.CONTENT_SIGNING_KEY_NEXT
const requireContentKey = process.argv.includes('--require-content-key')

let VERSION: string
try {
  VERSION = (resolveAppVersion as (o?: object) => string)()
} catch (e) {
  fail((e as Error).message)
}

const tag = VERSION.includes('-') ? 'beta' : 'latest'

const viaShell = (cmd: string) => process.platform === 'win32' && (cmd === 'npm' || cmd === 'pnpm')
const sh = (cmd: string, args: string[], cwd = ROOT) =>
  execFileSync(cmd, args, { cwd, stdio: 'inherit', encoding: 'utf8', shell: viaShell(cmd) })
const out = (cmd: string, args: string[], cwd = ROOT) =>
  execFileSync(cmd, args, { cwd, encoding: 'utf8', shell: viaShell(cmd) }).trim()

function step(msg: string) {
  console.log(`\n\x1b[1m▶ ${msg}\x1b[0m`)
}

function fail(msg: string): never {
  console.error(`\n\x1b[31m✗ ${msg}\x1b[0m`)
  process.exit(1)
}

function soleFile(dir: string, keep: (name: string) => boolean): string {
  if (!existsSync(dir)) fail(`bundle directory is missing — did the build produce anything? ${dir}`)
  const hits = readdirSync(dir).filter(keep)
  if (hits.length === 0) fail(`no bundle found in ${dir}`)
  if (hits.length > 1) fail(`${hits.length} bundles in ${dir} — delete the stale ones: ${hits.join(', ')}`)
  return join(dir, hits[0] as string)
}

function head(path: string, n: number): Buffer {
  const buf = Buffer.alloc(n)
  const fd = openSync(path, 'r')
  try {
    readSync(fd, buf, 0, n, 0)
  } finally {
    closeSync(fd)
  }
  return buf
}

function installLinuxHost(pkgDir: string): void {
  const dest = join(pkgDir, 'host')
  rmSync(dest, { recursive: true, force: true })
  cpSync(join(ROOT, 'apps/desktop/src-tauri/resources/host'), dest, { recursive: true, dereference: true })
}

function checkLinuxHost(pkgDir: string): void {
  for (const rel of ['host/main.mjs', 'host/sqlite-worker.mjs', 'host/bundle-info.json', 'host/node_modules/better-sqlite3/package.json', 'host/node_modules/node-pty/package.json']) {
    if (!existsSync(join(pkgDir, rel))) fail(`${rel} is missing from the package — \`centralu serve\` would not start`)
  }
  const info = JSON.parse(readFileSync(join(pkgDir, 'host/bundle-info.json'), 'utf8')) as { platform?: string; arch?: string }
  if (`${info.platform}-${info.arch}` !== HOST) fail(`the unpacked host was bundled for ${info.platform}-${info.arch}, not ${HOST}`)
  console.log('  unpacked host present (for centralu serve)')
  checkRemoteRuntime(join(pkgDir, 'host'))
}

function checkRemoteRuntime(hostDir: string): void {
  const file = join(hostDir, 'remote-runtime.json')
  if (!existsSync(file)) fail(`${file} is missing: a hub on this build could not install Centralu on another machine`)
  if (readFileSync(file, 'utf8') !== readFileSync(join(ROOT, 'packaging/remote-runtime.json'), 'utf8')) {
    fail(`${file} differs from packaging/remote-runtime.json: the host was bundled before the Node pin moved. Run pnpm bundle:host again`)
  }
  console.log('  pinned Node for remotes present (remote-runtime.json)')
  const floor = join(hostDir, 'centralu-package.json')
  if (!existsSync(floor)) fail(`${floor} is missing: a hub on this build could not tell which Node a machine needs`)
  const why = floorDiffers(readFileSync(floor, 'utf8'), readFileSync(join(ROOT, 'packaging/npm/centralu/package.json'), 'utf8'))
  if (why) fail(`${floor} differs from packaging/npm/centralu/package.json: ${why}. Run pnpm bundle:host again`)
  console.log('  Node floor present (centralu-package.json)')
}

const KEEPER_EXE = 'centralu-keeper'

function checkMacKeeperExe(path: string): void {
  if (!existsSync(path)) fail(`the keeper executable is missing: ${path}`)
  const mode = statSync(path).mode
  if ((mode & 0o111) === 0) fail(`the keeper executable has no exec bit (${mode.toString(8)}): ${path}`)
  const arch = out('/usr/bin/file', ['-b', path])
  if (!arch.includes('arm64')) fail(`the keeper executable is not arm64: ${arch}`)
  const libs = out('/usr/bin/otool', ['-L', path])
  if (/WebKit|AppKit|JavaScriptCore/i.test(libs)) fail(`the keeper executable links a GUI framework:\n${libs}`)
  console.log(`  ${KEEPER_EXE} present, arm64, no GUI framework linked`)
}

type Target = {
  id: string
  bundles?: string
  noBundle?: true
  verify?: string[]
  stagesShell?: true
  artifact: string
  output: string
  locate: () => string
  install: (src: string, dest: string) => void
  check: (dest: string) => void
}

const linuxAppImage = (id: string, machine: string): Target => {
  return {
    id,
    bundles: 'appimage',
    artifact: `${APP_NAME}.AppImage`,
    output: `${BUNDLES}/appimage`,
    locate: () => soleFile(join(ROOT, BUNDLES, 'appimage'), (n) => n.endsWith('.AppImage')),
    install: (src, dest) => {
      rmSync(dest, { force: true })
      cpSync(src, dest)
      cpSync(join(ROOT, 'apps/desktop/src-tauri/icons/icon.png'), join(dirname(dest), 'icon.png'))
      chmodSync(dest, 0o755)
      installLinuxHost(dirname(dest))
    },
    check: (dest) => {
      checkLinuxHost(dirname(dest))
      const magic = head(dest, 11)
      if (magic.subarray(0, 4).toString('latin1') !== '\x7fELF') fail(`not an ELF binary: ${dest}`)
      if (magic[8] !== 0x41 || magic[9] !== 0x49 || magic[10] !== 0x02) {
        fail(`not a type-2 AppImage — magic is ${[...magic.subarray(8, 11)].join(',')}, expected 65,73,2`)
      }
      console.log('  AppImage magic ok')

      const mode = out('/usr/bin/stat', ['-c', '%a', dest])
      if (!/[157]$/.test(mode)) fail(`no exec bit (${mode})`)
      console.log('  exec bit ok')

      const arch = out('/usr/bin/file', ['-b', dest])
      if (!arch.includes(machine)) fail(`not ${machine}: ${arch}`)
      console.log(`  ${arch.split(',')[0]}`)
    },
  }
}

const TARGETS: Record<string, Target | undefined> = {
  'darwin-arm64': {
    id: 'darwin-arm64',
    bundles: 'app',
    stagesShell: true,
    artifact: `${APP_NAME}.app`,
    output: `${BUNDLES}/macos/${APP_NAME}.app`,
    locate: () => join(ROOT, `${BUNDLES}/macos/${APP_NAME}.app`),
    install: (src, dest) => {
      rmSync(dest, { recursive: true, force: true })
      sh('/usr/bin/ditto', [src, dest])
    },
    check: (dest) => {
      sh('/usr/bin/codesign', ['--verify', '--deep', '--strict', dest])
      console.log('  signature valid')

      const bin = join(dest, 'Contents/MacOS/centralu')
      if (!existsSync(bin)) fail(`executable is missing: ${bin}`)
      const mode = out('/bin/sh', ['-c', `stat -f '%p' '${bin}'`])
      if (!/[157][157][157]$/.test(mode.slice(-3))) fail(`no exec bit (${mode})`)
      console.log('  exec bit ok')

      const arch = out('/usr/bin/file', ['-b', bin])
      if (!arch.includes('arm64')) fail(`not arm64: ${arch}`)
      console.log(`  ${arch.split(',')[0]}`)

      checkMacKeeperExe(join(dest, 'Contents/MacOS', KEEPER_EXE))

      checkRemoteRuntime(join(dest, 'Contents/Resources/resources/host'))
    },
  },

  'linux-x64': linuxAppImage('linux-x64', 'x86-64'),
  'linux-arm64': linuxAppImage('linux-arm64', 'aarch64'),

  'win32-x64': {
    id: 'win32-x64',
    noBundle: true,
    artifact: APP_NAME,
    verify: ['lint', 'depcruise', 'typecheck'],
    output: 'apps/desktop/src-tauri/target/release/centralu.exe',
    locate: () => join(ROOT, 'apps/desktop/src-tauri/target/release/centralu.exe'),
    install: (exe, dest) => {
      rmSync(dest, { recursive: true, force: true })
      mkdirSync(join(dest, 'resources'), { recursive: true })
      cpSync(exe, join(dest, 'centralu.exe'))
      cpSync(join(ROOT, 'apps/desktop/src-tauri/resources/host'), join(dest, 'resources/host'), {
        recursive: true,
        dereference: true,
      })
      if (statSync(exe).size !== statSync(join(dest, 'centralu.exe')).size) fail('centralu.exe was copied short')
    },
    check: (dest) => {
      const exe = join(dest, 'centralu.exe')
      if (!existsSync(exe)) fail(`executable is missing: ${exe}`)
      const pe = head(exe, 4096)
      if (pe.subarray(0, 2).toString('latin1') !== 'MZ') fail(`not a Windows executable (no MZ header): ${exe}`)
      const at = pe.readUInt32LE(0x3c)
      if (at + 94 > pe.length || pe.subarray(at, at + 4).toString('latin1') !== 'PE\0\0') {
        fail(`no PE signature at 0x${at.toString(16)}: ${exe}`)
      }
      console.log('  PE header ok')

      const subsystem = pe.readUInt16LE(at + 24 + 68)
      if (subsystem !== 2) fail(`centralu.exe is not a GUI program (subsystem ${subsystem}) — it would open a console window`)
      for (const rel of ['resources/host/main.mjs', ...CONPTY_FILES.map((f) => `resources/host/node_modules/node-pty/prebuilds/win32-x64/${f}`)]) {
        if (!existsSync(join(dest, rel))) fail(`${rel} is missing from the package — the app would not start its host or its terminal`)
      }
      const locked = lockedConpty('win32-x64')
      if (!locked || !readFileSync(join(dest, 'resources/host/node_modules/node-pty/prebuilds/win32-x64/conpty.node')).equals(readFileSync(locked))) {
        fail('conpty.node is not the one of node-pty-locked — terminals that end together could end the host (#3036)')
      }
      console.log('  GUI subsystem, host and conpty present')
      checkRemoteRuntime(join(dest, 'resources/host'))

      const machine = pe.readUInt16LE(at + 4)
      if (machine !== 0x8664) fail(`not x86-64: PE machine 0x${machine.toString(16)}`)
      console.log('  PE32+ x86-64')

      const missing = missingIcoImages(readFileSync(ICON_ICO), readFileSync(exe))
      if (missing.length) fail(`centralu.exe lacks image(s) ${missing.join(', ')} of ${ICON_ICO}: it was built with another icon`)
      console.log('  icon.ico embedded')
    },
  },
}

step('Pre-publish checks')

const HOST = `${process.platform}-${process.arch}`
const target = shimOnly ? undefined : TARGETS[HOST]
if (!shimOnly && !target) {
  fail(
    `no npm package is defined for ${HOST} (have: ${Object.keys(TARGETS).join(', ')}).\n` +
      'The bundle must be built on the platform it ships to, so this cannot be overridden here — ' +
      'add a target above and a matching packaging/npm/<id>/package.json first.',
  )
}

const ARCH_PKG = target && join(ROOT, 'packaging/npm', target.id)
if (ARCH_PKG && !existsSync(join(ARCH_PKG, 'package.json'))) fail(`platform package is missing: ${ARCH_PKG}/package.json`)
const HOST_PKG = target && remotePlatforms().includes(target.id) ? hostPackageDir(target.id) : undefined
if (HOST_PKG && !existsSync(join(HOST_PKG, 'package.json'))) fail(`host-only package is missing: ${HOST_PKG}/package.json`)

if (out('git', ['status', '--porcelain'])) {
  fail('the working tree is not clean. Commit or revert, then run this again.')
}

if (publish) {
  try {
    console.log(`  npm user: ${out('npm', ['whoami'])}`)
  } catch {
    fail('not logged in to npm. Run `npm login` first (a web login is separate from CLI auth).')
  }
}

if (skipVerify) console.log('\n  --skip-verify: verified before this (release.yml: its verify jobs, or the rehearsal of this version on this commit)')
verifyThenStamp({
  scripts: target?.verify ?? ['verify'],
  skipVerify,
  cwd: ROOT,
  shell: viaShell('pnpm'),
  stamp: () => {
    ;(holdStamp as (root: string, v: string) => () => void)(ROOT, VERSION)
    process.env.CENTRALU_VERSION = VERSION
  },
})

console.log(
  `  ${target?.id ?? 'centralu (shim only)'} · version ${VERSION} · tag ${tag} · commit ${out('git', ['rev-parse', '--short', 'HEAD'])}`,
)

if (target && ARCH_PKG) {
  const origin: BuildOrigin = { commit: out('git', ['rev-parse', 'HEAD']), version: VERSION, target: target.id }
  if (keptBuild !== undefined) {
    step('Taking the build the rehearsal kept')
    takeBuild(ROOT, target.output, keptBuild, origin)
    console.log(`  built from ${origin.commit.slice(0, 12)} at ${VERSION} for ${target.id}, sha256 ${keptBuild}`)
  } else if (skipBuild) {
    console.log('\n  --skip-build: using the bundle that is already built')
  } else {
    step('Building the release app')
    sh('pnpm', [
      '--filter',
      '@cc/desktop',
      'exec',
      'tauri',
      'build',
      ...(target.bundles ? ['--bundles', target.bundles] : []),
      ...(target.noBundle ? ['--no-bundle'] : []),
    ])
  }
  const built = target.locate()
  if (!existsSync(built)) fail(`no bundle found: ${built}`)
  if (buildOnly) {
    step('Keeping the build')
    const sha256 = keepBuild(ROOT, built, origin)
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `sha256=${sha256}\n`)
    console.log(`  ${KEPT_BUILD}, sha256 ${sha256}`)
    process.exit(0)
  }

  step('Copying the bundle')
  const dest = join(ARCH_PKG, target.artifact)
  target.install(built, dest)

  step('Verifying the bundle')
  target.check(dest)

  if (target.stagesShell) {
    await stageShellAndContent(target.id, dest)
    step('Checking the oldest macOS the package runs on')
    const problems = (minosProblems as (dir: string) => string[])(dest)
    if (problems.length) fail(`the package would not open on macOS ${SUPPORTED_MACOS as string}:\n  ${problems.join('\n  ')}`)
    console.log(`  every Mach-O file in the package asks for macOS ${SUPPORTED_MACOS as string} or older`)
  }

  if (HOST_PKG) {
    step('Staging the host-only package')
    const hostSrc = join(ROOT, 'apps/desktop/src-tauri/resources/host')
    stageHostPackage(hostSrc, HOST_PKG)
    const problems = hostPackageProblems(HOST_PKG, target.id)
    if (problems.length) fail(`the host-only package would not run on a remote:\n  ${problems.join('\n  ')}`)
    console.log(`  host/ staged and checked: @centralu/host-${target.id}`)
  }

  const archManifest = JSON.parse(readFileSync(join(ARCH_PKG, 'package.json'), 'utf8')) as { files?: string[] }
  if (!archManifest.files?.includes(target.artifact)) {
    fail(`${ARCH_PKG}/package.json "files" does not list ${target.artifact} — the tarball would ship empty`)
  }
  for (const entry of archManifest.files ?? []) {
    if (!existsSync(join(ARCH_PKG, entry))) {
      fail(`${ARCH_PKG}/package.json "files" lists ${entry}, which is not on disk — npm would drop it silently`)
    }
  }
}

step('Aligning package versions')
for (const pkgDir of [...(HOST_PKG ? [HOST_PKG] : []), ...(ARCH_PKG ? [ARCH_PKG] : []), MAIN_PKG]) {
  const file = join(pkgDir, 'package.json')
  const json = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  json.version = VERSION
  if (json.optionalDependencies) {
    json.optionalDependencies = Object.fromEntries(
      Object.keys(json.optionalDependencies as object).map((k) => [k, VERSION]),
    )
  }
  writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`)
  console.log(`  ${json.name as string}@${VERSION}`)
}

async function stageShellAndContent(platform: string, bundle: string): Promise<void> {
  step('Signing the content and staging it with the shell')
  const release = join(ROOT, 'apps/desktop/src-tauri/target/release')
  let key: SigningKey
  try {
    key = resolveSigningKey({ dryRun: !publish, pem: contentSigningPem })
  } catch (e) {
    fail((e as Error).message)
  }
  if (publish && requireContentKey && key.throwaway) {
    fail('--require-content-key: CONTENT_SIGNING_KEY is not set. Is this job running in the npm-publish environment?')
  }
  const contentDir = join(release, 'content')
  const manifest = stageContent(contentDir, { bundle, key, platform, appVersion: VERSION })
  const keys = key.throwaway ? [{ name: 'throwaway', keyId: key.keyId, publicKey: key.publicKey }] : trustedKeys()
  try {
    verifyContent(contentDir, { platform, keys })
  } catch (e) {
    fail(
      `the content manifest does not verify: ${(e as Error).message}. ` +
        (key.throwaway ? '' : 'CONTENT_SIGNING_KEY does not match packaging/shell/keys.json.'),
    )
  }
  const files = (JSON.parse(manifest.toString('utf8')) as { files: unknown[] }).files.length
  console.log(`  ${files} files, key ${key.keyId}${key.throwaway ? ' (throwaway: this run signs nothing a shell will accept)' : ''}`)

  let shell: CarriedShell
  try {
    shell = await shellToCarry({ usePinned: publish, out: join(release, 'carried-shell'), targetDir: join(ROOT, 'apps/desktop/src-tauri/target') })
  } catch (e) {
    fail(`the shell to carry: ${(e as Error).message}`)
  }
  if (shell.pinned && key.throwaway) {
    fail('the pinned shell refuses content signed with a throwaway key, so every window would start without it. Publish from the release workflow.')
  }
  stageBundle(bundle, { shell, contentDir })
  try {
    checkStaged(bundle, { keys, platform, manifest, lock: shell.lock })
  } catch (e) {
    fail(`the staged bundle does not carry what was signed: ${(e as Error).message}`)
  }
  console.log(`  shell ${shell.version} (${shell.pinned ? 'pinned in shell.lock' : 'built here, unpinned'}) and the content are in the bundle; signature valid`)
  if (publish && !shell.pinned) {
    console.log(
      `\n\x1b[33m  warning: shell.lock has no entry for shell ${shell.version}, so this release carries a shell built here, which the window neither installs nor opens: the keeper starts directly, as before.\x1b[0m`,
    )
  }
  if (publish && key.throwaway) {
    console.log('\n\x1b[33m  warning: published with a throwaway content key. Harmless only because the shell it carries is unpinned and never opened.\x1b[0m')
  }
}

function onRegistry(name: string): boolean {
  return viewPublished(name, VERSION, viaShell('npm')).state === 'present'
}

async function assertPinnedPlatformsPublished() {
  const main = JSON.parse(readFileSync(join(MAIN_PKG, 'package.json'), 'utf8')) as {
    optionalDependencies?: Record<string, string>
  }
  const hostOnly = remotePlatforms().map(
    (id) => (JSON.parse(readFileSync(join(hostPackageDir(id), 'package.json'), 'utf8')) as { name: string }).name,
  )
  const missing = await stillMissing([...Object.keys(main.optionalDependencies ?? {}), ...hostOnly], onRegistry, {
    tries: publish ? VISIBLE_TRIES : 1,
    delayMs: VISIBLE_DELAY_MS,
    onWait: (m) => console.log(`  not visible on the registry yet: ${m.join(', ')}; asking again in ${VISIBLE_DELAY_MS / 1000} s`),
  })
  if (missing.length === 0) return
  const note =
    `${missing.join(', ')} @${VERSION} is not on the registry yet.\n` +
    '  Publish every platform package first — that is what the platform jobs in the release\n' +
    '  workflow do — then re-run with --shim-only to publish the shim last.'
  if (publish) fail(note)
  console.log(`\n\x1b[33m  warning: ${note}\x1b[0m`)
}

const HEAD = out('git', ['rev-parse', 'HEAD'])
for (const pkgDir of [...(HOST_PKG ? [HOST_PKG] : []), ...(ARCH_PKG ? [ARCH_PKG] : []), ...(platformOnly ? [] : [MAIN_PKG])]) {
  const name = (JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as { name: string }).name
  if (pkgDir === MAIN_PKG) await assertPinnedPlatformsPublished()
  if (publish) {
    const next = publishStep(viewPublished(name, VERSION, viaShell('npm')), HEAD, `${name}@${VERSION}`)
    if (next.do === 'stop') fail(next.why)
    if (next.do === 'skip') {
      step(`Already published from this commit: ${name}@${VERSION} (an earlier attempt of this release); not publishing it again`)
    } else {
      step(`Publishing: ${name}`)
      sh('npm', ['publish', '--access', 'public', '--tag', tag, ...(otp ? ['--otp', otp] : [])], pkgDir)
    }
    if (alsoLatest && tag !== 'latest') {
      sh('npm', ['dist-tag', 'add', `${name}@${VERSION}`, 'latest', ...(otp ? ['--otp', otp] : [])], pkgDir)
    }
  } else {
    step(`Rehearsal (pack): ${name}`)
    sh('npm', ['pack', '--dry-run'], pkgDir)
  }
}

if (platformOnly) {
  console.log(
    publish
      ? `\n\x1b[32m${target?.id} published — the centralu shim still has to go out separately\x1b[0m`
      : `\n Rehearsal complete (${target?.id} only). To actually publish: \x1b[1mpnpm release:npm --publish --platform-only\x1b[0m`,
  )
} else if (shimOnly) {
  console.log(
    publish
      ? `\n\x1b[32mPublished — npm i -g ${tag === 'latest' ? 'centralu' : `centralu@${tag}`}\x1b[0m`
      : `\n Rehearsal complete (shim only). To actually publish: \x1b[1mpnpm release:npm --publish --shim-only\x1b[0m`,
  )
} else {
  console.log(
    publish
      ? `\n\x1b[32mPublished — npm i -g ${tag === 'latest' ? 'centralu' : `centralu@${tag}`}\x1b[0m`
      : `\n Rehearsal complete. To actually publish: \x1b[1mpnpm release:npm --publish\x1b[0m`,
  )
}
